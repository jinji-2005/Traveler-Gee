import type { AmapClient } from "./client.js";
import type { LngLat, PoiSummary } from "./types.js";
import { distanceMeters } from "../utils/geo.js";

/** 高德 POI 分类码：地铁站出入口 */
const EXIT_TYPECODE = "150501";
const EXIT_PATTERN = /([0-9]{1,2}|[A-Za-z])\s*号口/;

export interface StationExit {
  exit: string;
  name: string;
  location: LngLat;
}

/** 找到地铁站的站点 POI（排除「X号口」这类出入口 POI） */
export async function findMetroStation(
  amap: Pick<AmapClient, "searchAround" | "searchText">,
  name: string,
  city: string,
): Promise<PoiSummary | undefined> {
  const keyword = /地铁站$/.test(name) ? name : `${name}地铁站`;
  const pois = await amap.searchText({ keywords: keyword, city, types: "150500", limit: 10 });
  const station = pois.find((poi) => poi.typecode !== EXIT_TYPECODE && !EXIT_PATTERN.test(poi.name));
  return station ?? pois[0];
}

/** 列出站点周边所有带编号的出入口 */
export async function listStationExits(
  amap: Pick<AmapClient, "searchAround" | "searchText">,
  station: PoiSummary,
  radiusMeters = 900,
): Promise<StationExit[]> {
  const pois = await amap.searchAround({
    location: station.location,
    keywords: "出入口",
    radiusMeters,
    limit: 25,
  });

  const seen = new Set<string>();
  const exits: StationExit[] = [];
  for (const poi of pois) {
    if (poi.typecode !== EXIT_TYPECODE) continue;
    const match = EXIT_PATTERN.exec(poi.name);
    if (!match) continue;
    const label = `${match[1]}号口`;
    if (seen.has(label)) continue;
    seen.add(label);
    exits.push({ exit: label, name: poi.name, location: poi.location });
  }
  return exits;
}

/** 选出离目标点最近的出入口 */
export function nearestExit(exits: StationExit[], target: LngLat): StationExit | undefined {
  let best: StationExit | undefined;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const exit of exits) {
    const distance = distanceMeters(exit.location, target);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = exit;
    }
  }
  return best;
}

/** 站点 + 周边出入口 */
export interface MetroHub {
  station: PoiSummary;
  exits: StationExit[];
  /** 距离查询点最近的出入口 */
  nearestExit?: StationExit;
}

/**
 * 找到离某个点最近的地铁站，并一次性带回它的出入口。
 * 只发一次周边搜索：结果里同时包含「XX地铁站」(150500) 和「XX地铁站N号口」(150501)。
 */
export async function findMetroHubNear(
  amap: Pick<AmapClient, "searchAround" | "searchText">,
  point: LngLat,
  radiusMeters = 1000,
): Promise<MetroHub | undefined> {
  const pois = await amap.searchAround({
    location: point,
    keywords: "地铁站",
    radiusMeters,
    limit: 25,
  });

  const stations = pois
    .filter((poi) => poi.typecode === "150500" && !EXIT_PATTERN.test(poi.name))
    .sort((a, b) => distanceMeters(a.location, point) - distanceMeters(b.location, point));
  const station = stations[0];
  if (!station) return undefined;

  const exits = collectExits(pois, station.location);
  if (exits.length === 0) {
    // 「地铁站」关键词通常只返回站点本身，编号出入口要单独再搜一次
    const exitPois = await amap.searchAround({
      location: station.location,
      keywords: "出入口",
      radiusMeters: 600,
      limit: 25,
    });
    exits.push(...collectExits(exitPois, station.location));
  }

  return { station, exits, nearestExit: nearestExit(exits, point) };
}

/** 从周边搜索结果里挑出属于该站点的编号出入口，按编号去重 */
function collectExits(pois: PoiSummary[], stationLocation: LngLat): StationExit[] {
  const seen = new Set<string>();
  const exits: StationExit[] = [];
  for (const poi of pois) {
    if (poi.typecode !== EXIT_TYPECODE) continue;
    if (distanceMeters(poi.location, stationLocation) > 600) continue;
    const match = EXIT_PATTERN.exec(poi.name);
    if (!match) continue;
    const label = `${match[1]}号口`;
    if (seen.has(label)) continue;
    seen.add(label);
    exits.push({ exit: label, name: poi.name, location: poi.location });
  }
  return exits;
}

/**
 * 给定站点名和目标点，返回最近的出入口编号。
 * 找不到站点或出入口时返回 undefined，由调用方降级为只写站名。
 */
export async function resolveNearestExit(
  amap: Pick<AmapClient, "searchAround" | "searchText">,
  stationName: string,
  city: string,
  target: LngLat,
): Promise<string | undefined> {
  const station = await findMetroStation(amap, stationName, city);
  if (!station) return undefined;
  const exits = await listStationExits(amap, station);
  return nearestExit(exits, target)?.exit;
}

/** 去掉站名里的「地铁站」后缀，用于展示 */
export function shortStationName(name: string): string {
  return name.replace(/\(地铁站\)|地铁站/g, "").trim();
}