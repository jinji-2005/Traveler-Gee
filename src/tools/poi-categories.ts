import { Type } from "typebox";

/**
 * 常用高德 POI 分类码。
 * 完整分类见 https://lbs.amap.com/api/webservice/download
 */
export const POI_CATEGORY_TYPES = {
  any: undefined,
  hotel: "100000",
  restaurant: "050000",
  attraction: "110000",
  subway: "150500",
  shopping: "060000",
} as const;

export type PoiCategory = keyof typeof POI_CATEGORY_TYPES;

export const poiCategorySchema = Type.Union(
  [
    Type.Literal("any"),
    Type.Literal("hotel"),
    Type.Literal("restaurant"),
    Type.Literal("attraction"),
    Type.Literal("subway"),
    Type.Literal("shopping"),
  ],
  {
    description:
      "POI 类别：hotel 住宿、restaurant 餐饮、attraction 景点、subway 地铁站、shopping 购物、any 不限",
    default: "any",
  },
);

export function categoryToType(category: PoiCategory): string | undefined {
  return POI_CATEGORY_TYPES[category];
}