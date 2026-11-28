import type {
  AddressComponent,
  GeocodeResult,
  LngLat,
  PlaceCandidate,
  PoiSummary,
  RouteMode,
  RoutePlan,
  RouteStep,
  StationGate,
  TransitLeg,
  TransitLegMode,
  WeatherDay,
  WeatherReport,
} from "./types.js";

/**
 * 高德接口对「空字段」的表示并不统一：可能是 ""、[]、null 或缺失。
 * 所有外部响应都先经过这里的取值函数，再进入业务层。
 */
export type JsonObject = Record<string, unknown>;

export function asObject(value: unknown): JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as JsonObject)
    : {};
}

export function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function asText(value: unknown): string | undefined {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed === "" ? undefined : trimmed;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  return undefined;
}

export function asNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

/** 解析 "经度,纬度" 字符串 */
export function parseLngLat(value: unknown): LngLat | undefined {
  const text = asText(value);
  if (!text) return undefined;
  const [rawLng, rawLat] = text.split(",");
  const lng = asNumber(rawLng);
  const lat = asNumber(rawLat);
  if (lng === undefined || lat === undefined) return undefined;
  return { lng, lat };
}

/** 拼接多段 polyline，去掉相邻重复点 */
export function mergePolylines(parts: Array<string | undefined>): string {
  const points: string[] = [];
  for (const part of parts) {
    if (!part) continue;
    for (const segment of part.split(";")) {
      const point = segment.trim();
      if (!point) continue;
      if (points[points.length - 1] !== point) points.push(point);
    }
  }
  return points.join(";");
}

export function normalizeGeocodes(raw: unknown): GeocodeResult[] {
  return asArray(asObject(raw)["geocodes"]).flatMap((item): GeocodeResult[] => {
    const record = asObject(item);
    const location = parseLngLat(record["location"]);
    const formattedAddress = asText(record["formatted_address"]);
    if (!location || !formattedAddress) return [];
    return [
      {
        formattedAddress,
        location,
        province: asText(record["province"]),
        city: asText(record["city"]),
        district: asText(record["district"]),
        adcode: asText(record["adcode"]),
        citycode: asText(record["citycode"]),
        level: asText(record["level"]),
      },
    ];
  });
}

export function normalizeRegeocode(raw: unknown, fallback: LngLat): AddressComponent | undefined {
  const regeocode = asObject(asObject(raw)["regeocode"]);
  const formattedAddress = asText(regeocode["formatted_address"]);
  if (!formattedAddress) return undefined;
  const component = asObject(regeocode["addressComponent"]);
  return {
    formattedAddress,
    location: parseLngLat(component["location"]) ?? fallback,
    province: asText(component["province"]),
    city: asText(component["city"]),
    district: asText(component["district"]),
    township: asText(component["township"]),
    street: asText(component["street"]),
    adcode: asText(component["adcode"]),
    citycode: asText(component["citycode"]),
  };
}

/**
 * 输入提示（/v3/assistant/inputtips）的 tips。
 * 公交线路、行政区这类没有坐标的提示对地点选择没有用，直接丢掉。
 */
export function normalizeInputTips(raw: unknown): PlaceCandidate[] {
  return asArray(asObject(raw)["tips"]).flatMap((item): PlaceCandidate[] => {
    const record = asObject(item);
    const name = asText(record["name"]);
    const location = parseLngLat(record["location"]);
    if (!name || !location) return [];

    return [
      {
        name,
        address: asText(record["address"]) ?? asText(record["district"]) ?? "",
        location,
        adcode: asText(record["adcode"]),
        poiId: asText(record["id"]),
        category: asText(record["type"]) ?? asText(record["typecode"]),
        city: asText(record["cityname"]) ?? asText(record["district"]),
        citycode: asText(record["citycode"]),
      },
    ];
  });
}

/** 把关键词搜索的 POI 明细裁剪成地点候选，供输入提示无结果时兜底 */
export function poiToPlace(poi: PoiSummary): PlaceCandidate {
  return {
    name: poi.name,
    address: poi.address ?? poi.district ?? "",
    location: poi.location,
    adcode: undefined,
    poiId: poi.id,
    category: poi.type ?? poi.typecode,
    city: poi.city,
    citycode: undefined,
    distanceMeters: poi.distanceMeters,
  };
}

export function normalizePois(raw: unknown): PoiSummary[] {
  return asArray(asObject(raw)["pois"]).flatMap((item): PoiSummary[] => {
    const record = asObject(item);
    const location = parseLngLat(record["location"]);
    const id = asText(record["id"]);
    const name = asText(record["name"]);
    if (!location || !id || !name) return [];

    const bizExt = asObject(record["biz_ext"]);
    const photoUrls = [
      ...new Set(
        asArray(record["photos"]).flatMap((photo) => {
          const url = asText(asObject(photo)["url"]);
          return url ? [url] : [];
        }),
      ),
    ];

    return [
      {
        id,
        name,
        location,
        type: asText(record["type"]),
        typecode: asText(record["typecode"]),
        address: asText(record["address"]),
        tel: asText(record["tel"]),
        city: asText(record["cityname"]) ?? asText(record["pname"]),
        district: asText(record["adname"]),
        distanceMeters: asNumber(record["distance"]),
        rating: asNumber(bizExt["rating"]),
        costYuan: asNumber(bizExt["cost"]),
        openTime: asText(bizExt["open_time"]) ?? asText(record["open_time"]),
        photoUrl: photoUrls[0],
        photoUrls: photoUrls.length > 0 ? photoUrls : undefined,
        tag: asText(record["tag"]) ?? asText(record["keytag"]),
      },
    ];
  });
}

