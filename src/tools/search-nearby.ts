import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { PlaceProvider } from "../providers/types.js";
import { parseLngLat } from "../amap/normalize.js";
import { categoryToType, poiCategorySchema } from "./poi-categories.js";
import { jsonResult } from "./result.js";

export function createSearchNearbyTool(amap: PlaceProvider) {
  return defineTool({
    name: "amap_search_nearby",
    label: "周边搜索",
    description:
      "以某个坐标为中心搜索周边 POI，适合「酒店附近有什么吃的」「地铁站周围 500 米」这类问题。",
    parameters: Type.Object({
      location: Type.String({ description: "中心点坐标，格式「经度,纬度」" }),
      keywords: Type.Optional(Type.String({ description: "关键词；只按类别筛选时可省略" })),
      category: Type.Optional(poiCategorySchema),
      radiusMeters: Type.Optional(
        Type.Integer({ minimum: 10, maximum: 50_000, default: 2000, description: "搜索半径（米）" }),
      ),
      limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 25, default: 10 })),
    }),
    async execute(_toolCallId, params) {
      const location = parseLngLat(params.location);
      if (!location) {
        throw new Error(`中心点坐标格式错误：${params.location}，应形如「121.423777,31.178945」`);
      }
      const category = params.category ?? "any";
      const pois = await amap.searchAround({
        location,
        keywords: params.keywords,
        types: categoryToType(category),
        radiusMeters: params.radiusMeters,
        limit: params.limit,
      });
      return jsonResult({
        query: { location: params.location, keywords: params.keywords, category },
        count: pois.length,
        pois,
      });
    },
  });
}