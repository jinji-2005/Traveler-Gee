import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { PlaceProvider } from "../providers/types.js";
import { parseLngLat } from "../amap/normalize.js";
import { detectOutOfScopePlace, scopeErrorMessage } from "../utils/scope.js";
import { jsonResult } from "./result.js";

/**
 * 地点联想工具：模型拿到用户说的模糊地点名时，先在这里挑一个真实候选，
 * 再拿候选的坐标去规划路线或写行程。和 amap_geocode 的分工是——
 * geocode 把「已知地址」转成坐标，search_place 负责「是不是这个地方」。
 */
export function createSearchPlaceTool(amap: PlaceProvider) {
  return defineTool({
    name: "amap_search_place",
    label: "搜索地点候选",
    description:
      "按关键词联想检索地点，返回名称、地址、GCJ-02 坐标、adcode、POI ID 与类别。用户只说了模糊的地点名（「那个武康大楼」「外滩附近」），或需要从多个同名地点里挑一个时用它；已经拿到完整地址要转坐标则用 amap_geocode。",
    parameters: Type.Object({
      keywords: Type.String({ description: "地点关键词，如「武康大楼」「外滩」" }),
      city: Type.Optional(Type.String({ description: "限定城市，如「上海」；同名地点多时建议传" })),
      location: Type.Optional(
        Type.String({
          description: "参考点坐标「经度,纬度」，传了会按直线距离排序并返回 distanceMeters",
        }),
      ),
      radiusMeters: Type.Optional(
        Type.Integer({
          minimum: 100,
          maximum: 50_000,
          description: "只保留参考点该半径内的候选（米），需要同时传 location",
        }),
      ),
      limit: Type.Optional(
        Type.Integer({ minimum: 1, maximum: 15, default: 8, description: "返回条数上限" }),
      ),
    }),
    async execute(_toolCallId, params) {
      const keywords = params.keywords.trim();
      if (!keywords) throw new Error("关键词不能为空，请传入地点名或关键词");

      // 境外城市与境外地名开头直接报边界，和 amap_search_poi 保持一致
      const hit =
        detectOutOfScopePlace(keywords) ??
        (params.city ? detectOutOfScopePlace(params.city) : null);
      if (hit) throw new Error(scopeErrorMessage(hit));

      let location;
      if (params.location) {
        location = parseLngLat(params.location);
        if (!location) {
          throw new Error(`参考点坐标格式错误：${params.location}，应形如「121.423777,31.178945」`);
        }
      }
      if (params.radiusMeters !== undefined && !location) {
        throw new Error("radiusMeters 需要配合 location 使用，否则无法判断距离");
      }

      const places = await amap.searchPlace({
        keywords,
        city: params.city,
        location,
        radiusMeters: params.radiusMeters,
        limit: params.limit,
      });

      const taiwan = places.find((place) => place.adcode?.startsWith("71"));
      if (taiwan) {
        throw new Error(scopeErrorMessage({ token: taiwan.name, kind: "taiwan" }));
      }

      return jsonResult({
        query: {
          keywords,
          city: params.city,
          location: params.location,
          radiusMeters: params.radiusMeters,
        },
        count: places.length,
        places: places.map((place) => ({
          name: place.name,
          address: place.address,
          location: place.location,
          adcode: place.adcode,
          poiId: place.poiId,
          category: place.category,
          distanceMeters: place.distanceMeters,
        })),
      });
    },
  });
}