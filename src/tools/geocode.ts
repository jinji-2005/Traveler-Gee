import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { PlaceProvider } from "../providers/types.js";
import { detectOutOfScopePlace, scopeErrorMessage } from "../utils/scope.js";
import { jsonResult } from "./result.js";

export function createGeocodeTool(amap: PlaceProvider) {
  return defineTool({
    name: "amap_geocode",
    label: "地理编码",
    description:
      "把地址或地点名称解析为高德 GCJ-02 坐标（经度,纬度），并返回省市区、adcode 与 citycode。公交/地铁规划前先用它拿到 citycode。",
    parameters: Type.Object({
      address: Type.String({
        description: "结构化地址或地点名，如「上海市徐汇区宜山路600号」或「外滩」",
      }),
      city: Type.Optional(
        Type.String({ description: "限定城市，如「上海」；地址已含城市时可省略" }),
      ),
    }),
    async execute(_toolCallId, params) {
      // 越界地名直接拒绝：让模型停下来说边界话术，而不是等一个空结果再发挥
      const hit =
        detectOutOfScopePlace(params.address) ??
        (params.city ? detectOutOfScopePlace(params.city) : null);
      if (hit) throw new Error(scopeErrorMessage(hit));

      const results = await amap.geocode(params.address, params.city);
      const taiwan = results.find((item) => item.adcode?.startsWith("71"));
      if (taiwan) {
        throw new Error(scopeErrorMessage({ token: taiwan.formattedAddress, kind: "taiwan" }));
      }
      return jsonResult({
        query: params.address,
        count: results.length,
        results,
      });
    },
  });
}