type PathMode = Exclude<RouteMode, "transit">;

/** driving / walking 的 route.paths[0]，bicycling v4 的 data.paths[0] */
export function normalizePathRoute(container: unknown, mode: PathMode): RoutePlan | undefined {
  const path = asObject(asArray(asObject(container)["paths"])[0]);
  const distanceMeters = asNumber(path["distance"]);
  const durationSeconds = asNumber(path["duration"]);
  if (distanceMeters === undefined || durationSeconds === undefined) return undefined;

  const steps = asArray(path["steps"]).flatMap((item): RouteStep[] => {
    const step = asObject(item);
    const instruction =
      asText(step["instruction"]) ?? asText(step["assistant_action"]) ?? asText(step["action"]);
    if (!instruction) return [];
    return [
      {
        instruction,
        distanceMeters: asNumber(step["distance"]) ?? 0,
        durationSeconds: asNumber(step["duration"]),
        polyline: asText(step["polyline"]),
      },
    ];
  });

  return {
    mode,
    distanceMeters,
    durationSeconds,
    polyline: mergePolylines(steps.map((step) => step.polyline)) || (asText(path["polyline"]) ?? ""),
    steps: steps.length > 0 ? steps : undefined,
    // 驾车接口顺带给出打车预估费用，前端「打车」标签直接用
    costYuan: asNumber(asObject(container)["taxi_cost"]),
  };
}

/**
 * 判断一条 busline 是地铁还是公交。优先看高德的 type（「地铁线路」/「普通公交线路」）；
 * 只看名称会把「85路(…--陆家嘴地铁站)」这种终点是地铁站的公交误判成地铁。
 */
function toLegMode(rawLine: unknown): TransitLegMode {
  const line = asObject(rawLine);
  const type = asText(line["type"]) ?? "";
  const name = asText(line["name"]) ?? "";
  if (type.includes("地铁") || type.includes("轨道")) return "subway";
  if (type) return "bus";
  if (/^(地铁|轨道交通)/.test(name)) return "subway";
  return "bus";
}

/**
 * 从多个公交方案中挑最优：
 * 1) 含地铁段的方案优先；2) 同等条件下耗时短者优先。
 * 高德默认把最短步行/最少换乘等不同策略混在列表里，transits[0] 经常是公交而非地铁。
 * 不按地铁段「数量」打分——那会偏向换乘更多的方案。
 */
export function pickBestTransit(transitsValue: unknown): unknown {
  const transits = asArray(transitsValue);
  let best: unknown = transits[0];
  let bestScore = Number.NEGATIVE_INFINITY;
  for (const item of transits) {
    const transit = asObject(item);
    const duration = asNumber(transit["duration"]) ?? Number.MAX_SAFE_INTEGER;
    const hasMetro = asArray(transit["segments"]).some((segment) => {
      const line = asArray(asObject(asObject(segment)["bus"])["buslines"])[0];
      return line !== undefined && toLegMode(line) === "subway";
    });
    const score = (hasMetro ? 1_000_000 : 0) - duration;
    if (score > bestScore) {
      bestScore = score;
      best = item;
    }
  }
  return best;
}

/** 地铁出入口：高德给的是 { name: "3号口", location }，缺名称时视为没有 */
function normalizeGate(raw: unknown): StationGate | undefined {
  const gate = asObject(raw);
  const name = asText(gate["name"]);
  // 高德有时只给「出入口」而没有编号，这种标在图上没有信息量
  if (!name || !/[0-9A-Za-z]/.test(name)) return undefined;
  return { name, location: parseLngLat(gate["location"]) };
}

