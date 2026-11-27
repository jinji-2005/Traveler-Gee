import type { LngLat } from "../amap/types.js";

/** 停留点类型，前端据此选择图标与颜色 */
export type TripStopKind = "start" | "sight" | "food" | "hotel" | "transport" | "other";

/** 从上一站到达本站的交通方式；地图按它选择路线接口、颜色与标注 */
export type TripTransportMode =
  | "walking"
  | "bicycling"
  | "subway"
  | "bus"
  | "taxi"
  | "driving"
  | "railway";

/** 所有合法的交通方式，工具 schema 与网页校验共用 */
export const TRIP_TRANSPORT_MODES: readonly TripTransportMode[] = [
  "walking",
  "bicycling",
  "subway",
  "bus",
  "taxi",
  "driving",
  "railway",
];

/** 行程中的一个停留点 */
export interface TripStop {
  /** 存储层生成的稳定 id，形如 planId:d0:s1，用于前端勾选与地图联动 */
  id: string;
  /** 建议到达时间，HH:mm */
  time: string;
  name: string;
  location: LngLat;
  kind: TripStopKind;
  /** 建议停留时长（分钟） */
  stayMinutes?: number;
  /** 从上一站怎么过来；第一站忽略，缺省时按距离推断 */
  arriveBy?: TripTransportMode;
  note?: string;
}

/** 一天的行程 */
export interface TripDay {
  /** 展示用标签，如「第一天」「周六」 */
  label: string;
  /** 可选日期，YYYY-MM-DD */
  date?: string;
  stops: TripStop[];
}

/** 一份完整的行程方案 */
export interface TripPlan {
  id: string;
  title: string;
  summary?: string;
  /** 总预算（元），用户可在网页上直接修改 */
  budgetYuan?: number;
  /** 行程所在城市的 citycode（如上海 021），公交/地铁路段规划必需 */
  city?: string;
  days: TripDay[];
  /** 每次写入递增，用于判断网页上的修改是否已同步给 Agent */
  revision: number;
  createdAt: string;
  updatedAt: string;
}

/** 模型通过 trip_save_plan 提交的草稿；坐标已由工具层归一化 */
export interface TripPlanDraft {
  title: string;
  summary?: string;
  budgetYuan?: number;
  city?: string;
  days: Array<{
    label: string;
    date?: string;
    stops: Array<{
      /** 编辑已有行程时带上，用于保持前端勾选状态 */
      id?: string;
      time: string;
      name: string;
      location: LngLat;
      kind?: TripStopKind;
      stayMinutes?: number;
      arriveBy?: TripTransportMode;
      note?: string;
    }>;
  }>;
}

/** 网页编辑时提交的部分更新；缺省字段保持不变，null 表示清空 */
export interface TripPlanPatch {
  title?: string;
  summary?: string | null;
  budgetYuan?: number | null;
  days?: TripPlanDraft["days"];
}