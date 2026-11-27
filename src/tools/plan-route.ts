import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { RouteProvider } from "../providers/types.js";
import { parseLngLat } from "../amap/normalize.js";
import { formatDistance, formatDuration } from "../utils/format.js";
import { jsonResult } from "./result.js";

/** 单步导航指令超过该数量时截断，避免把上下文塞满 */
const MAX_STEPS = 30;

export function createPlanRouteTool(amap: RouteProvider) {
  return defineTool({
    name: "amap_plan_route",
    label: "路径规划",
    description:
      "计算两点之间的真实路线：driving 驾车、walking 步行、bicycling 骑行、transit 公交/地铁。返回距离、耗时、步骤与可绘图的 polyline。公交/地铁需要 citycode（可由 amap_geocode 获得）。",
    parameters: Type.Object({
      origin: Type.String({ description: "起点坐标「经度,纬度」" }),
      destination: Type.String({ description: "终点坐标「经度,纬度」" }),
      mode: Type.Union(
        [
          Type.Literal("driving"),
          Type.Literal("walking"),
          Type.Literal("bicycling"),
          Type.Literal("transit"),
        ],
        { description: "出行方式" },
      ),
      city: Type.Optional(
        Type.String({ description: "起点城市 citycode，如上海「021」；mode=transit 时必填" }),
      ),
      cityd: Type.Optional(
        Type.String({ description: "终点城市 citycode；跨城公交时填写，默认与 city 相同" }),
      ),
    }),
    async execute(_toolCallId, params) {
      const origin = parseLngLat(params.origin);
      const destination = parseLngLat(params.destination);
      if (!origin) throw new Error(`起点坐标格式错误：${params.origin}`);
      if (!destination) throw new Error(`终点坐标格式错误：${params.destination}`);

      const route = await amap.planRoute({
        origin,
        destination,
        mode: params.mode,
        city: params.city,
        cityd: params.cityd,
      });
      if (!route) {
        throw new Error("高德未返回可行路线，请检查起终点坐标是否在可规划范围内");
      }

      return jsonResult({
        mode: route.mode,
        distanceMeters: route.distanceMeters,
        distanceText: formatDistance(route.distanceMeters),
        durationSeconds: route.durationSeconds,
        durationText: formatDuration(route.durationSeconds),
        transfers: route.transfers,
        costYuan: route.costYuan,
        walkingDistanceMeters: route.walkingDistanceMeters,
        taxi: route.taxi,
        legs: route.legs,
        steps: route.steps?.slice(0, MAX_STEPS),
        stepsTruncated: (route.steps?.length ?? 0) > MAX_STEPS,
        polyline: route.polyline,
      });
    },
  });
}