export function normalizeTransit(raw: unknown): RoutePlan | undefined {
  const route = asObject(asObject(raw)["route"]);
  const transit = asObject(pickBestTransit(route["transits"]));
  const durationSeconds = asNumber(transit["duration"]);
  if (durationSeconds === undefined) return undefined;

  const legs: TransitLeg[] = [];
  const polylines: string[] = [];

  for (const rawSegment of asArray(transit["segments"])) {
    const segment = asObject(rawSegment);

    const walking = asObject(segment["walking"]);
    const walkingDistance = asNumber(walking["distance"]);
    if (walkingDistance !== undefined && walkingDistance > 0) {
      const walkPolyline =
        asText(walking["polyline"]) ??
        mergePolylines(asArray(walking["steps"]).map((step) => asText(asObject(step)["polyline"])));
      legs.push({
        mode: "walk",
        description: `步行 ${Math.round(walkingDistance)} 米`,
        distanceMeters: walkingDistance,
        durationSeconds: asNumber(walking["duration"]),
        polyline: walkPolyline || undefined,
      });
      polylines.push(walkPolyline);
    }

    // 高德一个 segment 里可能给出多条可替代的 busline，只取第一条，否则会画出平行的重复线路
    const rawLine = asArray(asObject(segment["bus"])["buslines"])[0];
    if (rawLine !== undefined) {
      const line = asObject(rawLine);
      const lineName = asText(line["name"]) ?? "公交线路";
      const departure = asObject(line["departure_stop"]);
      const arrival = asObject(line["arrival_stop"]);
      const fromStop = asText(departure["name"]);
      const toStop = asText(arrival["name"]);
      const mode = toLegMode(line);
      const polyline = asText(line["polyline"]) ?? "";
      legs.push({
        mode,
        description: `${lineName}：${fromStop ?? "上车站"} → ${toStop ?? "下车站"}`,
        distanceMeters: asNumber(line["distance"]),
        durationSeconds: asNumber(line["duration"]),
        lineName,
        fromStop,
        toStop,
        stopCount: asNumber(line["via_num"]),
        polyline: polyline || undefined,
        fromLocation: parseLngLat(departure["location"]),
        toLocation: parseLngLat(arrival["location"]),
        entrance: mode === "subway" ? normalizeGate(segment["entrance"]) : undefined,
        exit: mode === "subway" ? normalizeGate(segment["exit"]) : undefined,
      });
      polylines.push(polyline);
    }

    const railway = asObject(segment["railway"]);
    const railwayName = asText(railway["name"]);
    if (railwayName) {
      const departure = asObject(railway["departure_stop"]);
      const arrival = asObject(railway["arrival_stop"]);
      const fromStop = asText(departure["name"]);
      const toStop = asText(arrival["name"]);
      legs.push({
        mode: "railway",
        description: `${railwayName}：${fromStop ?? "出发站"} → ${toStop ?? "到达站"}`,
        distanceMeters: asNumber(railway["distance"]),
        durationSeconds: asNumber(railway["time"]),
        lineName: railwayName,
        fromStop,
        toStop,
        polyline: asText(railway["polyline"]),
        fromLocation: parseLngLat(departure["location"]),
        toLocation: parseLngLat(arrival["location"]),
        trip: asText(railway["trip"]),
      });
      polylines.push(asText(railway["polyline"]) ?? "");
    }
  }

  const taxi = asObject(transit["taxi"]);
  const taxiDistance = asNumber(taxi["distance"]);
  const transfers = Math.max(legs.filter((leg) => leg.mode !== "walk").length - 1, 0);

  return {
    mode: "transit",
    distanceMeters: asNumber(route["distance"]) ?? asNumber(transit["distance"]) ?? 0,
    durationSeconds,
    polyline: mergePolylines(polylines),
    legs,
    transfers,
    costYuan: asNumber(transit["cost"]),
    walkingDistanceMeters: asNumber(transit["walking_distance"]),
    taxi: taxiDistance !== undefined
      ? { costYuan: asNumber(taxi["cost"]), durationSeconds: asNumber(taxi["duration"]) }
      : undefined,
  };
}

export function normalizeWeather(raw: unknown): WeatherReport | undefined {
  const forecast = asObject(asArray(asObject(raw)["forecasts"])[0]);
  const days = asArray(forecast["casts"]).flatMap((item): WeatherDay[] => {
    const day = asObject(item);
    const date = asText(day["date"]);
    if (!date) return [];
    return [
      {
        date,
        week: asText(day["week"]),
        dayWeather: asText(day["dayweather"]),
        nightWeather: asText(day["nightweather"]),
        dayTempC: asNumber(day["daytemp"]),
        nightTempC: asNumber(day["nighttemp"]),
        dayWind: asText(day["daywind"]),
        nightWind: asText(day["nightwind"]),
        dayPower: asText(day["daypower"]),
        nightPower: asText(day["nightpower"]),
      },
    ];
  });

  const liveRaw = asObject(asArray(asObject(raw)["lives"])[0]);
  const liveWeather = asText(liveRaw["weather"]);
  const live = liveWeather
    ? {
        weather: liveWeather,
        temperatureC: asNumber(liveRaw["temperature"]),
        windDirection: asText(liveRaw["winddirection"]),
        windPower: asText(liveRaw["windpower"]),
        humidity: asNumber(liveRaw["humidity"]),
        reportTime: asText(liveRaw["reporttime"]),
      }
    : undefined;

  if (days.length === 0 && !live) return undefined;

  return {
    city: asText(forecast["city"]) ?? asText(liveRaw["city"]),
    province: asText(forecast["province"]) ?? asText(liveRaw["province"]),
    reportTime: asText(forecast["reporttime"]) ?? asText(liveRaw["reporttime"]),
    days,
    live,
  };
}