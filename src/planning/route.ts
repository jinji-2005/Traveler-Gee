import { formatLngLat, type RoutePlan } from "../amap/types.js";
import { assessSchedule } from "./validate.js";
import { planTripLegs, type LegProvider } from "../trip/legs.js";
import type { PlanLegsResponse } from "../trip/routes.js";
import type { TripPlanStore } from "../trip/store.js";
import type { TripPlan } from "../trip/types.js";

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

  constructor(private readonly provider: LegProvider, private readonly store: TripPlanStore) {}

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
    const response = await planTripLegs({
      planRoute: (query) => {
        checkActive();
        return this.getSegment(query);
      },
      regeocode: (location) => {
        checkActive();
        return this.provider.regeocode(location);
      },
      searchAround: (query) => {
        checkActive();
        return this.provider.searchAround(query);
      },
      searchText: (query) => {
        checkActive();
        return this.provider.searchText(query);
      },
    }, plan, checkActive);
    response.schedule = assessSchedule(plan, response);
    return response;
  }

  private async getSegment(query: Parameters<LegProvider["planRoute"]>[0]): Promise<RoutePlan | undefined> {
    const key = [query.mode, query.city, query.cityd, query.avoidSubway, formatLngLat(query.origin), formatLngLat(query.destination)].join("|");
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
}
