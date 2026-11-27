import type { LngLat } from "../amap/types.js";

/** 静态地图每块瓦片的像素边长 */
const TILE_SIZE = 256;
/**
 * 高德静态地图的 zoom 比标准 Web Mercator 大 2 级（scale=2 时实测吻合，
 * 已用真实地图标定；参见 docs/architecture.md 的「地图投影」一节）。
 */
const AMAP_ZOOM_OFFSET = 2;

export interface Viewport {
  center: LngLat;
  zoom: number;
  /** 传给高德 size 参数（未乘 scale）的逻辑尺寸 */
  width: number;
  height: number;
  /** 固定为 2，输出图片像素为 width*scale × height*scale */
  scale: 2;
}

export interface PixelPoint {
  x: number;
  y: number;
}

/** 经纬度 → 归一化墨卡托坐标（0..1） */
function toMercator(point: LngLat): { x: number; y: number } {
  const x = (point.lng + 180) / 360;
  const sinLat = Math.sin((point.lat * Math.PI) / 180);
  const y = 0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI);
  return { x, y };
}

function fromMercator(x: number, y: number): LngLat {
  const lng = x * 360 - 180;
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI;
  return { lng, lat };
}

/** 输出图片的像素尺寸 */
export function outputSize(viewport: Viewport): { width: number; height: number } {
  return { width: viewport.width * viewport.scale, height: viewport.height * viewport.scale };
}

/** 经纬度 → 输出图片上的像素坐标 */
export function project(viewports: Viewport, point: LngLat): PixelPoint {
  const world = TILE_SIZE * 2 ** (viewports.zoom + AMAP_ZOOM_OFFSET);
  const center = toMercator(viewports.center);
  const target = toMercator(point);
  const size = outputSize(viewports);
  return {
    x: (target.x - center.x) * world + size.width / 2,
    y: (target.y - center.y) * world + size.height / 2,
  };
}

/**
 * 根据所有点自动选择能完整容纳的缩放级别。
 * area 为**输出图片**的像素尺寸；paddingRatio 表示四周留白占比。
 */
export function fitViewport(
  points: LngLat[],
  area: { width: number; height: number },
  paddingRatio = 0.18,
): Viewport {
  if (points.length === 0) {
    throw new Error("fitViewport 需要至少一个坐标点");
  }
  const xs = points.map((p) => toMercator(p).x);
  const ys = points.map((p) => toMercator(p).y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);

  const usableW = area.width * (1 - paddingRatio * 2);
  const usableH = area.height * (1 - paddingRatio * 2);
  const spanX = Math.max(maxX - minX, 1e-9);
  const spanY = Math.max(maxY - minY, 1e-9);

  let zoom = 10;
  for (let candidate = 17; candidate >= 10; candidate -= 1) {
    const world = TILE_SIZE * 2 ** (candidate + AMAP_ZOOM_OFFSET);
    if (spanX * world <= usableW && spanY * world <= usableH) {
      zoom = candidate;
      break;
    }
  }

  const center = fromMercator((minX + maxX) / 2, (minY + maxY) / 2);
  return {
    center,
    zoom,
    width: Math.round(area.width / 2),
    height: Math.round(area.height / 2),
    scale: 2,
  };
}