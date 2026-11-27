import type { LngLat } from "../amap/types.js";
import { parseLngLat } from "../amap/normalize.js";

const EARTH_RADIUS_METERS = 6_371_000;

function toRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

/** 两点球面距离（米） */
export function distanceMeters(a: LngLat, b: LngLat): number {
  const dLat = toRadians(b.lat - a.lat);
  const dLng = toRadians(b.lng - a.lng);
  const lat1 = toRadians(a.lat);
  const lat2 = toRadians(b.lat);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.sqrt(h));
}

/** 把高德的 "lng,lat;lng,lat" 折线解析成坐标数组 */
export function parsePolyline(polyline: string | undefined): LngLat[] {
  if (!polyline) return [];
  const points: LngLat[] = [];
  for (const chunk of polyline.split(";")) {
    const point = parseLngLat(chunk);
    if (point) points.push(point);
  }
  return points;
}

/**
 * 按累计距离取折线上比例位置的点，用于放置路段标签。
 * ratio=0.5 表示折线中点（按长度而非点数）。
 */
export function pointAlongPolyline(points: LngLat[], ratio: number): LngLat | undefined {
  if (points.length === 0) return undefined;
  if (points.length === 1) return points[0];
  const segments = points.slice(1).map((point, index) => distanceMeters(points[index] as LngLat, point));
  const total = segments.reduce((sum, value) => sum + value, 0);
  if (total === 0) return points[0];
  let remaining = total * Math.min(Math.max(ratio, 0), 1);
  for (let index = 0; index < segments.length; index += 1) {
    const length = segments[index] ?? 0;
    if (remaining <= length) {
      const from = points[index] as LngLat;
      const to = points[index + 1] as LngLat;
      const t = length === 0 ? 0 : remaining / length;
      return { lng: from.lng + (to.lng - from.lng) * t, lat: from.lat + (to.lat - from.lat) * t };
    }
    remaining -= length;
  }
  return points[points.length - 1];
}