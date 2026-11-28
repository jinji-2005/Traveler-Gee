import type { Express, NextFunction, Request, Response } from "express";
import { AmapError } from "../amap/client.js";
import { parseLngLat } from "../amap/normalize.js";
import type { LngLat, PlaceCandidate } from "../amap/types.js";
import { wgs84ToGcj02 } from "../utils/coord.js";
import type { SessionManager } from "./session-manager.js";

const MAX_QUERY = 50;
const MAX_CITY = 30;
const DEFAULT_LIMIT = 8;
const MAX_LIMIT = 15;
const MIN_RADIUS = 100;
const MAX_RADIUS = 50_000;

function queryText(req: Request, name: string): string | undefined {
  const value = req.query[name];
  return typeof value === "string" ? value.trim() : undefined;
}

function parseInteger(
  raw: string | undefined,
  name: string,
  min: number,
  max: number,
): number | undefined {
  if (raw === undefined || raw === "") return undefined;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} 必须是 ${min}–${max} 的整数`);
  }
  return value;
}

function parseCoordinate(raw: string | undefined, name: string, limit: number): number | undefined {
  if (raw === undefined || raw === "") return undefined;
  const value = Number(raw);
  if (!Number.isFinite(value) || Math.abs(value) > limit) {
    throw new Error(`${name} 必须是 -${limit}–${limit} 的数字`);
  }
  return value;
}

/** 只把选地点需要的字段发给浏览器，照片、评分这些明细留在后续 POI 工具里查 */
function trimPlace(place: PlaceCandidate) {
  return {
    name: place.name,
    address: place.address,
    location: place.location,
    adcode: place.adcode,
    poiId: place.poiId,
    category: place.category,
    distanceMeters: place.distanceMeters,
  };
}

function sendAmapError(error: unknown, res: Response, next: NextFunction): void {
  if (error instanceof AmapError) {
    res.status(502).json({ error: error.message, infocode: error.infocode ?? null });
    return;
  }
  next(error);
}

/**
 * 前端地点搜索与定位端点。
 * 不挂在会话下：同一份高德客户端（manager.providers）负责限流，
 * 没有 AMAP_JS_KEY 时浏览器也能靠服务端 Key 搜索和逆地理。
 */
export function registerPlaceRoutes(app: Express, manager: SessionManager): void {
  app.get("/api/places/suggest", async (req: Request, res: Response, next: NextFunction) => {
    const query = queryText(req, "q") ?? "";
    if (!query) {
      res.status(400).json({ error: "缺少搜索关键词 q" });
      return;
    }
    if (query.length > MAX_QUERY) {
      res.status(400).json({ error: `关键词最长 ${MAX_QUERY} 字` });
      return;
    }

    const city = queryText(req, "city");
    if (city && city.length > MAX_CITY) {
      res.status(400).json({ error: `城市名最长 ${MAX_CITY} 字` });
      return;
    }

    let location: LngLat | undefined;
    if (queryText(req, "location")) {
      location = parseLngLat(queryText(req, "location"));
      if (!location) {
        res.status(400).json({ error: "location 必须是「经度,纬度」" });
        return;
      }
    }

    let limit: number | undefined;
    let radiusMeters: number | undefined;
    try {
      limit = parseInteger(queryText(req, "limit"), "limit", 1, MAX_LIMIT) ?? DEFAULT_LIMIT;
      radiusMeters = parseInteger(queryText(req, "radius"), "radius", MIN_RADIUS, MAX_RADIUS);
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : "参数不合法" });
      return;
    }
    if (radiusMeters !== undefined && !location) {
      res.status(400).json({ error: "radius 需要配合 location 使用" });
      return;
    }

    try {
      const places = await manager.providers.searchPlace({
        keywords: query,
        city: city || undefined,
        location,
        radiusMeters,
        limit,
      });
      res.json({ items: places.map(trimPlace) });
    } catch (error) {
      sendAmapError(error, res, next);
    }
  });

  app.get("/api/places/current", async (req: Request, res: Response, next: NextFunction) => {
    let lng: number | undefined;
    let lat: number | undefined;
    try {
      lng = parseCoordinate(queryText(req, "lng"), "lng", 180);
      lat = parseCoordinate(queryText(req, "lat"), "lat", 90);
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : "参数不合法" });
      return;
    }
    if (lng === undefined || lat === undefined) {
      res.status(400).json({ error: "需要 lng 与 lat 两个坐标参数" });
      return;
    }

    const coord = queryText(req, "coord") ?? "gcj02";
    if (coord !== "gcj02" && coord !== "wgs84") {
      res.status(400).json({ error: "coord 只能是 gcj02 或 wgs84" });
      return;
    }
    // 浏览器定位给 WGS-84，统一在服务端转成 GCJ-02 再查高德，返回给前端的永远是 GCJ-02
    const location = coord === "wgs84" ? wgs84ToGcj02({ lng, lat }) : { lng, lat };

    try {
      const address = await manager.providers.regeocode(location);
      if (!address) {
        res.status(404).json({ error: "这个坐标附近没有可用的地址" });
        return;
      }
      res.json({ location, address });
    } catch (error) {
      sendAmapError(error, res, next);
    }
  });
}