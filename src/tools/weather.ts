import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { WeatherProvider } from "../providers/types.js";
import { detectOutOfScopePlace, scopeErrorMessage } from "../utils/scope.js";
import { jsonResult } from "./result.js";

export function createWeatherTool(amap: WeatherProvider) {
  return defineTool({
    name: "amap_weather",
    label: "天气预报",
    description: "查询城市未来 4 天天气预报（含白天/夜间天气、气温、风向风力）。",
    parameters: Type.Object({
      city: Type.String({ description: "城市名或 adcode，如「上海」或「310000」" }),
    }),
    async execute(_toolCallId, params) {
      // 天气接口只覆盖中国大陆城市，境外城市直接报边界而不是返回「未查询到」
      const hit = detectOutOfScopePlace(params.city);
      if (hit) throw new Error(scopeErrorMessage(hit));

      const report = await amap.weather(params.city);
      if (!report) {
        throw new Error(`未查询到天气：${params.city}`);
      }
      return jsonResult({ report });
    },
  });
}