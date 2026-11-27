import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { PlaceProvider } from "../providers/types.js";
import { jsonResult } from "./result.js";

export function createPoiDetailTool(amap: PlaceProvider) {
  return defineTool({
    name: "amap_poi_detail",
    label: "POI 详情",
    description:
      "用 POI ID 查询详情：电话、营业时间、评分、人均消费、图片等。搜索结果信息不足时再调用。",
    parameters: Type.Object({
      id: Type.String({ description: "高德 POI ID，来自搜索结果的 id 字段" }),
    }),
    async execute(_toolCallId, params) {
      const poi = await amap.poiDetail(params.id);
      if (!poi) {
        throw new Error(`未找到 POI：${params.id}`);
      }
      return jsonResult({ poi });
    },
  });
}