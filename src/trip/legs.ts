import type { AmapClient } from "../amap/client.js";
import { findMetroHubNear, shortStationName, type MetroHub } from "../amap/metro.js";
import type { LngLat, RoutePlan, TransitLeg } from "../amap/types.js";
import { distanceMeters } from "../utils/geo.js";
import type { TripPlan, TripStop, TripTransportMode } from "./types.js";

/** 未指定交通方式时，直线距离小于该值按步行推断 */
const WALK_LIMIT_METERS = 1_500;
/** 单次最多计算的相邻路段数，防止多日行程一次打爆高德配额 */
export const MAX_LEGS = 24;

/** 驾车路线超过直线距离 4 倍、且多绕 3 公里以上，判定为绕行（终点多半在步行区） */
const DETOUR_FACTOR = 4;
const DETOUR_EXTRA_METERS = 3_000;
/** 就近下车点：按直线距离比例从终点往起点方向回退，夹在 120–900 米之间 */
const DROP_OFF_RATIOS = [0.2, 0.35];
const DROP_OFF_MIN_METERS = 120;
const DROP_OFF_MAX_METERS = 900;

/** 地图上一种颜色对应的一小段：接驳步行、某条地铁线、打车全程等 */
export type LegSegmentMode = "walk" | "bicycle" | "subway" | "bus" | "railway" | "taxi" | "driving";

/** 一段路里的一个分段 */
export interface LegSegment {
  mode: LegSegmentMode;
  /** "lng,lat;lng,lat"；铁路缺折线时为起终站直线 */
  polyline: string;
  distanceMeters?: number;
  durationSeconds?: number;
  /** 如「地铁2号线」「71路」「G7311」 */
  lineName?: string;
  fromStop?: string;
  toStop?: string;
  stopCount?: number;
  /** 进站口 / 出站口，如「3号口」，仅地铁段 */
  entrance?: string;
  exit?: string;
  entranceLocation?: LngLat;
  exitLocation?: LngLat;
}

/** 相邻两个停靠点之间的一段真实路线 */
export interface PlanLeg {
  fromStopId: string;
  toStopId: string;
  /** 实际画出来的交通方式 */
  mode: TripTransportMode;
  /** true 表示方案没写 arriveBy，按距离推断 */
  inferred: boolean;
  distanceMeters: number;
  durationSeconds: number;
  /** 票价或打车预估（元） */
  costYuan?: number;
  /** 整段合并后的折线；为空表示这次没算出来 */
  polyline: string;
  segments: LegSegment[];
  /** 降级说明，如「附近没有地铁，已按公交规划」 */
  note?: string;
  error?: string;
}

export interface PlanDayLegs {
  label: string;
  date?: string;
  legs: PlanLeg[];
}

/** 前端画地图用的整份路线数据 */
export interface PlanLegsResponse {
  planId: string;
  revision: number;
  days: PlanDayLegs[];
  /** 路段数超过上限时只返回前 MAX_LEGS 段 */
  truncated: boolean;
}

type PathTransportMode = "walking" | "bicycling" | "taxi" | "driving";

const PATH_SEGMENT_MODES: Record<PathTransportMode, LegSegmentMode> = {
  walking: "walk",
  bicycling: "bicycle",
  taxi: "taxi",
  driving: "driving",
};

type LegResult = Omit<PlanLeg, "fromStopId" | "toStopId" | "inferred" | "mode"> & {
  mode: TripTransportMode;
};

/**
 * 按方案里每一站的 arriveBy 规划整份行程的路段。
 * 地铁站查询按停靠点缓存：同一个点既是上一段终点又是下一段起点，只查一次。
 */
export async function planTripLegs(amap: AmapClient, plan: TripPlan): Promise<PlanLegsResponse> {
  const planner = new LegPlanner(amap, plan.city);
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
      legs.push(await planner.plan(from, to));
    }
    days.push({ label: day.label, date: day.date, legs });
    if (truncated) break;
  }

  return { planId: plan.id, revision: plan.revision, days, truncated };
}

/** 未指定交通方式时的推断规则：近距离步行，有城市编码走地铁，否则打车 */
export function inferTransportMode(straightMeters: number, hasCity: boolean): TripTransportMode {
  if (straightMeters <= WALK_LIMIT_METERS) return "walking";
  return hasCity ? "subway" : "taxi";
}

/** 驾车路线是否绕得离谱：既明显超过直线距离，又多绕了足够长的路 */
export function isDetourRoute(routeMeters: number, straightMeters: number): boolean {
  return routeMeters > DETOUR_EXTRA_METERS && routeMeters > straightMeters * DETOUR_FACTOR;
}

