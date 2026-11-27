import sharp from "sharp";
import type { LngLat } from "../amap/types.js";
import { pointAlongPolyline } from "../utils/geo.js";
import { outputSize, project, type PixelPoint, type Viewport } from "./projection.js";

export interface MapStop {
  name: string;
  time?: string;
  location: LngLat;
}

export interface MapLeg {
  /** 起点在 stops 中的下标 */
  from: number;
  /** 终点在 stops 中的下标 */
  to: number;
  mode: "walk" | "transit" | "driving" | "bicycling";
  distanceMeters: number;
  durationSeconds: number;
  /** 主段折线：公共交通为轨道段，步行为全程 */
  polyline: LngLat[];
  /** 公共交通两端的接驳步行（虚线绘制） */
  accessPolyline?: LngLat[];
  egressPolyline?: LngLat[];
  /** 如「地铁 10 号线」 */
  line?: string;
  boardStation?: string;
  alightStation?: string;
  boardExit?: string;
  alightExit?: string;
  fareYuan?: number;
}

export interface RouteMapOptions {
  title?: string;
  subtitle?: string;
  /** 是否绘制路段标签，默认 true */
  showLegLabels?: boolean;
}

const C = {
  ink: "#111827",
  muted: "#6B7280",
  walk: "#4B5563",
  transit: "#1E3A5F",
  drive: "#1D4ED8",
  stop: "#E8453C",
  paper: "#FFFFFF",
  border: "#E5E7EB",
};

const FONT = "Hiragino Sans GB, PingFang SC, Noto Sans CJK SC, sans-serif";

function esc(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** 粗略估算文本宽度：中文按 1em，ASCII 按 0.56em */
function textWidth(text: string, fontSize: number): number {
  let width = 0;
  for (const char of text) {
    if (/[　-鿿＀-￯]/.test(char)) width += fontSize;
    else if (char === " ") width += fontSize * 0.32;
    else width += fontSize * 0.56;
  }
  return width;
}

function polylinePath(points: PixelPoint[]): string {
  if (points.length === 0) return "";
  const [first, ...rest] = points;
  if (!first) return "";
  return `M ${first.x.toFixed(1)} ${first.y.toFixed(1)} ${rest
    .map((point) => `L ${point.x.toFixed(1)} ${point.y.toFixed(1)}`)
    .join(" ")}`;
}

function durationText(seconds: number): string {
  const minutes = Math.max(Math.round(seconds / 60), 1);
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours} 小时` : `${hours} 小时 ${rest} 分`;
}

function distanceText(meters: number): string {
  return meters >= 1000 ? `${(meters / 1000).toFixed(1)} 公里` : `${Math.round(meters)} 米`;
}

function transitLabel(leg: MapLeg): { line: string; detail: string } {
  const line = leg.line ? leg.line.replace(/\s+/g, " ") : "公共交通";
  const from = leg.boardStation ?? "起点站";
  const to = leg.alightStation ?? "终点站";
  const fromExit = leg.boardExit ? ` ${leg.boardExit}` : "";
  const toExit = leg.alightExit ? ` ${leg.alightExit}` : "";
  return { line, detail: `${from}${fromExit} → ${to}${toExit}` };
}

interface LabelBlock {
  x: number;
  y: number;
  width: number;
  height: number;
  svg: string;
}

function pillLabel(
  anchor: PixelPoint,
  lines: Array<{ text: string; size: number; weight?: number; color: string }>,
  fill: string,
  stroke: string,
  offsetY: number,
): LabelBlock {
  const paddingX = 10;
  const paddingY = 7;
  const lineGap = 4;
  const contentWidth = Math.max(...lines.map((line) => textWidth(line.text, line.size)));
  const width = contentWidth + paddingX * 2;
  const height = lines.reduce((sum, line) => sum + line.size + lineGap, 0) - lineGap + paddingY * 2;
  const x = anchor.x - width / 2;
  const y = anchor.y + offsetY - height / 2;

  const texts: string[] = [];
  let cursorY = y + paddingY;
  for (const line of lines) {
    cursorY += line.size;
    texts.push(
      `<text x="${(x + paddingX).toFixed(1)}" y="${cursorY.toFixed(1)}" font-size="${line.size}" font-weight="${line.weight ?? 400}" fill="${line.color}">${esc(line.text)}</text>`,
    );
    cursorY += lineGap;
  }

  const svg = `<g><rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${width.toFixed(1)}" height="${height.toFixed(1)}" rx="9" fill="${fill}" stroke="${stroke}" stroke-width="1"/>${texts.join("")}</g>`;
  return { x, y, width, height, svg };
}

