import { takeAmapRequest } from "./request-budget.js";
import {
  asNumber,
  asObject,
  asText,
  normalizeGeocodes,
  normalizeInputTips,
  normalizePathRoute,
  normalizePois,
  normalizeRegeocode,
  normalizeTransit,
  normalizeWeather,
  poiToPlace,
} from "./normalize.js";
import { distanceMeters } from "../utils/geo.js";
import {
  formatLngLat,
  type AddressComponent,
  type GeocodeResult,
  type LngLat,
  type PlaceCandidate,
  type PoiSummary,
  type RouteMode,
  type RoutePlan,
  type StaticMapMarker,
  type StaticMapOptions,
  type WeatherReport,
} from "./types.js";

/** 高德认为「稍后重试可能成功」的错误码：QPS 超限、调用过于频繁 */
const RETRYABLE_INFOCODES = new Set(["10021", "10004"]);
const MAX_ATTEMPTS = 4;
const BASE_BACKOFF_MS = 600;

export class AmapError extends Error {
  readonly infocode: string | undefined;

  constructor(message: string, infocode?: string) {
    super(message);
    this.name = "AmapError";
    this.infocode = infocode;
  }

  get retryable(): boolean {
    return this.infocode !== undefined && RETRYABLE_INFOCODES.has(this.infocode);
  }
}

export type AmapQuery = Record<string, string | number | undefined>;

export interface AmapClientOptions {
  key: string;
  baseUrl?: string;
  qps?: number;
  timeoutMs?: number;
  /** 便于测试注入；默认使用全局 fetch */
  fetchImpl?: typeof fetch;
}

export interface SearchTextParams {
  keywords: string;
  city?: string;
  /** 高德 POI 分类码，如 100100（宾馆酒店） */
  types?: string;
  limit?: number;
}

export interface SearchAroundParams {
  location: LngLat;
  keywords?: string;
  types?: string;
  radiusMeters?: number;
  limit?: number;
}

export interface SearchPlaceParams {
  keywords: string;
  city?: string;
  /** 参考点：输入提示按它加权，结果附带直线距离，用于前端「离我多远」 */
  location?: LngLat;
  /** 只保留参考点该半径内的候选（米） */
  radiusMeters?: number;
  limit?: number;
}

export interface PlanRouteParams {
  origin: LngLat;
  destination: LngLat;
  mode: RouteMode;
  /** 公交规划必填：起点城市 citycode，如上海为 021 */
  city?: string;
  /** 公交规划必填：终点城市 citycode */
  cityd?: string;
  /** 公交规划时不乘地铁（用户明确想坐公交时用） */
  avoidSubway?: boolean;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

export class AmapClient {
  private readonly key: string;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly minIntervalMs: number;
  private readonly fetchImpl: typeof fetch;

  /** 请求串行执行，按相邻请求的发出时间限流。 */
  private tail: Promise<void> = Promise.resolve();
  private lastRequestStartedAt = -Infinity;
  private requestCount = 0;

  /** 已发出的请求次数，包含重试。 */
  getRequestCount(): number {
    return this.requestCount;
  }

  constructor(options: AmapClientOptions) {
    this.key = options.key;
    this.baseUrl = (options.baseUrl ?? "https://restapi.amap.com").replace(/\/+$/, "");
    this.timeoutMs = options.timeoutMs ?? 15_000;
    this.minIntervalMs = Math.ceil(1000 / Math.max(options.qps ?? 3, 1));

    const doFetch = options.fetchImpl ?? globalThis.fetch;
    this.fetchImpl = (input, init) => doFetch(input, init);
  }

  // ---------- 通用请求层 ----------

  private schedule<T>(task: () => Promise<T>): Promise<T> {
    if (!takeAmapRequest()) {
      return Promise.reject(new AmapError("本轮高德请求达到上限，请复用已有结果或在下一轮继续", "LOCAL_TURN_LIMIT"));
    }
    const result = this.tail.then(async () => {
      const wait = this.minIntervalMs - (performance.now() - this.lastRequestStartedAt);
      if (wait > 0) await sleep(Math.ceil(wait));
      this.lastRequestStartedAt = performance.now();
      this.requestCount += 1;
      return task();
    });
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private buildUrl(path: string, params: AmapQuery): URL {
    const url = new URL(path.replace(/^\/+/, ""), `${this.baseUrl}/`);
    url.searchParams.set("key", this.key);
    for (const [name, value] of Object.entries(params)) {
      if (value === undefined || value === "") continue;
      url.searchParams.set(name, String(value));
    }
    return url;
  }

  private isRetryable(error: unknown): boolean {
    if (error instanceof AmapError) return error.retryable;
    if (error instanceof TypeError) return true; // fetch 网络错误
    return error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name);
  }

