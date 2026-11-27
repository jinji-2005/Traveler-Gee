import { randomUUID } from "node:crypto";
import type { PlanLegsResponse } from "../trip/routes.js";
import type { PlanningRoutes } from "../planning/route.js";
import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { parseLngLat } from "../amap/normalize.js";
import type { TripPlanDraft, TripStopKind } from "../trip/types.js";
import type { TripPlanStore } from "../trip/store.js";
import { jsonResult } from "./result.js";

const MAX_DAYS = 7;
const MAX_STOPS_PER_DAY = 15;

const STOP_KINDS: TripStopKind[] = ["start", "sight", "food", "hotel", "transport", "other"];
const TIME_PATTERN = /^([01]?\d|2[0-3]):[0-5]\d$/;

/** 保存新方案，网页已选方案的改动交由用户确认。 */
export function createTripPlanTool(store: TripPlanStore, planning?: PlanningRoutes, requireApproval = false) {
  return defineTool({
    name: "trip_save_plan",
    label: "保存行程方案",
    description:
      "把一份最终行程以结构化数据保存到网页，用户可以在网页上查看时间轴、地图和方案对比。方案确定后必须调用；一次对话里给出多套备选方案时，每套都单独调用一次（不要传 planId）。修改同一方案时带原 planId；网页已选方案的改动会生成待确认建议。坐标必须用前面工具返回的真实坐标。",
    parameters: Type.Object({
      citycode: Type.Optional(Type.String({ pattern: "^0[0-9]{2,3}$", description: "公交起终点同城 citycode，如上海 021" })),
      transportMode: Type.Optional(Type.Union([
        Type.Literal("walking"), Type.Literal("driving"), Type.Literal("transit"), Type.Literal("bicycling"),
      ])),
      planId: Type.Optional(
        Type.String({ description: "待修改方案的 id；新建方案时省略" }),
      ),
      changeReason: Type.Optional(Type.String({ maxLength: 240, description: "说明建议调整的原因及重点" })),
      title: Type.String({ maxLength: 60, description: "方案标题，如「外滩豫园经典一日游」" }),
      summary: Type.Optional(
        Type.String({ maxLength: 240, description: "一句话概括，含天数、片区、适合人群" }),
      ),
      days: Type.Array(
        Type.Object({
          label: Type.String({ maxLength: 20, description: "天的标签，如「第一天」或「周六」" }),
          date: Type.Optional(Type.String({ description: "日期 YYYY-MM-DD，未知时省略" })),
          stops: Type.Array(
            Type.Object({
              id: Type.Optional(Type.String({ description: "修改已有停留点时保留原 id" })),
              locked: Type.Optional(Type.Boolean({ description: "用户明确指定的固定活动" })),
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
              note: Type.Optional(
                Type.String({ maxLength: 160, description: "到达方式、门票、提醒等一句话说明" }),
              ),
            }),
            { description: `按时间排序的停留点，每天最多 ${MAX_STOPS_PER_DAY} 个` },
          ),
        }),
        { minItems: 1, maxItems: MAX_DAYS, description: "按天组织的行程" },
      ),
    }),
    async execute(_toolCallId, params, signal) {
      const draft = { ...normalizeDraft(params), citycode: params.citycode, transportMode: params.transportMode };
      if (draft.transportMode === "transit" && !(draft.citycode ?? (params.planId && store.get(params.planId)?.citycode))) {
        throw new Error("公交规划需要 citycode，例如上海 021");
      }
      signal?.throwIfAborted();
      const current = params.planId ? store.get(params.planId) : undefined;
      if (requireApproval && current && current.id === store.getSelectedId() && planning) {
        const plan = store.previewUpdate(current.id, draft);
        const before = current.routes ?? await planning.preview(current, signal);
        const after = await planning.preview(plan, signal);
        const proposal = {
          id: randomUUID(), plan, baseRevision: current.revision, reason: params.changeReason?.trim(),
          beforeSeconds: totalSeconds(before), afterSeconds: totalSeconds(after),
          scheduleStatus: after.schedule?.status ?? "incomplete",
        };
        signal?.throwIfAborted();
        store.stageProposal(proposal);
        return jsonResult<Record<string, unknown>>({
          planId: current.id, proposalId: proposal.id, pendingApproval: true,
          beforeSeconds: proposal.beforeSeconds, afterSeconds: proposal.afterSeconds, schedule: after.schedule,
          message: "建议已发到行程栏，等待用户确认，当前方案尚未改动。",
        });
      }
      const plan = store.save(draft, params.planId);
      const routes = await planning?.routes(plan, signal);
      return jsonResult<Record<string, unknown>>({
        routes: routes?.days.map((day) => ({
          label: day.label,
          legs: day.legs.map(({ polyline: _polyline, ...leg }) => leg),
        })),
        routesTruncated: routes?.truncated,
        schedule: routes?.schedule,
        planId: plan.id,
        title: plan.title,
        dayCount: plan.days.length,
        stopCount: plan.days.reduce((sum, day) => sum + day.stops.length, 0),
        message: "行程已保存并同步到网页，用户可以在右侧查看时间轴、地图与方案标签页。",
      });
    },
  });
}

function totalSeconds(routes: PlanLegsResponse): number | null {
  const legs = routes.days.flatMap((day) => day.legs);
  if (routes.truncated || legs.some((leg) => leg.status !== "verified")) return null;
  return legs.reduce((total, leg) => total + leg.durationSeconds, 0);
}

type TripPlanParams = {
  title: string;
  summary?: string;
  days: Array<{
    label: string;
    date?: string;
    stops: Array<{
      id?: string;
      locked?: boolean;
      time: string;
      name: string;
      location: string;
      kind?: TripStopKind;
      stayMinutes?: number;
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

  return {
    title: params.title.trim(),
    summary: params.summary?.trim(),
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
            id: stop.id,
            locked: stop.locked,
            time: stop.time,
            name,
            location,
            kind: stop.kind ?? "sight",
            stayMinutes: stop.stayMinutes,
            note: stop.note?.trim(),
          };
        }),
      };
    }),
  };
}