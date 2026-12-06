import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { parseLngLat } from "../../amap/normalize.js";
import { formatLngLat, type LngLat, type PoiSummary } from "../../amap/types.js";
import type { PlaceProvider } from "../../providers/types.js";
import { jsonResult } from "../../tools/result.js";
import { distanceMeters } from "../../utils/geo.js";

/** 高德「餐饮服务」分类码 */
const RESTAURANT_TYPE = "050000";
const DEFAULT_RADIUS_METERS = 1500;
const DEFAULT_LIMIT = 5;
const MIN_RATING = 4;
const RELAXED_RATING = 3.5;
const MAX_ENRICH = 3;

/** 用餐时段对应的合理到达窗口（分钟） */
const MEAL_WINDOWS = {
  lunch: { start: 11 * 60 + 30, end: 13 * 60 + 30, label: "午餐 11:30-13:30" },
  dinner: { start: 17 * 60 + 30, end: 19 * 60 + 30, label: "晚餐 17:30-19:30" },
} as const;

export type MealTime = keyof typeof MEAL_WINDOWS | "any";

/** 常见城市的默认菜系关键词；没有命中时退回「餐厅」 */
const CITY_CUISINE: Record<string, string> = {
  上海: "本帮菜",
  杭州: "杭帮菜",
  北京: "北京菜",
  南京: "淮扬菜",
  苏州: "苏帮菜",
  成都: "川菜",
  重庆: "火锅",
  广州: "粤菜",
  深圳: "粤菜",
  西安: "陕西菜",
  武汉: "湖北菜",
  长沙: "湘菜",
  厦门: "闽南菜",
};

export const foodSearchSchema = Type.Object({
  location: Type.String({
    description: "当前停留点或计划吃午饭/晚饭的位置，「经度,纬度」；结果按到这里直线距离排序",
  }),
  city: Type.Optional(
    Type.String({
      maxLength: 20,
      description: "城市名，如「上海」；用于城市内关键词搜索和默认菜系推断，越全越好",
    }),
  ),
  cuisine: Type.Optional(
    Type.String({
      maxLength: 20,
      description:
        "菜系或品类关键词，如「本帮菜」「小吃」「面馆」「火锅」「咖啡」；省略时按城市推断，再退回「餐厅」",
    }),
  ),
  mealTime: Type.Optional(
    Type.Union([Type.Literal("lunch"), Type.Literal("dinner"), Type.Literal("any")], {
      default: "any",
      description: "用餐时段；lunch 11:30-13:30，dinner 17:30-19:30，any 不校验营业时间",
    }),
  ),
  budgetMin: Type.Optional(
    Type.Integer({
      minimum: 1,
      maximum: 5000,
      description:
        "人均下限（元），用于「一百多」「一百大几十」「150 以上」这类说法；和 budgetPerPerson 一起构成区间",
    }),
  ),
  budgetPerPerson: Type.Optional(
    Type.Integer({
      minimum: 1,
      maximum: 5000,
      description: "人均上限（元）；「100 以内」只传这个，不传下限",
    }),
  ),
  radiusMeters: Type.Optional(
    Type.Integer({ minimum: 200, maximum: 5000, default: DEFAULT_RADIUS_METERS }),
  ),
  limit: Type.Optional(Type.Integer({ minimum: 3, maximum: 8, default: DEFAULT_LIMIT })),
});

export interface FoodSearchParams {
  location: LngLat;
  city?: string;
  cuisine?: string;
  mealTime?: MealTime;
  budgetMin?: number;
  budgetPerPerson?: number;
  radiusMeters?: number;
  limit?: number;
}

export interface FoodCandidate {
  poi: PoiSummary;
  distanceMeters: number;
  /** 营业时间是否覆盖用餐窗口；undefined 表示高德没给营业时间 */
  mealTimeCovered?: boolean;
}

export interface FoodSelection {
  candidates: FoodCandidate[];
  warnings: string[];
  /** 本次实际使用的评分门槛 */
  minRating: number;
}

