import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { PlaceProvider } from "../providers/types.js";
import { detectOutOfScopePlace, scopeErrorMessage } from "../utils/scope.js";
import { categoryToType, poiCategorySchema } from "./poi-categories.js";
import { jsonResult } from "./result.js";

export function createSearchPoiTool(amap: PlaceProvider) {
  return defineTool({
    name: "amap_search_poi",
    label: "关键字搜索地点",
    description:
      "按关键词在城市内搜索 POI（酒店、餐厅、景点、地铁站等），返回名称、地址、坐标、评分、人均消费与营业时间。",
    parameters: Type.Object({
      keywords: Type.String({ description: "搜索关键词，如「外滩」「全季酒店」「本帮菜」" }),
      city: Type.Optional(Type.String({ description: "限定城市，如「上海」" })),
      category: Type.Optional(poiCategorySchema),
      limit: Type.Optional(
        Type.Integer({ minimum: 1, maximum: 25, default: 10, description: "返回条数上限" }),
      ),
    }),
    async execute(_toolCallId, params) {
      // 境外城市和以境外地名开头的关键词直接报边界，「日本料理」这类餐饮词不算
      const hit =
        detectOutOfScopePlace(params.keywords) ??
        (params.city ? detectOutOfScopePlace(params.city) : null);
      if (hit) throw new Error(scopeErrorMessage(hit));

      const category = params.category ?? "any";
      const pois = await amap.searchText({
        keywords: params.keywords,
        city: params.city,
        types: categoryToType(category),
        limit: params.limit,
      });
      return jsonResult({
        query: { keywords: params.keywords, city: params.city, category },
        count: pois.length,
        pois,
      });
    },
  });
}