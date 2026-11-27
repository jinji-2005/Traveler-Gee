import { Type, type Static } from "typebox";
import type { PoiSummary } from "../../amap/types.js";
import { shortStationName } from "../../amap/metro.js";
import type { PlaceProvider, RouteProvider } from "../../providers/types.js";
import type { HotelCandidate, TravelWorkspace } from "../../trip/types.js";
import { distanceMeters } from "../../utils/geo.js";
import { POI_CATEGORY_TYPES } from "../../tools/poi-categories.js";

/** 酒店搜索可指定城市及区域，或在一个中心点周边搜索。 */
export const hotelSearchSchema = Type.Object({
  city: Type.Optional(Type.String({ minLength: 1, maxLength: 40 })),
  area: Type.Optional(Type.String({ minLength: 1, maxLength: 80 })),
  keyword: Type.Optional(Type.String({ minLength: 1, maxLength: 80 })),
  citycode: Type.Optional(Type.String({ pattern: "^[0-9]{3,4}$" })),
  center: Type.Optional(Type.Object({
    lng: Type.Number({ minimum: -180, maximum: 180 }),
    lat: Type.Number({ minimum: -90, maximum: 90 }),
  }, { additionalProperties: false })),
}, { additionalProperties: false });

const SHORTLIST = 3;

/** 缺少可用于检索的城市或中心坐标。 */
export class HotelQueryError extends Error {}

function averageCommute(candidate: HotelCandidate): number {
  if (candidate.commutes.length === 0 || candidate.commutes.some((route) => route.durationSeconds === null)) {
    return Infinity;
  }
  return candidate.commutes.reduce((sum, route) => sum + (route.durationSeconds ?? 0), 0) / candidate.commutes.length;
}

/** 先按坐标筛选少量酒店，再用高德地铁 POI 与样本路线比较交通便利性。 */
export async function searchHotels(
  provider: PlaceProvider & RouteProvider,
  workspace: TravelWorkspace,
  query: Static<typeof hotelSearchSchema>,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const active = workspace.plans.find((plan) => plan.id === workspace.activePlanId);
  const city = query.city?.trim() || workspace.requirements.destination?.trim();
  const citycode = query.citycode ?? active?.citycode;
  const anchors = active?.days.flatMap((day) => day.stops.find((stop) => stop.kind === "sight") ?? []) ?? [];
  const sample = [...new Map(anchors.map((stop) => [stop.name, stop])).values()].slice(0, 2);
  const anchor = sample[0]?.location;
  const center = query.center ?? (!query.area && !query.city ? anchor : undefined);
  if (!city && !center) throw new HotelQueryError("请提供酒店搜索城市或中心坐标");
  const venue = { types: POI_CATEGORY_TYPES.hotel, limit: 10 };
  const pois = center
    ? await provider.searchAround({ ...venue, location: center, radiusMeters: 3000, keywords: query.keyword })
    : await provider.searchText({ ...venue, city, keywords: [query.area, query.keyword || "酒店"].filter(Boolean).join(" ") });
  const unique = [...new Map(pois.filter((poi) => poi.id).map((poi) => [poi.id, poi])).values()];
  const reference = center ?? anchor;
  if (reference) unique.sort((a, b) => distanceMeters(a.location, reference) - distanceMeters(b.location, reference));
  const warnings: string[] = [];
  async function optional<T>(label: string, work: Promise<T>): Promise<T | undefined> {
    try {
      return await work;
    } catch (error) {
      warnings.push(`${label}：${error instanceof Error ? error.message : "高德查询失败"}`);
      return undefined;
    }
  }
  const hotels: HotelCandidate[] = [];
  for (const poi of unique.slice(0, SHORTLIST)) {
    signal?.throwIfAborted();
    const metro = await optional(`「${poi.name}」周边地铁查询失败`, provider.searchAround({
      location: poi.location, keywords: "地铁站", types: POI_CATEGORY_TYPES.subway, radiusMeters: 1200, limit: 15,
    }));
    const nearest = (metro ?? []).filter((item) => item.typecode === "150500").map((item: PoiSummary) => ({
      name: shortStationName(item.name), distanceMeters: Math.round(distanceMeters(poi.location, item.location)),
    })).sort((a, b) => a.distanceMeters - b.distanceMeters)[0];
    const commutes: HotelCandidate["commutes"] = [];
    for (const stop of sample) {
      signal?.throwIfAborted();
      const mode = distanceMeters(poi.location, stop.location) <= 1500 ? "walking" : citycode ? "transit" : "driving";
      const route = await optional(`「${poi.name}」到「${stop.name}」路线查询失败`, provider.planRoute({
        origin: poi.location, destination: stop.location, mode, city: citycode, cityd: citycode,
      }));
      commutes.push({ destination: stop.name, mode, durationSeconds: route?.durationSeconds ?? null });
    }
    hotels.push({
      id: poi.id, name: poi.name, location: poi.location,
      district: poi.district ?? null, address: poi.address ?? null, rating: poi.rating ?? null,
      nearestMetro: nearest ?? null, commutes, price: null, availability: "unknown",
    });
  }
  hotels.sort((a, b) => averageCommute(a) - averageCommute(b) ||
    (a.nearestMetro?.distanceMeters ?? Infinity) - (b.nearestMetro?.distanceMeters ?? Infinity) ||
    (b.rating ?? 0) - (a.rating ?? 0));
  const areas = [...new Set(hotels.flatMap((hotel) => hotel.district ? [hotel.district] : []))].map((district) => ({
    district, candidateIds: hotels.filter((hotel) => hotel.district === district).map((hotel) => hotel.id),
  }));
  return { hotels, areas, warnings };
}
