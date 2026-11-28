import type { LngLat } from "../amap/types.js";
import type { TripTransportMode } from "./types.js";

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
  status?: "verified" | "unknown";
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
  hotelAccess?: { departure?: PlanLeg; return?: PlanLeg };
}

/** 前端画地图用的整份路线数据 */
export interface PlanLegsResponse {
  planId: string;
  revision: number;
  days: PlanDayLegs[];
  /** 路段数超过上限时只返回前 MAX_ROUTE_LEGS 段 */
  truncated: boolean;
  schedule?: ReturnType<typeof import("../planning/validate.js").assessSchedule>;
}