/** 从终点沿直线往起点方向后退 meters 米，得到一个更可能停得下车的位置 */
function shiftToward(from: LngLat, to: LngLat, meters: number): LngLat {
  const total = distanceMeters(from, to) || 1;
  const ratio = Math.min(0.6, meters / total);
  return {
    lng: to.lng + (from.lng - to.lng) * ratio,
    lat: to.lat + (from.lat - to.lat) * ratio,
  };
}

class LegPlanner {
  private readonly hubs = new Map<string, Promise<MetroHub | undefined>>();
  private readonly cityCodes = new Map<string, Promise<string | undefined>>();

  constructor(
    private readonly amap: AmapClient,
    private readonly planCity: string | undefined,
  ) {}

  async plan(from: TripStop, to: TripStop): Promise<PlanLeg> {
    const straight = distanceMeters(from.location, to.location);
    const inferred = !to.arriveBy;
    const mode = to.arriveBy ?? inferTransportMode(straight, Boolean(this.planCity));
    const ids = { fromStopId: from.id, toStopId: to.id, inferred };

    try {
      const result = await this.route(mode, from, to);
      if (result) return { ...ids, ...result };
      return { ...ids, ...emptyLeg(mode, straight), error: "高德未返回可行路线" };
    } catch (error) {
      return {
        ...ids,
        ...emptyLeg(mode, straight),
        error: error instanceof Error ? error.message : "路线计算失败",
      };
    }
  }

  private async route(
    mode: TripTransportMode,
    from: TripStop,
    to: TripStop,
  ): Promise<LegResult | undefined> {
    switch (mode) {
      case "walking":
      case "bicycling":
      case "taxi":
      case "driving":
        return this.pathLeg(mode, from, to);
      case "subway":
        return (
          (await this.subwayLeg(from, to)) ??
          this.fallbackTransit(from, to, "两端附近没有合适的地铁站，已按高德公交方案规划")
        );
      case "bus":
        return this.fallbackTransit(from, to, undefined, true);
      case "railway":
        return this.railwayLeg(from, to);
    }
  }

  private async pathLeg(
    mode: PathTransportMode,
    from: TripStop,
    to: TripStop,
  ): Promise<LegResult | undefined> {
    const straight = distanceMeters(from.location, to.location);
    const route = await this.amap.planRoute({
      origin: from.location,
      destination: to.location,
      mode: mode === "taxi" ? "driving" : mode,
    });
    if (!route || !route.polyline) return undefined;

    // 外滩这类步行区里的终点，高德会把车导到几公里外再沿绿道绕回来，先试着就近下车
    const detour = isDetourRoute(route.distanceMeters, straight);
    if (detour) {
      const dropOff = await this.dropOffLeg(mode, from, to, straight, route);
      if (dropOff) return dropOff;
    }

    return {
      mode,
      distanceMeters: route.distanceMeters,
      durationSeconds: route.durationSeconds,
      costYuan: mode === "taxi" ? route.costYuan : undefined,
      polyline: route.polyline,
      segments: [
        {
          mode: PATH_SEGMENT_MODES[mode],
          polyline: route.polyline,
          distanceMeters: route.distanceMeters,
          durationSeconds: route.durationSeconds,
        },
      ],
      // 找不到更好的下车点就照实说明，别让一条明显绕远的线看起来像正常路线
      note: detour ? "高德给出的驾车路线绕行较远，终点可能要步行一段才能到" : undefined,
    };
  }

  /**
   * 驾车/打车路线的兜底：从终点往起点方向退一小段，让车停在最近的可行驶路口，
   * 剩下的距离补一段步行。只有绕行明显更短时才采用，避免把正常路线也拆开。
   */
  private async dropOffLeg(
    mode: PathTransportMode,
    from: TripStop,
    to: TripStop,
    straight: number,
    original: RoutePlan,
  ): Promise<LegResult | undefined> {
    let best: { drop: LngLat; drive: RoutePlan } | undefined;
    for (const ratio of DROP_OFF_RATIOS) {
      const meters = Math.min(DROP_OFF_MAX_METERS, Math.max(DROP_OFF_MIN_METERS, straight * ratio));
      const drop = shiftToward(from.location, to.location, meters);
      const drive = await this.amap.planRoute({
        origin: from.location,
        destination: drop,
        mode: "driving",
      });
      if (!drive || !drive.polyline) continue;
      if (drive.distanceMeters > original.distanceMeters * 0.4) continue;
      if (!best || drive.distanceMeters < best.drive.distanceMeters) best = { drop, drive };
      // 已经明显比原路线短，不必再多试一个更远的停车点
      if (drive.distanceMeters <= original.distanceMeters * 0.25) break;
    }
    if (!best) return undefined;

    const walk = await this.amap.planRoute({
      origin: best.drop,
      destination: to.location,
      mode: "walking",
    });
    const walkMeters = walk?.distanceMeters ?? distanceMeters(best.drop, to.location);
    const walkSeconds = walk?.durationSeconds ?? Math.round(walkMeters / 1.2);
    const walkSegment: LegSegment = {
      mode: "walk",
      polyline: walk?.polyline ?? `${best.drop.lng},${best.drop.lat};${to.location.lng},${to.location.lat}`,
      distanceMeters: walkMeters,
      durationSeconds: walkSeconds,
    };
    const rideMeters = best.drive.distanceMeters;
    const rideSeconds = best.drive.durationSeconds;
    const rideSegment: LegSegment = {
      mode: PATH_SEGMENT_MODES[mode],
      polyline: best.drive.polyline,
      distanceMeters: rideMeters,
      durationSeconds: rideSeconds,
    };

    return {
      mode,
      distanceMeters: rideMeters + walkMeters,
      durationSeconds: rideSeconds + walkSeconds,
      costYuan: mode === "taxi" ? best.drive.costYuan : undefined,
      polyline: `${rideSegment.polyline};${walkSegment.polyline}`,
      segments: [rideSegment, walkSegment],
      note: `终点在步行区，车辆只能到附近，下车后步行约 ${Math.max(50, Math.round(walkMeters / 50) * 50)} 米`,
    };
  }

