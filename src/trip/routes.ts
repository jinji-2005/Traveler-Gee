import type { RouteMode } from "../amap/types.js";

/** 相邻两个停靠点之间的一段真实路线 */
export interface PlanLeg {
  fromStopId: string;
  toStopId: string;
  mode: RouteMode;
  status?: "verified" | "unknown";
  costYuan?: number;
  line?: string;
  boardStation?: string;
  alightStation?: string;
  distanceMeters: number;
  durationSeconds: number;
  /** "lng,lat;lng,lat"；为空表示这次没算出来 */
  polyline: string;
  error?: string;
}

export interface PlanDayLegs {
  label: string;
  date?: string;
  legs: PlanLeg[];
  hotelAccess?: {
    departure?: PlanLeg;
    return?: PlanLeg;
  };
}

/** 前端画地图用的整份路线数据 */
export interface PlanLegsResponse {
  planId: string;
  revision: number;
  days: PlanDayLegs[];
  /** 路段数超过上限时只返回前 MAX_LEGS 段 */
  truncated: boolean;
  schedule?: ReturnType<typeof import("../planning/validate.js").assessSchedule>;
}
