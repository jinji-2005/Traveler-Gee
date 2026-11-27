import { assessSchedule } from "./validate.js";
import type { RouteProvider } from "../providers/types.js";
import type { PlanDayLegs, PlanLeg, PlanLegsResponse } from "../trip/routes.js";
import type { TripPlanStore } from "../trip/store.js";
import type { TripPlan } from "../trip/types.js";
import { distanceMeters } from "../utils/geo.js";

/** 相邻停靠点直线距离小于该值时优先步行，否则按驾车规划 */
const WALK_LIMIT_METERS = 1_500;
/** 单次最多计算的相邻路段数，防止多日行程一次打爆高德配额 */
const MAX_LEGS = 24;
/** 复用方案版本的相邻路线数据，同版本并行计算合并。 */
export class PlanningRoutes {
  private readonly legInflight = new Map<string, Promise<PlanLegsResponse>>();

  constructor(private readonly provider: RouteProvider, private readonly store: TripPlanStore) {}

  /**
   * 按相邻停靠点规划真实路线，供网页地图画线。
   * 结果按方案 revision 缓存；同一版本并发请求合并成一次计算。
   */
  async routes(plan: TripPlan): Promise<PlanLegsResponse> {
    const current = this.store.get(plan.id);
    if (current?.revision === plan.revision && current.routes) return current.routes;
    if (plan.routes) return plan.routes;
    const key = `${plan.id}:${plan.revision}`;
    const running = this.legInflight.get(key);
    if (running) return running;

    const task = this.computeLegs(plan).finally(() => this.legInflight.delete(key));
    this.legInflight.set(key, task);
    return task;
  }

  private async computeLegs(plan: TripPlan): Promise<PlanLegsResponse> {
    let remaining = MAX_LEGS;
    let truncated = false;
    const days: PlanDayLegs[] = [];

    for (const day of plan.days) {
      const legs: PlanLeg[] = [];
      for (let index = 0; index < day.stops.length - 1; index += 1) {
        if (remaining <= 0) {
          truncated = true;
          break;
        }
        const from = day.stops[index];
        const to = day.stops[index + 1];
        if (!from || !to) continue;
        remaining -= 1;

        const straight = distanceMeters(from.location, to.location);
        const mode = plan.transportMode ??
          (straight <= WALK_LIMIT_METERS ? "walking" : plan.citycode ? "transit" : "driving");
        const base = {
          fromStopId: from.id,
          toStopId: to.id,
          mode,
          distanceMeters: Math.round(straight),
          durationSeconds: 0,
          status: "unknown" as const,
          polyline: "",
        } satisfies PlanLeg;

        try {
          const route = await this.provider.planRoute({
            origin: from.location,
            destination: to.location,
            mode,
            city: plan.citycode,
            cityd: plan.citycode,
          });
          if (!route || !route.polyline) {
            legs.push({ ...base, polyline: "", error: "高德未返回可行路线" });
            continue;
          }
          const rides = route.legs?.filter((leg) => leg.mode !== "walk") ?? [];
          const names = [...new Set(rides.flatMap((leg) => leg.lineName ? [leg.lineName] : []))];
          legs.push({
            ...base,
            line: names.length ? names.join(" → ") : undefined,
            boardStation: rides[0]?.fromStop,
            alightStation: rides.at(-1)?.toStop,
            status: "verified",
            costYuan: route.costYuan,
            distanceMeters: route.distanceMeters,
            durationSeconds: route.durationSeconds,
            polyline: route.polyline,
          });
        } catch (error) {
          legs.push({
            ...base,
            polyline: "",
            error: error instanceof Error ? error.message : "路线计算失败",
          });
        }
      }
      days.push({ label: day.label, date: day.date, legs });
      if (truncated) break;
    }

    const response: PlanLegsResponse = { planId: plan.id, revision: plan.revision, days, truncated };
    response.schedule = assessSchedule(plan, response);
    this.store.setRoutes(response);
    return response;
  }

}
