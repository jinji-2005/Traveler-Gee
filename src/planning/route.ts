import { formatLngLat, type RoutePlan } from "../amap/types.js";
import { assessSchedule } from "./validate.js";
import type { RouteProvider } from "../providers/types.js";
import type { PlanDayLegs, PlanLeg, PlanLegsResponse } from "../trip/routes.js";
import type { TripPlanStore } from "../trip/store.js";
import type { TripPlan, TripStop } from "../trip/types.js";
import { distanceMeters } from "../utils/geo.js";

/** 相邻停靠点直线距离小于该值时优先步行，否则按驾车规划 */
const WALK_LIMIT_METERS = 1_500;
/** 单次最多计算的相邻路段数，防止多日行程一次打爆高德配额 */
const MAX_LEGS = 24;
const MAX_RECENT_ROUTES = 96;
const RECENT_ROUTE_MS = 5 * 60_000;
/** 复用方案版本的相邻路线数据，同版本并行计算合并。 */
export class PlanningRoutes {
  private readonly recentRoutes = new Map<string, { route: RoutePlan; at: number }>();
  private readonly segmentInflight = new Map<string, Promise<RoutePlan | undefined>>();
  private readonly legInflight = new Map<string, {
    task: Promise<PlanLegsResponse>;
    signals: Array<AbortSignal | undefined>;
  }>();

  constructor(private readonly provider: RouteProvider, private readonly store: TripPlanStore) {}

  /**
   * 按相邻停靠点规划真实路线，供网页地图画线。
   * 结果按方案 revision 缓存；同一版本并发请求合并成一次计算。
   */
  async routes(plan: TripPlan, signal?: AbortSignal): Promise<PlanLegsResponse> {
    signal?.throwIfAborted();
    const current = this.store.get(plan.id);
    if (current?.revision === plan.revision && current.routes) return current.routes;
    if (plan.routes) return plan.routes;
    const key = `${plan.id}:${plan.revision}`;
    const running = this.legInflight.get(key);
    if (running) {
      running.signals.push(signal);
      const response = await running.task;
      signal?.throwIfAborted();
      return response;
    }

    const signals = [signal];
    // 只有所有消费者都取消时才放弃共享计算，网页路线请求可能仍在等待。
    const checkActive = () => {
      if (signals.every((item) => item?.aborted)) signal?.throwIfAborted();
    };
    const task = this.computeLegs(plan, checkActive).then((response) => {
      checkActive();
      this.store.setRoutes(response);
      return response;
    }).finally(() => this.legInflight.delete(key));
    this.legInflight.set(key, { task, signals });
    const response = await task;
    signal?.throwIfAborted();
    return response;
  }

  /** 核验建议路线，允许复用路段，结果不附加到已保存方案。 */
  async preview(plan: TripPlan, signal?: AbortSignal): Promise<PlanLegsResponse> {
    const routes = await this.computeLegs(plan, () => signal?.throwIfAborted());
    signal?.throwIfAborted();
    return routes;
  }

  private async computeLegs(plan: TripPlan, checkActive: () => void): Promise<PlanLegsResponse> {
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

        checkActive();
        legs.push(await this.queryLeg(plan, from, to));
      }
      days.push({ label: day.label, date: day.date, legs });
      if (truncated) break;
    }

    if (plan.hotel) {
      const origin = { id: `hotel:${plan.hotel.id}`, location: plan.hotel.location };
      for (const [index, entry] of days.entries()) {
        const stops = plan.days[index]?.stops ?? [];
        const first = stops[0];
        const last = stops.at(-1);
        const links: PlanDayLegs["hotelAccess"] = {};
        if (first && first.kind !== "hotel") {
          if (remaining > 0) {
            remaining -= 1;
            checkActive();
            links.departure = await this.queryLeg(plan, origin, first);
          } else truncated = true;
        }
        if (last && last.kind !== "hotel") {
          if (remaining > 0) {
            remaining -= 1;
            checkActive();
            links.return = await this.queryLeg(plan, last, origin);
          } else truncated = true;
        }
        entry.hotelAccess = links;
      }
    }
    const response: PlanLegsResponse = { planId: plan.id, revision: plan.revision, days, truncated };
    response.schedule = assessSchedule(plan, response);
    return response;
  }

  private async getSegment(query: Parameters<RouteProvider["planRoute"]>[0]): Promise<RoutePlan | undefined> {
    const key = [query.mode, query.city, query.cityd, formatLngLat(query.origin), formatLngLat(query.destination)].join("|");
    const cached = this.recentRoutes.get(key);
    if (cached && Date.now() - cached.at < RECENT_ROUTE_MS) return cached.route;
    if (cached) this.recentRoutes.delete(key);
    const pending = this.segmentInflight.get(key);
    if (pending) return pending;
    const task = this.provider.planRoute(query).then((route) => {
      if (route?.polyline) {
        this.recentRoutes.set(key, { route, at: Date.now() });
        const oldest = this.recentRoutes.keys().next().value;
        if (this.recentRoutes.size > MAX_RECENT_ROUTES && oldest) this.recentRoutes.delete(oldest);
      }
      return route;
    }).finally(() => this.segmentInflight.delete(key));
    this.segmentInflight.set(key, task);
    return task;
  }

  private async queryLeg(
    plan: TripPlan,
    from: Pick<TripStop, "id" | "location">,
    to: Pick<TripStop, "id" | "location">,
  ): Promise<PlanLeg> {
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
      const route = await this.getSegment({
        origin: from.location,
        destination: to.location,
        mode,
        city: plan.citycode,
        cityd: plan.citycode,
      });
      if (!route || !route.polyline) {
        return { ...base, error: "高德未返回可行路线" };
      }
      const rides = route.legs?.filter((leg) => leg.mode !== "walk") ?? [];
      const names = [...new Set(rides.flatMap((leg) => leg.lineName ? [leg.lineName] : []))];
      return {
        ...base,
        line: names.length ? names.join(" → ") : undefined,
        boardStation: rides[0]?.fromStop,
        alightStation: rides.at(-1)?.toStop,
        status: "verified",
        costYuan: route.costYuan,
        distanceMeters: route.distanceMeters,
        durationSeconds: route.durationSeconds,
        polyline: route.polyline,
      };
    } catch (error) {
      return {
        ...base,
        polyline: "",
        error: error instanceof Error ? error.message : "路线计算失败",
      };
    }
  }
}