  /**
   * 地铁：先找两端最近的地铁站和离停靠点最近的出入口，再规划站到站，
   * 最后把两端接驳步行拼上——直接点到点规划，高德常给出绕远的公交方案。
   */
  private async subwayLeg(from: TripStop, to: TripStop): Promise<LegResult | undefined> {
    const city = await this.cityFor(from);
    if (!city) return undefined;
    const [originHub, destHub] = await Promise.all([this.hubNear(from), this.hubNear(to)]);
    if (!originHub || !destHub || originHub.station.id === destHub.station.id) return undefined;

    const ride = await this.amap.planRoute({
      origin: originHub.station.location,
      destination: destHub.station.location,
      mode: "transit",
      city,
      cityd: city,
    });
    const rideLegs = ride?.legs ?? [];
    if (!ride || !rideLegs.some((leg) => leg.mode === "subway")) return undefined;

    const [access, egress] = await Promise.all([
      this.amap.planRoute({ origin: from.location, destination: originHub.station.location, mode: "walking" }),
      this.amap.planRoute({ origin: destHub.station.location, destination: to.location, mode: "walking" }),
    ]);

    const segments: LegSegment[] = [];
    if (access?.polyline) segments.push(walkSegment(access));
    // 站到站方案里首尾可能还有站内步行，接驳已单独规划，这里只保留中间的换乘步行
    const trimmed = trimWalks(rideLegs);
    segments.push(...trimmed.map(transitSegment).filter(isSegment));
    if (egress?.polyline) segments.push(walkSegment(egress));

    const rails = segments.filter((segment) => segment.mode === "subway");
    const first = rails[0];
    const last = rails[rails.length - 1];
    if (first) {
      first.fromStop = shortStationName(originHub.station.name);
      first.entrance = originHub.nearestExit?.exit ?? first.entrance;
      first.entranceLocation = originHub.nearestExit?.location ?? first.entranceLocation;
    }
    if (last) {
      last.toStop = shortStationName(destHub.station.name);
      last.exit = destHub.nearestExit?.exit ?? last.exit;
      last.exitLocation = destHub.nearestExit?.location ?? last.exitLocation;
    }

    return {
      mode: "subway",
      ...sumSegments(segments),
      costYuan: ride.costYuan,
      polyline: segments.map((segment) => segment.polyline).filter(Boolean).join(";"),
      segments,
    };
  }

  /** 点到点公交；指定坐公交时让高德避开地铁，地铁找不到合适方案时也走这里 */
  private async fallbackTransit(
    from: TripStop,
    to: TripStop,
    note?: string,
    avoidSubway = false,
  ): Promise<LegResult | undefined> {
    const city = await this.cityFor(from);
    if (!city) {
      throw new Error("缺少城市 citycode，无法规划公交/地铁；请在 trip_save_plan 里传 city（如上海 021）");
    }
    const route = await this.amap.planRoute({
      origin: from.location,
      destination: to.location,
      mode: "transit",
      city,
      cityd: city,
      avoidSubway,
    });
    return route ? transitResult(route, note) : undefined;
  }

