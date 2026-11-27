import type { LngLat, PoiSummary } from "../amap/types.js";
import { distanceMeters } from "../utils/geo.js";

/** 一个地点的图片集合：从高德 POI 的 photos 数组里挑出最多 8 张 */
export interface PlacePhotos {
  name: string;
  address?: string;
  /** 命中 POI 与所选地点的直线距离（米） */
  distanceMeters: number;
  /** 封面图在前；不足 3 张时从同名/包含名称的其他 POI 补图 */
  photos: string[];
}

/** 只允许高德图片域名，避免把外部 URL 直接塞进 <img> */
const PHOTO_HOST_SUFFIXES = [".autonavi.com", ".amap.com"];
const MAX_PHOTOS = 8;
const MIN_PHOTOS = 3;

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

interface RankedPoi {
  poi: PoiSummary;
  sourceRank: number;
  nameRank: number;
  distance: number;
}

/**
 * 从候选 POI 里挑出「最匹配」的一家，并返回它的一组图片。
 * 排序键：封面图优先 → 同名优先 → 距离近优先；
 * 主 POI 不足 3 张时，从同名/名称包含的其他 POI 补图，避免只看到一张。
 */
export function pickPlacePhotos(
  pois: PoiSummary[],
  target: LngLat | undefined,
  options: PhotoLookupOptions = {},
): PlacePhotos | undefined {
  const maxDistanceMeters = options.maxDistanceMeters ?? 20_000;
  const preferredName = options.preferredName?.trim();
  const ranked: RankedPoi[] = [];

  for (const poi of pois) {
    const urls = collectPhotoUrls(poi);
    if (urls.length === 0) continue;
    const distance = target ? distanceMeters(poi.location, target) : 0;
    if (target && distance > maxDistanceMeters) continue;
    ranked.push({
      poi,
      sourceRank: Math.min(...urls.map(photoSourceRank)),
      nameRank: nameMatchRank(poi.name, preferredName),
      distance,
    });
  }

  ranked.sort((a, b) =>
    compareKey(
      [a.sourceRank, a.nameRank, a.distance],
      [b.sourceRank, b.nameRank, b.distance],
    ),
  );

  const best = ranked[0];
  if (!best) return undefined;

  const photos: string[] = [];
  appendPhotos(photos, collectPhotoUrls(best.poi));
  // 只有一张封面图时，从同名/包含名称的 POI 再补几张，保证至少 3 张
  if (photos.length < MIN_PHOTOS) {
    for (const candidate of ranked.slice(1)) {
      if (candidate.nameRank > 1) continue;
      appendPhotos(photos, collectPhotoUrls(candidate.poi));
      if (photos.length >= MIN_PHOTOS) break;
    }
  }

  return {
    name: best.poi.name,
    address: best.poi.address,
    distanceMeters: Math.round(best.distance),
    photos: photos.slice(0, MAX_PHOTOS),
  };
}

/** 取一个 POI 的全部图片，按「封面图优先」稳定排序 */
function collectPhotoUrls(poi: PoiSummary): string[] {
  const urls = poi.photoUrls ?? (poi.photoUrl ? [poi.photoUrl] : []);
  return urls
    .filter((url) => isAmapPhotoUrl(url))
    .sort((a, b) => photoSourceRank(a) - photoSourceRank(b));
}

function appendPhotos(target: string[], urls: string[]): void {
  for (const url of urls) {
    if (target.length >= MAX_PHOTOS) return;
    if (!target.includes(url)) target.push(url);
  }
}

function compareKey(a: [number, number, number], b: [number, number, number]): number {
  for (let index = 0; index < a.length; index += 1) {
    const left = a[index] ?? 0;
    const right = b[index] ?? 0;
    if (left !== right) return left - right;
  }
  return 0;
}