/** 选择并排序候选：过滤距离/预算/饭点，评分优先，其次距离 */
export function selectFoodCandidates(
  pois: PoiSummary[],
  target: LngLat,
  options: {
    radiusMeters: number;
    mealTime: MealTime;
    budgetMin?: number;
    budgetPerPerson?: number;
    limit: number;
  },
): FoodSelection {
  const warnings: string[] = [];
  const prepared: FoodCandidate[] = [];

  for (const poi of mergePois(pois)) {
    const distance = distanceMeters(poi.location, target);
    if (distance > options.radiusMeters) continue;
    const covered = coversMealTime(poi.openTime, options.mealTime);
    if (covered === false) continue;
    // 设了下限时必须确认报价，否则无法证明它落在区间内；只设上限时仍保留无报价店并标注
    if (options.budgetMin !== undefined && poi.costYuan === undefined) continue;
    if (
      options.budgetMin !== undefined &&
      poi.costYuan !== undefined &&
      poi.costYuan < options.budgetMin
    ) {
      continue;
    }
    if (
      options.budgetPerPerson !== undefined &&
      poi.costYuan !== undefined &&
      poi.costYuan > options.budgetPerPerson
    ) {
      continue;
    }
    prepared.push({ poi, distanceMeters: Math.round(distance), mealTimeCovered: covered });
  }

  if (prepared.length === 0) return { candidates: [], warnings, minRating: MIN_RATING };

  const rated = prepared.filter((candidate) => candidate.poi.rating !== undefined);
  let minRating = MIN_RATING;
  let pool = rated.filter((candidate) => (candidate.poi.rating ?? 0) >= minRating);
  if (pool.length < 3 && rated.length >= 3) {
    const relaxed = rated.filter((candidate) => (candidate.poi.rating ?? 0) >= RELAXED_RATING);
    if (relaxed.length > pool.length) {
      minRating = RELAXED_RATING;
      pool = relaxed;
      warnings.push(`附近高分餐厅较少，评分门槛已从 ${MIN_RATING} 放宽到 ${RELAXED_RATING}`);
    }
  }
  if (pool.length === 0) {
    pool = prepared;
    warnings.push("没有达到评分门槛的餐厅，已按距离推荐；评分与营业时间需到店确认");
  } else if (prepared.length > pool.length) {
    warnings.push(`已过滤 ${prepared.length - pool.length} 家评分/预算/饭点不合适的结果`);
  }

  pool.sort(compareFoodCandidate);
  // 评分缺失的店排在有评分的后面，仅用于补足数量
  const unrated = prepared
    .filter((candidate) => candidate.poi.rating === undefined)
    .sort((a, b) => a.distanceMeters - b.distanceMeters);
  const ordered = [...new Map([...pool, ...unrated].map((item) => [item.poi.id, item])).values()];

  return { candidates: ordered.slice(0, options.limit), warnings, minRating };
}

function compareFoodCandidate(a: FoodCandidate, b: FoodCandidate): number {
  const ratingA = a.poi.rating ?? -1;
  const ratingB = b.poi.rating ?? -1;
  if (ratingB !== ratingA) return ratingB - ratingA;
  const coverA = a.mealTimeCovered === true ? 0 : a.mealTimeCovered === undefined ? 1 : 2;
  const coverB = b.mealTimeCovered === true ? 0 : b.mealTimeCovered === undefined ? 1 : 2;
  if (coverA !== coverB) return coverA - coverB;
  return a.distanceMeters - b.distanceMeters;
}

/** 解析「10:30-14:00 16:30-21:00」这类营业时间为分钟区间 */
export function parseOpenPeriods(
  openTime: string | undefined,
): Array<{ start: number; end: number }> {
  if (!openTime) return [];
  const periods: Array<{ start: number; end: number }> = [];
  const pattern = /(\d{1,2}):(\d{2})\s*[-~—至到]\s*(\d{1,2}):(\d{2})/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(openTime)) !== null) {
    const start = toMinutes(match[1], match[2]);
    const end = toMinutes(match[3], match[4]);
    if (start !== undefined && end !== undefined) periods.push({ start, end });
  }
  return periods;
}

function toMinutes(hoursText: string | undefined, minutesText: string | undefined): number | undefined {
  const hours = Number(hoursText);
  const minutes = Number(minutesText);
  if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return undefined;
  if (hours < 0 || hours > 24 || minutes < 0 || minutes > 59) return undefined;
  return hours * 60 + minutes;
}