  /** 高铁/火车：跨城时终点城市单独反查 citycode */
  private async railwayLeg(from: TripStop, to: TripStop): Promise<LegResult | undefined> {
    const [city, cityd] = await Promise.all([this.cityFor(from), this.cityFor(to, false)]);
    if (city && cityd) {
      const route = await this.amap.planRoute({
        origin: from.location,
        destination: to.location,
        mode: "transit",
        city,
        cityd,
      });
      if (route && route.legs?.some((leg) => leg.mode === "railway")) return transitResult(route);
    }

    // 高德没有给出铁路方案时只画示意直线，不编造耗时
    const straight = `${formatPoint(from.location)};${formatPoint(to.location)}`;
    return {
      mode: "railway",
      distanceMeters: Math.round(distanceMeters(from.location, to.location)),
      durationSeconds: 0,
      polyline: straight,
      segments: [{ mode: "railway", polyline: straight }],
      note: "高德未返回铁路方案，图上为示意直线，车次与耗时以 12306 为准",
    };
  }

  /** 默认用方案的 city；没有或跨城时按坐标反查 */
  private cityFor(stop: TripStop, preferPlanCity = true): Promise<string | undefined> {
    if (preferPlanCity && this.planCity) return Promise.resolve(this.planCity);
    const key = formatPoint(stop.location);
    let task = this.cityCodes.get(key);
    if (!task) {
      task = this.amap.regeocode(stop.location).then((address) => address?.citycode);
      this.cityCodes.set(key, task);
    }
    return task;
  }

  private hubNear(stop: TripStop): Promise<MetroHub | undefined> {
    let task = this.hubs.get(stop.id);
    if (!task) {
      task = findMetroHubNear(this.amap, stop.location);
      this.hubs.set(stop.id, task);
    }
    return task;
  }
}

function transitResult(route: RoutePlan, note?: string): LegResult | undefined {
  const segments = (route.legs ?? []).map(transitSegment).filter(isSegment);
  if (!segments.some((segment) => segment.mode !== "walk")) return undefined;
  const mode: TripTransportMode = segments.some((segment) => segment.mode === "railway")
    ? "railway"
    : segments.some((segment) => segment.mode === "subway")
      ? "subway"
      : "bus";
  return {
    mode,
    distanceMeters: route.distanceMeters,
    durationSeconds: route.durationSeconds,
    costYuan: route.costYuan,
    polyline: route.polyline,
    segments,
    note,
  };
}

function transitSegment(leg: TransitLeg): LegSegment | undefined {
  const mode: LegSegmentMode =
    leg.mode === "walk" ? "walk" : leg.mode === "taxi" ? "taxi" : leg.mode === "other" ? "bus" : leg.mode;
  let polyline = leg.polyline ?? "";
  if (!polyline && leg.fromLocation && leg.toLocation) {
    polyline = `${formatPoint(leg.fromLocation)};${formatPoint(leg.toLocation)}`;
  }
  if (!polyline) return undefined;
  return {
    mode,
    polyline,
    distanceMeters: leg.distanceMeters,
    durationSeconds: leg.durationSeconds,
    lineName: leg.lineName ? cleanLineName(leg.trip ?? leg.lineName) : undefined,
    fromStop: leg.fromStop ? shortStationName(leg.fromStop) : undefined,
    toStop: leg.toStop ? shortStationName(leg.toStop) : undefined,
    stopCount: leg.stopCount !== undefined ? leg.stopCount + 1 : undefined,
    entrance: leg.entrance?.name,
    exit: leg.exit?.name,
    entranceLocation: leg.entrance?.location,
    exitLocation: leg.exit?.location,
  };
}

function walkSegment(route: RoutePlan): LegSegment {
  return {
    mode: "walk",
    polyline: route.polyline,
    distanceMeters: route.distanceMeters,
    durationSeconds: route.durationSeconds,
  };
}

function trimWalks(legs: TransitLeg[]): TransitLeg[] {
  let start = 0;
  let end = legs.length;
  while (start < end && legs[start]?.mode === "walk") start += 1;
  while (end > start && legs[end - 1]?.mode === "walk") end -= 1;
  return legs.slice(start, end);
}

function sumSegments(segments: LegSegment[]): { distanceMeters: number; durationSeconds: number } {
  return segments.reduce(
    (sum, segment) => ({
      distanceMeters: sum.distanceMeters + (segment.distanceMeters ?? 0),
      durationSeconds: sum.durationSeconds + (segment.durationSeconds ?? 0),
    }),
    { distanceMeters: 0, durationSeconds: 0 },
  );
}

function emptyLeg(mode: TripTransportMode, straight: number): Omit<LegResult, "note"> {
  return { mode, distanceMeters: Math.round(straight), durationSeconds: 0, polyline: "", segments: [] };
}

/** 「地铁2号线(浦东国际机场--徐泾东)」→「地铁2号线」，括号里的方向信息在地图上太长 */
function cleanLineName(name: string): string {
  return name.replace(/\([^)]*\)/g, "").replace(/（[^）]*）/g, "").trim() || name;
}

function formatPoint(point: LngLat): string {
  return `${point.lng},${point.lat}`;
}

function isSegment(segment: LegSegment | undefined): segment is LegSegment {
  return segment !== undefined;
}