/** 简单避让：与已放置标签重叠时向下移动 */
function avoidOverlap(block: LabelBlock, placed: LabelBlock[]): LabelBlock {
  let candidate = block;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const hit = placed.find(
      (other) =>
        candidate.x < other.x + other.width &&
        candidate.x + candidate.width > other.x &&
        candidate.y < other.y + other.height &&
        candidate.y + candidate.height > other.y,
    );
    if (!hit) return candidate;
    const shift = hit.y + hit.height - candidate.y + 6;
    candidate = { ...candidate, y: candidate.y + shift, svg: candidate.svg.replace(/^<g>/, `<g transform="translate(0,${shift.toFixed(1)})">`) };
  }
  return candidate;
}

export function buildRouteOverlay(
  stops: MapStop[],
  legs: MapLeg[],
  viewport: Viewport,
  options: RouteMapOptions = {},
): string {
  const size = outputSize(viewport);
  const showLabels = options.showLegLabels ?? true;
  const parts: string[] = [];

  // 1. 路线：先画白色描边，再画主色；接驳步行用虚线，轨道段用实线
  const drawPath = (points: PixelPoint[], kind: "walk" | "transit" | "drive"): void => {
    if (points.length < 2) return;
    const path = polylinePath(points);
    parts.push(
      `<path d="${path}" fill="none" stroke="${C.paper}" stroke-width="13" stroke-opacity="0.9" stroke-linecap="round" stroke-linejoin="round"/>`,
    );
    if (kind === "walk") {
      parts.push(
        `<path d="${path}" fill="none" stroke="${C.walk}" stroke-width="5" stroke-dasharray="12 9" stroke-linecap="round" stroke-linejoin="round"/>`,
      );
      return;
    }
    const color = kind === "drive" ? C.drive : C.transit;
    const width = kind === "drive" ? 7 : 8;
    parts.push(
      `<path d="${path}" fill="none" stroke="${color}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"/>`,
    );
  };

  const projectedLegs = legs.map((leg) => ({
    leg,
    points: leg.polyline.map((point) => project(viewport, point)),
    access: (leg.accessPolyline ?? []).map((point) => project(viewport, point)),
    egress: (leg.egressPolyline ?? []).map((point) => project(viewport, point)),
  }));

  for (const item of projectedLegs) {
    drawPath(item.access, "walk");
    drawPath(item.egress, "walk");
  }
  for (const item of projectedLegs) {
    const kind =
      item.leg.mode === "walk"
        ? "walk"
        : item.leg.mode === "driving"
          ? "drive"
          : "transit";
    drawPath(item.points, kind);
  }

  // 2. 路段标签
  const placed: LabelBlock[] = [];
  if (showLabels) {
    projectedLegs.forEach(({ leg, points }, index) => {
      if (points.length < 2 || !leg.polyline.length) return;
      const mid = pointAlongPolyline(leg.polyline, 0.5);
      if (!mid) return;
      const anchor = project(viewport, mid);
      const direction = index % 2 === 0 ? -1 : 1;
      const offsetY = direction * (34 + Math.floor(index / 2) * 18);

      const block = (() => {
        if (leg.mode === "walk") {
          return pillLabel(
            anchor,
            [
              {
                text: `步行 ${distanceText(leg.distanceMeters)} · ${durationText(leg.durationSeconds)}`,
                size: 13,
                color: C.ink,
              },
            ],
            "#FFFFFFF2",
            C.border,
            offsetY,
          );
        }
        if (leg.mode === "driving") {
          return pillLabel(
            anchor,
            [
              { text: "驾车", size: 14, weight: 700, color: "#FFFFFF" },
              {
                text: `${distanceText(leg.distanceMeters)} · ${durationText(leg.durationSeconds)}`,
                size: 12,
                color: "#DBEAFE",
              },
            ],
            C.drive,
            C.drive,
            offsetY,
          );
        }
        const label = transitLabel(leg);
        return pillLabel(
          anchor,
          [
            { text: label.line, size: 15, weight: 700, color: "#FFFFFF" },
            { text: label.detail, size: 12, color: "#DCE7F5" },
          ],
          C.transit,
          C.transit,
          offsetY,
        );
      })();

      const safe = avoidOverlap(block, placed);
      placed.push(safe);
      parts.push(safe.svg);
    });
  }

  // 3. 编号站点
  stops.forEach((stop, index) => {
    const point = project(viewport, stop.location);
    parts.push(
      `<circle cx="${point.x.toFixed(1)}" cy="${point.y.toFixed(1)}" r="21" fill="${C.paper}"/>`,
      `<circle cx="${point.x.toFixed(1)}" cy="${point.y.toFixed(1)}" r="17" fill="${C.stop}"/>`,
      `<text x="${point.x.toFixed(1)}" y="${(point.y + 6).toFixed(1)}" text-anchor="middle" font-size="16" font-weight="700" fill="#FFFFFF">${index + 1}</text>`,
    );
    const labelX = point.x + 26;
    const flip = labelX + textWidth(stop.name, 15) > size.width - 12;
    parts.push(
      `<text x="${(flip ? point.x - 26 : labelX).toFixed(1)}" y="${(point.y + 5).toFixed(1)}" ${flip ? 'text-anchor="end"' : ""} font-size="15" font-weight="600" fill="${C.ink}" stroke="#FFFFFF" stroke-width="4" paint-order="stroke">${esc(stop.name)}</text>`,
    );
  });

  // 4. 标题（左上角，左对齐，避免被裁切）
  if (options.title) {
    const paddingX = 14;
    const paddingY = 10;
    const lines = [
      { text: options.title, size: 17, weight: 700, color: C.ink },
      ...(options.subtitle ? [{ text: options.subtitle, size: 12, weight: 400, color: C.muted }] : []),
    ];
    const width = Math.max(...lines.map((line) => textWidth(line.text, line.size))) + paddingX * 2;
    const height =
      lines.reduce((sum, line) => sum + line.size + 4, 0) - 4 + paddingY * 2;
    const x = 20;
    const y = 16;

    const texts: string[] = [];
    let cursorY = y + paddingY;
    for (const line of lines) {
      cursorY += line.size;
      texts.push(
        `<text x="${x + paddingX}" y="${cursorY}" font-size="${line.size}" font-weight="${line.weight}" fill="${line.color}">${esc(line.text)}</text>`,
      );
      cursorY += 4;
    }
    parts.push(
      `<g><rect x="${x}" y="${y}" width="${width.toFixed(1)}" height="${height.toFixed(1)}" rx="10" fill="#FFFFFFF2" stroke="${C.border}"/>${texts.join("")}</g>`,
    );
  }

  // 5. 图例（至少两种出行方式时才绘制）
  const legendItems: Array<{ label: string; color: string; dash?: boolean }> = [];
  if (legs.some((leg) => leg.mode === "walk" || (leg.accessPolyline?.length ?? 0) > 0)) {
    legendItems.push({ label: "步行", color: C.walk, dash: true });
  }
  if (legs.some((leg) => leg.mode === "driving")) {
    legendItems.push({ label: "驾车", color: C.drive });
  }
  if (legs.some((leg) => leg.mode === "transit" || leg.mode === "bicycling")) {
    legendItems.push({ label: "公共交通", color: C.transit });
  }

  if (legendItems.length >= 2) {
    const widths = legendItems.map((item) => 54 + textWidth(item.label, 12) + 16);
    const total = widths.reduce((sum, value) => sum + value, 0) + 12;
    const legendY = size.height - 78;
    parts.push(
      `<rect x="20" y="${legendY}" width="${total.toFixed(1)}" height="30" rx="8" fill="#FFFFFFF2" stroke="${C.border}"/>`,
    );
    let cursorX = 34;
    legendItems.forEach((item, index) => {
      parts.push(
        `<line x1="${cursorX}" y1="${legendY + 15}" x2="${cursorX + 36}" y2="${legendY + 15}" stroke="${item.color}" stroke-width="${item.dash ? 5 : 7}" ${
          item.dash ? 'stroke-dasharray="9 6"' : ""
        } stroke-linecap="round"/>`,
        `<text x="${cursorX + 44}" y="${legendY + 20}" font-size="12" fill="${C.ink}">${item.label}</text>`,
      );
      cursorX += widths[index] ?? 0;
    });
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size.width}" height="${size.height}" viewBox="0 0 ${size.width} ${size.height}" font-family="${FONT}">${parts.join("")}</svg>`;
}

/** 把底图与叠加层合成为最终 PNG */
export async function renderRouteMap(input: {
  base: Buffer;
  stops: MapStop[];
  legs: MapLeg[];
  viewport: Viewport;
  options?: RouteMapOptions;
}): Promise<Buffer> {
  const overlay = buildRouteOverlay(input.stops, input.legs, input.viewport, input.options);
  return sharp(input.base)
    .composite([{ input: Buffer.from(overlay, "utf8") }])
    .png()
    .toBuffer();
}