  private async withRetry<T>(task: () => Promise<T>): Promise<T> {
    let lastError: unknown;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      try {
        return await task();
      } catch (error) {
        lastError = error;
        if (attempt === MAX_ATTEMPTS || !this.isRetryable(error)) break;
        await sleep(BASE_BACKOFF_MS * 2 ** (attempt - 1));
      }
    }
    throw lastError;
  }

  private async requestJson(path: string, params: AmapQuery): Promise<unknown> {
    const url = this.buildUrl(path, params);
    const response = await this.fetchImpl(url, { signal: AbortSignal.timeout(this.timeoutMs) });
    if (!response.ok) {
      throw new AmapError(`高德接口 HTTP ${response.status} ${response.statusText}`);
    }
    const text = await response.text();
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new AmapError("高德接口返回了非 JSON 内容");
    }
  }

  /**
   * 发起一次 GET 请求。
   * requireStatus 用于 v4 接口（bicycling），它们不使用 status 字段。
   */
  private async getJson(path: string, params: AmapQuery, requireStatus = true): Promise<unknown> {
    return this.withRetry(() =>
      this.schedule(async () => {
        const payload = await this.requestJson(path, params);
        if (requireStatus) {
          const record = asObject(payload);
          if (asText(record["status"]) !== "1") {
            throw new AmapError(
              asText(record["info"]) ?? "高德接口返回未知错误",
              asText(record["infocode"]),
            );
          }
        }
        return payload;
      }),
    );
  }

  // ---------- 地理编码 ----------

  async geocode(address: string, city?: string): Promise<GeocodeResult[]> {
    const payload = await this.getJson("/v3/geocode/geo", { address, city });
    return normalizeGeocodes(payload);
  }

  async regeocode(location: LngLat): Promise<AddressComponent | undefined> {
    const payload = await this.getJson("/v3/geocode/regeo", {
      location: formatLngLat(location),
      extensions: "base",
    });
    return normalizeRegeocode(payload, location);
  }

  // ---------- POI ----------

  async searchText(params: SearchTextParams): Promise<PoiSummary[]> {
    const payload = await this.getJson("/v3/place/text", {
      keywords: params.keywords,
      city: params.city,
      types: params.types,
      citylimit: params.city ? "true" : undefined,
      offset: clamp(params.limit ?? 10, 1, 25),
      page: 1,
      extensions: "all",
    });
    return normalizePois(payload);
  }

  async searchAround(params: SearchAroundParams): Promise<PoiSummary[]> {
    const payload = await this.getJson("/v3/place/around", {
      location: formatLngLat(params.location),
      keywords: params.keywords,
      types: params.types,
      radius: clamp(params.radiusMeters ?? 2000, 1, 50_000),
      offset: clamp(params.limit ?? 10, 1, 25),
      page: 1,
      extensions: "all",
    });
    return normalizePois(payload);
  }

  async poiDetail(id: string): Promise<PoiSummary | undefined> {
    const payload = await this.getJson("/v3/place/detail", { id, extensions: "all" });
    return normalizePois(payload)[0];
  }

  /**
   * 地点联想检索：输入提示优先，适合「边打字边出候选」；
   * 输入提示对生僻全名可能返回空，再用关键词搜索兜底一次。
   * 传了参考点就按直线距离排序并附 distanceMeters，坐标仍是 GCJ-02。
   */
  async searchPlace(params: SearchPlaceParams): Promise<PlaceCandidate[]> {
    const limit = clamp(params.limit ?? 8, 1, 25);
    const payload = await this.getJson("/v3/assistant/inputtips", {
      keywords: params.keywords,
      city: params.city,
      citylimit: params.city ? "true" : undefined,
      // 只要 POI：公交线路、行政区提示没有可用的坐标
      datatype: "poi",
      location: params.location ? formatLngLat(params.location) : undefined,
    });

    let places = normalizeInputTips(payload);
    if (places.length === 0) {
      const pois = await this.searchText({ keywords: params.keywords, city: params.city, limit });
      places = pois.map(poiToPlace);
    }
    return rankPlaces(places, params.location, params.radiusMeters, limit);
  }

  // ---------- 路径规划 ----------

  async planRoute(params: PlanRouteParams): Promise<RoutePlan | undefined> {
    switch (params.mode) {
      case "driving": {
        const payload = await this.getJson("/v3/direction/driving", {
          origin: formatLngLat(params.origin),
          destination: formatLngLat(params.destination),
          strategy: 0,
          extensions: "all",
        });
        return normalizePathRoute(asObject(payload)["route"], "driving");
      }
      case "walking": {
        const payload = await this.getJson("/v3/direction/walking", {
          origin: formatLngLat(params.origin),
          destination: formatLngLat(params.destination),
        });
        return normalizePathRoute(asObject(payload)["route"], "walking");
      }
      case "bicycling": {
        const payload = await this.getJson(
          "/v4/direction/bicycling",
          {
            origin: formatLngLat(params.origin),
            destination: formatLngLat(params.destination),
          },
          false,
        );
        const record = asObject(payload);
        if (asNumber(record["errcode"]) !== 0) {
          throw new AmapError(asText(record["errmsg"]) ?? "骑行路径规划失败");
        }
        return normalizePathRoute(record["data"], "bicycling");
      }
      case "transit": {
        if (!params.city) {
          throw new AmapError("公交/地铁规划需要提供起点城市的 citycode，例如上海为 021");
        }
        const payload = await this.getJson("/v3/direction/transit/integrated", {
          origin: formatLngLat(params.origin),
          destination: formatLngLat(params.destination),
          city: params.city,
          cityd: params.cityd ?? params.city,
          // 0 最快捷；5 不乘地铁
          strategy: params.avoidSubway ? 5 : 0,
          extensions: "all",
        });
        return normalizeTransit(payload);
      }
    }
  }

  // ---------- 天气 ----------

  async weather(city: string): Promise<WeatherReport | undefined> {
    const forecast = await this.getJson("/v3/weather/weatherInfo", {
      city,
      extensions: "all",
    });
    const report = normalizeWeather(forecast);
    if (report && report.days.length > 0) return report;

    const live = await this.getJson("/v3/weather/weatherInfo", { city, extensions: "base" });
    return normalizeWeather(live) ?? report;
  }

  // ---------- 静态地图 ----------

  async staticMap(options: StaticMapOptions): Promise<Buffer> {
    const width = clamp(Math.round(options.width ?? 512), 64, 1024);
    const height = clamp(Math.round(options.height ?? 512), 64, 1024);

    const params: AmapQuery = {
      size: `${width}*${height}`,
      scale: options.scale ?? 2,
    };
    if (options.center) {
      params["location"] = formatLngLat(options.center);
      params["zoom"] = clamp(Math.round(options.zoom ?? 12), 3, 18);
    } else if (options.zoom !== undefined) {
      params["zoom"] = clamp(Math.round(options.zoom), 3, 18);
    }

    const markers = options.markers ?? [];
    if (markers.length > 0) {
      params["markers"] = markers.map(formatMarker).join("|");
    }

    const path = options.path ?? [];
    if (path.length > 1) {
      params["paths"] = `5,0x2E6BE6,0.9,,:${path.map(formatLngLat).join(";")}`;
    }

    return this.withRetry(() => this.schedule(() => this.requestBinary("/v3/staticmap", params)));
  }

  /**
   * 只取底图（不带标注与路径），供上层自绘路线使用。
   * zoom 采用高德静态地图的级别定义，输出图片为 size * 2。
   */
  async staticMapBase(options: {
    center: LngLat;
    zoom: number;
    width: number;
    height: number;
  }): Promise<Buffer> {
    const params: AmapQuery = {
      location: formatLngLat(options.center),
      zoom: clamp(Math.round(options.zoom), 3, 18),
      size: `${clamp(Math.round(options.width), 64, 1024)}*${clamp(Math.round(options.height), 64, 1024)}`,
      scale: 2,
    };
    return this.withRetry(() => this.schedule(() => this.requestBinary("/v3/staticmap", params)));
  }

  private async requestBinary(path: string, params: AmapQuery): Promise<Buffer> {
    const url = this.buildUrl(path, params);
    const response = await this.fetchImpl(url, { signal: AbortSignal.timeout(this.timeoutMs) });
    if (!response.ok) {
      throw new AmapError(`高德静态地图 HTTP ${response.status} ${response.statusText}`);
    }
    const buffer = Buffer.from(await response.arrayBuffer());
    // 失败时高德会返回 JSON 而不是 PNG
    if (buffer.subarray(0, 1).toString() === "{") {
      const record = asObject(JSON.parse(buffer.toString("utf8")) as unknown);
      throw new AmapError(
        asText(record["info"]) ?? "静态地图生成失败",
        asText(record["infocode"]),
      );
    }
    return buffer;
  }
}

/** 有参考点时按直线距离排序、按半径过滤，并写回 distanceMeters */
function rankPlaces(
  places: PlaceCandidate[],
  location: LngLat | undefined,
  radiusMeters: number | undefined,
  limit: number,
): PlaceCandidate[] {
  if (!location) return places.slice(0, limit);
  return places
    .map((place) => ({
      ...place,
      distanceMeters: Math.round(distanceMeters(location, place.location)),
    }))
    .filter((place) => radiusMeters === undefined || (place.distanceMeters ?? 0) <= radiusMeters)
    .sort((a, b) => (a.distanceMeters ?? 0) - (b.distanceMeters ?? 0))
    .slice(0, limit);
}

function formatMarker(marker: StaticMapMarker, index: number): string {
  const color = (marker.color ?? "FF3B30").replace(/^0x/i, "");
  const label = marker.label ?? String(index + 1);
  // 第一个字段是高德要求的尺寸关键字（small/mid/large），不是序号；
  // 写成数字会触发 infocode 20003。
  const size = marker.size ?? "mid";
  return `${size},0x${color},${label}:${formatLngLat(marker.location)}`;
}
