import { mkdir, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { MapProvider } from "../providers/types.js";
import { parseLngLat } from "../amap/normalize.js";
import type { LngLat } from "../amap/types.js";
import { jsonResult } from "./result.js";

export interface StaticMapToolDeps {
  amap: MapProvider;
  dataDir: string;
  projectRoot: string;
}

export function createStaticMapTool(deps: StaticMapToolDeps) {
  return defineTool({
    name: "amap_static_map",
    label: "生成行程地图",
    description:
      "生成一张带标注和路线的静态地图 PNG 并保存到本地，返回文件路径。适合在给出方案后附一张可视化行程图。",
    parameters: Type.Object({
      center: Type.Optional(Type.String({ description: "地图中心「经度,纬度」；省略时按标注点自动取景" })),
      zoom: Type.Optional(Type.Integer({ minimum: 3, maximum: 18, default: 12 })),
      width: Type.Optional(Type.Integer({ minimum: 64, maximum: 1024, default: 512 })),
      height: Type.Optional(Type.Integer({ minimum: 64, maximum: 1024, default: 512 })),
      markers: Type.Optional(
        Type.Array(
          Type.Object({
            location: Type.String({ description: "标注点「经度,纬度」" }),
            label: Type.Optional(Type.String({ description: "标注文字，建议 1-2 个字符" })),
            color: Type.Optional(Type.String({ description: "颜色，如 FF3B30" })),
          }),
          { description: "按顺序编号的标注点，最多 10 个" },
        ),
      ),
      path: Type.Optional(
        Type.Array(Type.String(), {
          description: "按顺序连接成路线的坐标点，格式「经度,纬度」；可直接传路径规划的 polyline",
        }),
      ),
    }),
    async execute(_toolCallId, params, signal) {
      const markers = (params.markers ?? []).slice(0, 10).map((marker, index) => {
        const location = parseLngLat(marker.location);
        if (!location) {
          throw new Error(`第 ${index + 1} 个标注点坐标格式错误：${marker.location}`);
        }
        return { location, label: marker.label, color: marker.color };
      });

      const path: LngLat[] = (params.path ?? []).map((point, index) => {
        const location = parseLngLat(point);
        if (!location) {
          throw new Error(`路线第 ${index + 1} 个点坐标格式错误：${point}`);
        }
        return location;
      });

      const center = params.center ? parseLngLat(params.center) : undefined;
      if (params.center && !center) {
        throw new Error(`中心点坐标格式错误：${params.center}`);
      }
      if (!center && markers.length === 0 && path.length === 0) {
        throw new Error("至少提供 center、markers、path 之一，否则地图无法确定取景范围");
      }

      const buffer = await deps.amap.staticMap({
        center,
        zoom: params.zoom,
        width: params.width,
        height: params.height,
        scale: 2,
        markers,
        path,
      });

      await mkdir(deps.dataDir, { recursive: true });
      const absolutePath = join(deps.dataDir, `map-${Date.now()}.png`);
      signal?.throwIfAborted();
      await writeFile(absolutePath, buffer);

      return jsonResult({
        filePath: relative(deps.projectRoot, absolutePath),
        absolutePath,
        bytes: buffer.byteLength,
        markerCount: markers.length,
        pathPointCount: path.length,
        notice: "地图底图版权归高德所有，请保留水印，不要用于对外分发。",
      });
    },
  });
}