/** 营业时间是否覆盖用餐窗口；高德没给营业时间时返回 undefined（不等于不营业） */
export function coversMealTime(
  openTime: string | undefined,
  mealTime: MealTime,
): boolean | undefined {
  if (mealTime === "any") return undefined;
  const periods = parseOpenPeriods(openTime);
  if (periods.length === 0) return undefined;
  const window = MEAL_WINDOWS[mealTime];
  return periods.some(({ start, end }) => start < window.end && end > window.start);
}

export function resolveCuisineKeyword(cuisine: string | undefined, city: string | undefined): string {
  const trimmed = cuisine?.trim();
  if (trimmed) return trimmed;
  if (!city) return "餐厅";
  const matched = Object.entries(CITY_CUISINE).find(([name]) => city.includes(name));
  return matched?.[1] ?? "餐厅";
}

export interface FoodSearchResult {
  query: {
    location: string;
    city?: string;
    cuisine: string;
    mealTime: MealTime;
    budgetMin?: number;
    budgetPerPerson?: number;
    radiusMeters: number;
  };
  count: number;
  candidates: Array<{
    id: string;
    name: string;
    rating?: number;
    costYuan?: number;
    openTime?: string;
    distanceMeters: number;
    address?: string;
    signatureDishes: string[];
    mealTimeCovered?: boolean;
    note: string;
  }>;
  warnings: string[];
  notice: string;
}

/**
 * 查询附近餐厅：周边 + 城市关键词合并，过滤评分/预算/饭点，补前几家的详情后排序。
 * 只使用高德实时 POI 数据，不提供菜单、排队或预约信息。
 */
export async function searchFood(
  provider: PlaceProvider,
  params: FoodSearchParams,
  signal?: AbortSignal,
): Promise<FoodSearchResult> {
  if (
    params.budgetMin !== undefined &&
    params.budgetPerPerson !== undefined &&
    params.budgetMin > params.budgetPerPerson
  ) {
    throw new Error(
      `人均下限（${params.budgetMin}）不能高于上限（${params.budgetPerPerson}）；「100 左右」请用 min=85/max=115 这类区间`,
    );
  }
  const cuisine = resolveCuisineKeyword(params.cuisine, params.city);
  const radiusMeters = params.radiusMeters ?? DEFAULT_RADIUS_METERS;
  const mealTime = params.mealTime ?? "any";
  const limit = params.limit ?? DEFAULT_LIMIT;
  const warnings: string[] = [];

  const around = await provider.searchAround({
    location: params.location,
    keywords: cuisine,
    types: RESTAURANT_TYPE,
    radiusMeters,
    limit: 12,
  });
  signal?.throwIfAborted();

  let text: PoiSummary[] = [];
  if (params.city) {
    text = await provider.searchText({
      keywords: cuisine,
      city: params.city,
      types: RESTAURANT_TYPE,
      limit: 12,
    });
    signal?.throwIfAborted();
  } else {
    warnings.push("未提供 city，只搜索了当前位置周边；补充城市可以扩大候选范围");
  }

  let pois = mergePois([...around, ...text]);
  const options = {
    radiusMeters,
    mealTime,
    budgetMin: params.budgetMin,
    budgetPerPerson: params.budgetPerPerson,
    limit,
  };
  let selection = selectFoodCandidates(pois, params.location, options);

  if (selection.candidates.length === 0) {
    const fallback = await provider.searchAround({
      location: params.location,
      keywords: "餐厅",
      types: RESTAURANT_TYPE,
      radiusMeters,
      limit: 12,
    });
    signal?.throwIfAborted();
    pois = mergePois([...pois, ...fallback]);
    selection = selectFoodCandidates(pois, params.location, options);
    if (selection.candidates.length > 0) {
      warnings.push(`「${cuisine}」附近没有合适结果，已放宽为「餐厅」`);
    }
  }

  // 前几家缺评分/人均/营业时间/招牌菜时补一次详情，避免模型拿残缺字段编造
  const detailTargets = selection.candidates.slice(0, MAX_ENRICH).filter((candidate) => {
    const poi = candidate.poi;
    return (
      poi.rating === undefined ||
      poi.costYuan === undefined ||
      poi.openTime === undefined ||
      poi.tag === undefined
    );
  });
  for (const candidate of detailTargets) {
    const detail = await provider.poiDetail(candidate.poi.id);
    signal?.throwIfAborted();
    if (detail) {
      pois = pois.map((poi) => (poi.id === candidate.poi.id ? mergePoi(poi, detail) : poi));
    }
  }
  if (detailTargets.length > 0) {
    selection = selectFoodCandidates(pois, params.location, options);
    warnings.push(...selection.warnings);
  }

  const candidates = selection.candidates.map((candidate) => ({
    id: candidate.poi.id,
    name: candidate.poi.name,
    rating: candidate.poi.rating,
    costYuan: candidate.poi.costYuan,
    openTime: candidate.poi.openTime,
    distanceMeters: candidate.distanceMeters,
    address: candidate.poi.address,
    signatureDishes: splitTags(candidate.poi.tag),
    mealTimeCovered: candidate.mealTimeCovered,
    note: buildNote(candidate),
  }));

  if (candidates.length === 0) {
    warnings.push(
      "当前预算区间 / 半径 / 菜系下没有符合条件的餐厅；可放宽预算、扩大半径或换菜系，不建议用低分店凑数。",
    );
  }

  return {
    query: {
      location: formatLngLat(params.location),
      city: params.city,
      cuisine,
      mealTime,
      budgetMin: params.budgetMin,
      budgetPerPerson: params.budgetPerPerson,
      radiusMeters,
    },
    count: candidates.length,
    candidates,
    warnings: [...new Set([...warnings, ...selection.warnings])],
    notice:
      "评分、人均和营业时间来自高德 POI，可能过期；距离是直线距离，菜单/排队/预约信息不在此接口内，均以到店为准。",
  };
}

