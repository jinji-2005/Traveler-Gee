import { randomUUID } from "node:crypto";
import type { PlanLegsResponse } from "../trip/routes.js";
import type { PlanningRoutes } from "../planning/route.js";
import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { parseLngLat } from "../amap/normalize.js";
import {
  TRIP_TRANSPORT_MODES,
  type TripPlan,
  type TripPlanDraft,
  type TripStopKind,
  type TripTransportMode,
} from "../trip/types.js";
import { MAX_STOPS_PER_DAY, MAX_TRIP_DAYS } from "../trip/limits.js";
import type { TripPlanStore } from "../trip/store.js";
import { planTargetSchema, resolvePlanTarget } from "./plan-target.js";
import { describeSchedule } from "./plan-view.js";
import { jsonResult } from "./result.js";

const STOP_KINDS: TripStopKind[] = ["start", "sight", "food", "hotel", "transport", "other"];
const TIME_PATTERN = /^([01]?\d|2[0-3]):[0-5]\d$/;
const CITYCODE_PATTERN = /^\d{3,4}$/;

/** 保存新方案，网页已选方案的改动交由用户确认。 */
export function createTripPlanTool(store: TripPlanStore, planning?: PlanningRoutes, requireApproval = false) {
  return defineTool({
    name: "trip_save_plan",
    label: "保存行程方案",
    executionMode: "sequential",
    description:
      "保存结构化行程供网页展示。每套新方案用 create 单独保存；修正已保存的方案用 update 并指定 target。网页已选方案的修改会生成待确认建议。坐标采用地点工具返回的真实坐标。",
    parameters: Type.Object({
      operation: Type.Union([Type.Literal("create"), Type.Literal("update")]),
      target: Type.Optional(planTargetSchema),
      citycode: Type.Optional(Type.String({ pattern: "^0[0-9]{2,3}$", description: "公交起终点同城 citycode，如上海 021" })),
      transportMode: Type.Optional(Type.Union([
        Type.Literal("walking"), Type.Literal("driving"), Type.Literal("transit"), Type.Literal("bicycling"),
      ])),
      changeReason: Type.Optional(Type.String({ maxLength: 240, description: "说明建议调整的原因及重点" })),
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
              locked: Type.Optional(Type.Boolean({ description: "用户明确指定的固定活动" })),
              time: Type.String({ description: "建议到达时间，HH:mm" }),
              name: Type.String({ maxLength: 60, description: "地点名称，用高德返回的名称" }),
              location: Type.String({ description: "坐标「经度,纬度」，GCJ-02" }),
              address: Type.Optional(
                Type.String({ maxLength: 120, description: "高德返回的地址，网页展示用；换地点时同步更新" }),
              ),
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
            }, { additionalProperties: false }),
            { description: `按时间排序的停留点，每天最多 ${MAX_STOPS_PER_DAY} 个` },
          ),
        }),
        { minItems: 1, maxItems: MAX_TRIP_DAYS, description: "按天组织的行程" },
      ),
    }, { additionalProperties: false }),
    async execute(_toolCallId, params, signal) {
      if (params.operation === "create" && params.target !== undefined) {
        throw new Error("新建方案请省略 target；修改已有行程请使用 update");
      }
      if (params.operation !== "create" && !params.target) {
        throw new Error("修改行程需要指定 target，可使用 current 或完整方案标题");
      }
      const current = params.target && resolvePlanTarget(store, params.target);
      const draft = { ...normalizeDraft(params), citycode: params.citycode, transportMode: params.transportMode };
      if ((draft.transportMode ?? current?.transportMode) === "transit" && !(draft.city ?? draft.citycode ?? current?.city ?? current?.citycode)) {
        throw new Error("公交规划需要 citycode，例如上海 021");
      }
      if (current) reuseStopIds(draft, current);
      signal?.throwIfAborted();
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
        const summary = {
          title: plan.title, pendingApproval: true,
          beforeSeconds: proposal.beforeSeconds, afterSeconds: proposal.afterSeconds,
          message: "建议已发到行程栏，等待用户确认，当前方案尚未改动。",
        };
        return jsonResult<{ planId: string } & Record<string, unknown>>(
          { ...summary, planId: current.id, proposalId: proposal.id, schedule: after.schedule },
          { ...summary, schedule: describeSchedule(plan, after.schedule) },
        );
      }
      const pending = store.prepareSave(draft, current?.id);
      const routes = await planning?.preview(pending.plan, signal);
      signal?.throwIfAborted();
      const plan = pending.commit(routes);
      const summary = {
        title: plan.title,
        dayCount: plan.days.length,
        stopCount: plan.days.reduce((sum, day) => sum + day.stops.length, 0),
        routesTruncated: routes?.truncated,
        message: "行程已保存，可在行程栏查看。",
      };
      const modelRoutes = routes?.days.map(({ label, legs }, index) => ({
        label,
        legs: legs.map(({ polyline: _polyline, segments: _segments, fromStopId, toStopId, ...leg }) => {
          const stops = plan.days[index]?.stops;
          return {
            from: stops?.find((stop) => stop.id === fromStopId)?.name,
            to: stops?.find((stop) => stop.id === toStopId)?.name,
            ...leg,
          };
        }),
      }));
      return jsonResult<{ planId: string } & Record<string, unknown>>(
        { ...summary, planId: plan.id, schedule: routes?.schedule, routes: routes?.days.map(({ label, legs }) => ({
          label, legs: legs.map(({ polyline: _polyline, segments: _segments, ...leg }) => leg),
        })) },
        { ...summary, schedule: describeSchedule(plan, routes?.schedule), routes: modelRoutes },
      );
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
  city?: string;
  days: Array<{
    label: string;
    date?: string;
    stops: Array<{
      locked?: boolean;
      time: string;
      name: string;
      location: string;
      address?: string;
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
  if (params.days.length > MAX_TRIP_DAYS) {
    throw new Error(`行程最多 ${MAX_TRIP_DAYS} 天，当前 ${params.days.length} 天`);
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
            locked: stop.locked,
            time: stop.time,
            name,
            location,
            address: stop.address?.trim() || undefined,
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

function reuseStopIds(draft: TripPlanDraft, current: TripPlan): void {
  for (const [index, day] of draft.days.entries()) {
    const previous = current.days[index];
    if (!previous || previous.date !== day.date) continue;
    for (const stop of day.stops) {
      const samePlace = (item: typeof stop) => item.name === stop.name &&
        item.location.lng === stop.location.lng && item.location.lat === stop.location.lat;
      const sameVisit = (item: typeof stop) => samePlace(item) && item.time === stop.time;
      const exact = previous.stops.filter(sameVisit);
      const matches = exact.length === 1 && day.stops.filter(sameVisit).length === 1
        ? exact
        : day.stops.filter(samePlace).length === 1 ? previous.stops.filter(samePlace) : [];
      const match = matches.length === 1 ? matches[0] : undefined;
      if (match) {
        stop.id = match.id;
        stop.kind ??= match.kind;
      }
    }
  }
}
