import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { parseLngLat } from "../amap/normalize.js";
import {
  TRIP_TRANSPORT_MODES,
  type TripPlanDraft,
  type TripStopKind,
  type TripTransportMode,
} from "../trip/types.js";
import type { TripPlanStore } from "../trip/store.js";
import { jsonResult } from "./result.js";

const MAX_DAYS = 7;
const MAX_STOPS_PER_DAY = 15;

const STOP_KINDS: TripStopKind[] = ["start", "sight", "food", "hotel", "transport", "other"];
const TIME_PATTERN = /^([01]?\d|2[0-3]):[0-5]\d$/;
const CITYCODE_PATTERN = /^\d{3,4}$/;

export function createTripPlanTool(store: TripPlanStore) {
  return defineTool({
    name: "trip_save_plan",
    label: "保存行程方案",
    description:
      "把一份最终行程以结构化数据保存到网页，用户可以在网页上查看时间轴、地图和方案对比。方案确定后必须调用；一次对话里给出多套备选方案时，每套都单独调用一次（不要传 planId）。用户对同一方案提出修改后，带上原来的 planId 覆盖更新。坐标必须用前面工具返回的真实坐标。",
    parameters: Type.Object({
      planId: Type.Optional(
        Type.String({ description: "要覆盖更新的方案 id；新建方案时省略" }),
      ),
      title: Type.String({ maxLength: 60, description: "方案标题，如「外滩豫园经典一日游」" }),
      summary: Type.Optional(
        Type.String({ maxLength: 240, description: "一句话概括，含天数、片区、适合人群" }),
      ),
      city: Type.Optional(
        Type.String({
          description: "行程主城市的 citycode（如上海 021、杭州 0571），网页地图规划地铁/公交路段时必需",
        }),
      ),
      days: Type.Array(
        Type.Object({
          label: Type.String({ maxLength: 20, description: "天的标签，如「第一天」或「周六」" }),
          date: Type.Optional(Type.String({ description: "日期 YYYY-MM-DD，未知时省略" })),
          stops: Type.Array(
            Type.Object({
              time: Type.String({ description: "建议到达时间，HH:mm" }),
              name: Type.String({ maxLength: 60, description: "地点名称，用高德返回的名称" }),
              location: Type.String({ description: "坐标「经度,纬度」，GCJ-02" }),
              kind: Type.Optional(
                Type.Union(
                  STOP_KINDS.map((kind) => Type.Literal(kind)),
                  { description: "start 出发 / sight 景点 / food 吃饭 / hotel 住宿 / transport 交通 / other 其他" },
                ),
              ),
              stayMinutes: Type.Optional(
                Type.Integer({ minimum: 1, maximum: 600, description: "建议停留分钟数" }),
              ),
              arriveBy: Type.Optional(
                Type.Union(
                  TRIP_TRANSPORT_MODES.map((mode) => Type.Literal(mode)),
                  {
                    description:
                      "从上一站到这一站的交通方式：walking 步行 / bicycling 骑行 / subway 地铁 / bus 公交 / taxi 打车 / driving 自驾 / railway 高铁火车。第一站省略；除第一站外都要填，网页地图据此画线并标注线路、出入口和耗时",
                  },
                ),
              ),
              note: Type.Optional(
                Type.String({ maxLength: 160, description: "门票、预约、提醒等一句话说明" }),
              ),
            }),
            { description: `按时间排序的停留点，每天最多 ${MAX_STOPS_PER_DAY} 个` },
          ),
        }),
        { minItems: 1, maxItems: MAX_DAYS, description: "按天组织的行程" },
      ),
    }),
    async execute(_toolCallId, params) {
      const draft = normalizeDraft(params);
      const plan = store.save(draft, params.planId);
      return jsonResult({
        planId: plan.id,
        title: plan.title,
        dayCount: plan.days.length,
        stopCount: plan.days.reduce((sum, day) => sum + day.stops.length, 0),
        message: "行程已保存并同步到网页，用户可以在右侧查看时间轴、地图与方案标签页。",
      });
    },
  });
}

type TripPlanParams = {
  title: string;
  summary?: string;
  city?: string;
  days: Array<{
    label: string;
    date?: string;
    stops: Array<{
      time: string;
      name: string;
      location: string;
      kind?: TripStopKind;
      stayMinutes?: number;
      arriveBy?: TripTransportMode;
      note?: string;
    }>;
  }>;
};

function normalizeDraft(params: TripPlanParams): TripPlanDraft {
  if (params.days.length === 0) {
    throw new Error("行程至少要包含一天");
  }
  if (params.days.length > MAX_DAYS) {
    throw new Error(`行程最多 ${MAX_DAYS} 天，当前 ${params.days.length} 天`);
  }

  const city = params.city?.trim() || undefined;
  if (city && !CITYCODE_PATTERN.test(city)) {
    throw new Error(`city 应为 citycode（如上海 021），不是城市名「${city}」；可用 amap_geocode 获取`);
  }

  return {
    title: params.title.trim(),
    summary: params.summary?.trim(),
    city,
    days: params.days.map((day, dayIndex) => {
      const label = day.label.trim();
      if (!label) throw new Error(`第 ${dayIndex + 1} 天缺少标签`);
      if (day.stops.length === 0) {
        throw new Error(`「${label}」没有任何停留点`);
      }
      if (day.stops.length > MAX_STOPS_PER_DAY) {
        throw new Error(`「${label}」有 ${day.stops.length} 个停留点，单日最多 ${MAX_STOPS_PER_DAY} 个`);
      }
      return {
        label,
        date: day.date?.trim(),
        stops: day.stops.map((stop, stopIndex) => {
          const where = `「${label}」第 ${stopIndex + 1} 个停留点`;
          if (!TIME_PATTERN.test(stop.time)) {
            throw new Error(`${where}的时间「${stop.time}」不是 HH:mm 格式`);
          }
          const location = parseLngLat(stop.location);
          if (!location) {
            throw new Error(`${where}的坐标「${stop.location}」格式错误，应为「经度,纬度」`);
          }
          const name = stop.name.trim();
          if (!name) throw new Error(`${where}缺少名称`);
          return {
            time: stop.time,
            name,
            location,
            kind: stop.kind ?? "sight",
            stayMinutes: stop.stayMinutes,
            arriveBy: stopIndex === 0 ? undefined : stop.arriveBy,
            note: stop.note?.trim(),
          };
        }),
      };
    }),
  };
}