function buildNote(candidate: FoodCandidate): string {
  const poi = candidate.poi;
  const rating = poi.rating !== undefined ? `评分 ${poi.rating.toFixed(1)}` : "暂无评分";
  const cost = poi.costYuan !== undefined ? `人均约 ¥${poi.costYuan}` : "人均未知";
  const open = poi.openTime ? `营业 ${poi.openTime}` : "营业时间未知";
  return `${rating} · ${cost} · ${open} · 距此约 ${candidate.distanceMeters} 米`;
}

function splitTags(tag: string | undefined): string[] {
  if (!tag) return [];
  return [
    ...new Set(
      tag
        .split(/[,，/、]/)
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  ].slice(0, 6);
}

function mergePois(pois: PoiSummary[]): PoiSummary[] {
  const map = new Map<string, PoiSummary>();
  for (const poi of pois) {
    const existing = map.get(poi.id);
    map.set(poi.id, existing ? mergePoi(existing, poi) : poi);
  }
  return [...map.values()];
}

function mergePoi(base: PoiSummary, extra: PoiSummary): PoiSummary {
  return {
    ...base,
    address: base.address ?? extra.address,
    tel: base.tel ?? extra.tel,
    distanceMeters: base.distanceMeters ?? extra.distanceMeters,
    rating: base.rating ?? extra.rating,
    costYuan: base.costYuan ?? extra.costYuan,
    openTime: base.openTime ?? extra.openTime,
    photoUrl: base.photoUrl ?? extra.photoUrl,
    photoUrls: base.photoUrls ?? extra.photoUrls,
    tag: base.tag ?? extra.tag,
  };
}

/** 推荐附近餐厅：按菜系/预算/饭点过滤，返回评分、人均、招牌菜和距离 */
export function createFoodSearchTool(provider: PlaceProvider) {
  return defineTool({
    name: "amap_search_food",
    label: "推荐附近餐厅",
    description:
      "按当前位置、菜系、人均区间和用餐时段找餐厅：合并周边与城市关键词结果，过滤低分/超预算/低于预算下限/饭点关门，返回评分、人均、营业时间、招牌菜和直线距离。找吃的优先用它，不要再用 amap_search_nearby 泛搜「美食」。",
    parameters: foodSearchSchema,
    async execute(_toolCallId, params, signal) {
      const location = parseLngLat(params.location);
      if (!location) {
        throw new Error(`坐标格式错误：${params.location}，应形如「121.475213,31.228827」`);
      }
      const result = await searchFood(
        provider,
        {
          location,
          city: params.city?.trim() || undefined,
          cuisine: params.cuisine?.trim() || undefined,
          mealTime: params.mealTime ?? "any",
          budgetMin: params.budgetMin,
          budgetPerPerson: params.budgetPerPerson,
          radiusMeters: params.radiusMeters,
          limit: params.limit,
        },
        signal,
      );
      return jsonResult({ ...result });
    },
  });
}
