import type {
  AddressComponent,
  GeocodeResult,
  LngLat,
  PoiSummary,
  RouteMode,
  RoutePlan,
  RouteStep,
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
    const firstPhoto = asArray(record["photos"])
      .map(asObject)
      .find((photo) => asText(photo["url"]) !== undefined);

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
        photoUrl: firstPhoto ? asText(firstPhoto["url"]) : undefined,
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
  };
}

function toLegMode(lineName: string): TransitLegMode {
  if (lineName.includes("地铁")) return "subway";
  if (lineName.includes("火车") || lineName.includes("高铁") || lineName.includes("动车")) return "railway";
  return "bus";
}

/**
 * 从多个公交方案中挑最优：
 * 1) 地铁段数量多者优先；2) 同等条件下耗时短者优先。
 * 高德默认把最短步行/最少换乘等不同策略混在列表里，transits[0] 经常是公交而非地铁。
 */
export function pickBestTransit(transitsValue: unknown): unknown {
  const transits = asArray(transitsValue);
  let best: unknown = transits[0];
  let bestScore = Number.NEGATIVE_INFINITY;
  for (const item of transits) {
    const transit = asObject(item);
    const duration = asNumber(transit["duration"]) ?? Number.MAX_SAFE_INTEGER;
    let metroLegs = 0;
    for (const segment of asArray(transit["segments"])) {
      for (const line of asArray(asObject(asObject(segment)["bus"])["buslines"])) {
        const name = asText(asObject(line)["name"]) ?? "";
        if (name.includes("地铁")) metroLegs += 1;
      }
    }
    const score = metroLegs * 1_000_000 - duration;
    if (score > bestScore) {
      bestScore = score;
      best = item;
    }
  }
  return best;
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
      legs.push({
        mode: "walk",
        description: `步行 ${Math.round(walkingDistance)} 米`,
        distanceMeters: walkingDistance,
        durationSeconds: asNumber(walking["duration"]),
      });
      polylines.push(
        asText(walking["polyline"]) ??
          mergePolylines(
            asArray(walking["steps"]).map((step) => asText(asObject(step)["polyline"])),
          ),
      );
    }

    for (const rawLine of asArray(asObject(segment["bus"])["buslines"])) {
      const line = asObject(rawLine);
      const lineName = asText(line["name"]) ?? "公交线路";
      const fromStop = asText(asObject(line["departure_stop"])["name"]);
      const toStop = asText(asObject(line["arrival_stop"])["name"]);
      legs.push({
        mode: toLegMode(lineName),
        description: `${lineName}：${fromStop ?? "上车站"} → ${toStop ?? "下车站"}`,
        distanceMeters: asNumber(line["distance"]),
        durationSeconds: asNumber(line["duration"]),
        lineName,
        fromStop,
        toStop,
        stopCount: asNumber(line["via_num"]),
      });
      polylines.push(asText(line["polyline"]) ?? "");
    }

    const railway = asObject(segment["railway"]);
    const railwayName = asText(railway["name"]);
    if (railwayName) {
      const fromStop = asText(asObject(railway["departure_stop"])["name"]);
      const toStop = asText(asObject(railway["arrival_stop"])["name"]);
      legs.push({
        mode: "railway",
        description: `${railwayName}：${fromStop ?? "出发站"} → ${toStop ?? "到达站"}`,
        distanceMeters: asNumber(railway["distance"]),
        durationSeconds: asNumber(railway["time"]),
        lineName: railwayName,
        fromStop,
        toStop,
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