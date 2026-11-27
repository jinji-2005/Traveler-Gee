import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { PlaceProvider } from "../providers/types.js";
import { parseLngLat } from "../amap/normalize.js";
import { jsonResult } from "./result.js";

export function createRegeocodeTool(amap: PlaceProvider) {
  return defineTool({
    name: "amap_regeocode",
    label: "逆地理编码",
    description: "把坐标转换为结构化地址（省市区、街道、门牌），用于「这个坐标是哪儿」。",
    parameters: Type.Object({
      location: Type.String({ description: "坐标「经度,纬度」" }),
    }),
    async execute(_toolCallId, params) {
      const location = parseLngLat(params.location);
      if (!location) {
        throw new Error(`坐标格式错误：${params.location}，应形如「121.423777,31.178945」`);
      }
      const address = await amap.regeocode(location);
      if (!address) {
        throw new Error(`未能解析坐标：${params.location}`);
      }
      return jsonResult({ address });
    },
  });
}