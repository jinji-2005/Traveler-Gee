import type { LngLat, PoiSummary } from "../amap/types.js";
import { distanceMeters } from "../utils/geo.js";

/** 地点图片：来自高德 POI 的 photos[0]，只保留对外展示需要的字段 */
export interface PlacePhoto {
  name: string;
  address?: string;
  photoUrl: string;
  /** 命中 POI 与所选地点的直线距离（米） */
  distanceMeters: number;
}

/** 只允许高德图片域名，避免把外部 URL 直接塞进 <img> */
const PHOTO_HOST_SUFFIXES = [".autonavi.com", ".amap.com"];

/** 判断图片 URL 是否来自高德允许的域名 */
export function isAmapPhotoUrl(value: string | undefined): boolean {
  if (!value) return false;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") return false;
    return PHOTO_HOST_SUFFIXES.some((suffix) => url.hostname.endsWith(suffix));
  } catch {
    return false;
  }
}

/** 图片查找选项：优先同名 POI，并限制可接受的最远距离 */
export interface PhotoLookupOptions {
  maxDistanceMeters?: number;
  /** 停靠点名称；同名 POI 的图片优先，其次才按距离挑 */
  preferredName?: string;
}

/** 高德 POI 封面图（store.is）比评论图（aos-comment）更适合作为地点展示图 */
function photoSourceRank(photoUrl: string): number {
  try {
    return new URL(photoUrl).hostname === "store.is.autonavi.com" ? 0 : 1;
  } catch {
    return 2;
  }
}

/** 出入口、车站这类 POI 也有图，但通常不是用户想看的「地点图片」 */
const GENERIC_SUFFIXES = [
  "号口",
  "出入口",
  "地铁站",
  "公交站",
  "停车场",
  "售票处",
  "卫生间",
  "服务中心",
];

function nameMatchRank(name: string, preferredName: string | undefined): number {
  if (!preferredName) return 0;
  if (name === preferredName) return 0;
  const generic = GENERIC_SUFFIXES.some(
    (suffix) => name.includes(suffix) && !preferredName.includes(suffix),
  );
  // 出入口/车站类 POI 排到最后，避免「人民广场」配成「地铁站 20 号口」的图
  if (generic) return 3;
  if (name.includes(preferredName)) return 1;
  return 2;
}

/**
 * 从候选 POI 里挑一个「有图且离目标点最近」的。
 * 排序键：封面图优先 → 同名优先 → 距离近优先，避免同名 POI 配错图或配到评论图。
 */
export function pickPhotoPoi(
  pois: PoiSummary[],
  target: LngLat,
  options: PhotoLookupOptions = {},
): PlacePhoto | undefined {
  const maxDistanceMeters = options.maxDistanceMeters ?? 20_000;
  const preferredName = options.preferredName?.trim();
  let best: PoiSummary | undefined;
  let bestKey: [number, number, number] = [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY];

  for (const poi of pois) {
    const photoUrl = poi.photoUrl;
    if (!photoUrl || !isAmapPhotoUrl(photoUrl)) continue;
    const distance = distanceMeters(poi.location, target);
    if (distance > maxDistanceMeters) continue;

    const key: [number, number, number] = [
      photoSourceRank(photoUrl),
      nameMatchRank(poi.name, preferredName),
      distance,
    ];
    if (compareKey(key, bestKey) < 0) {
      best = poi;
      bestKey = key;
    }
  }

  const photoUrl = best?.photoUrl;
  if (!best || !photoUrl) return undefined;
  return {
    name: best.name,
    address: best.address,
    photoUrl,
    distanceMeters: Math.round(bestKey[2]),
  };
}

function compareKey(a: [number, number, number], b: [number, number, number]): number {
  for (let index = 0; index < a.length; index += 1) {
    const left = a[index] ?? 0;
    const right = b[index] ?? 0;
    if (left !== right) return left - right;
  }
  return 0;
}
