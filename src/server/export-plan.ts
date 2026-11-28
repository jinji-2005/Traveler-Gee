import sharp from "sharp";
import type { MapProvider, PlaceProvider } from "../providers/types.js";
import { fitViewport, outputSize, project } from "../render/projection.js";
import { toMapLegs } from "../render/plan-legs.js";
import { buildRouteOverlay, type MapLeg, type MapStop } from "../render/route-map.js";
import type { LegSegment, PlanLeg, PlanLegsResponse } from "../trip/routes.js";
import type { TripDay, TripPlan, TripStopKind, TripTransportMode } from "../trip/types.js";
import { formatDistance, formatDuration } from "../utils/format.js";
import { pickPlacePhotos } from "./place-photo.js";

const MAP_WIDTH = 1400;
const MAP_HEIGHT = 1000;
const MAX_PHOTOS_PER_STOP = 2;
const PHOTO_WIDTH = 960;
const PHOTO_QUALITY = 78;
const PHOTO_TIMEOUT_MS = 8_000;

export interface PlanArchive {
  buffer: Buffer;
  filename: string;
  warnings: string[];
}

/** 内嵌在导出页里的地点实景图（data URI） */
export interface StopPhoto {
  src: string;
  alt?: string;
}

export type PlanPhotos = Map<string, StopPhoto[]>;

interface DayMap {
  baseDataUri: string;
  overlaySvg: string;
  width: number;
  height: number;
  hotspots: Array<{ xPct: number; yPct: number }>;
}

interface DayView {
  index: number;
  day: TripDay;
  legs: PlanLeg[];
  map: DayMap | null;
}

const MODE_LABELS: Record<TripTransportMode, string> = {
  walking: "步行",
  bicycling: "骑行",
  subway: "地铁",
  bus: "公交",
  taxi: "打车",
  driving: "自驾",
  railway: "高铁/火车",
};

const MODE_ICONS: Record<TripTransportMode, string> = {
  walking: "🚶",
  bicycling: "🚲",
  subway: "🚇",
  bus: "🚌",
  taxi: "🚕",
  driving: "🚗",
  railway: "🚄",
};

const KIND_LABELS: Record<TripStopKind, string> = {
  start: "出发",
  sight: "景点",
  food: "吃饭",
  hotel: "住宿",
  transport: "交通",
  other: "其他",
};

/**
 * 把一个方案打包成单文件、可离线打开的交互式 HTML：
 * 每天一张底图 + 内嵌 SVG 路线；时间轴与地图联动，支持切天、点地点、拖拽缩放。
 * 某天底图生成失败时只降级那一天，不阻断整页导出。
 */
export async function buildPlanArchive(input: {
  plan: TripPlan;
  legs: PlanLegsResponse;
  amap: MapProvider;
  photos?: PlanPhotos;
}): Promise<PlanArchive> {
  const { plan, legs, amap, photos = new Map() } = input;
  const warnings: string[] = [];
  const days: DayView[] = [];

  for (const [index, day] of plan.days.entries()) {
    const dayLegs = legs.days[index]?.legs ?? [];
    let map: DayMap | null = null;
    if (day.stops.length >= 2) {
      try {
        map = await buildDayMap(amap, plan, day, dayLegs);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        warnings.push(`第 ${index + 1} 天路线图生成失败：${message}`);
      }
    }
    days.push({ index, day, legs: dayLegs, map });
  }

  const html = renderHtmlPage(plan, days, warnings, photos);
  return {
    buffer: Buffer.from(html, "utf8"),
    filename: `奇迹行者-${safeName(plan.title)}-v${plan.revision}.html`,
    warnings,
  };
}

/**
 * 导出前收集每个停靠点的实景图：按地点名查高德 POI，挑出最匹配的图，
 * 压缩成 JPEG data URI 后随 HTML 一起离线保存。单个地点失败不影响整页导出。
 */
export async function collectPlanPhotos(places: PlaceProvider, plan: TripPlan): Promise<PlanPhotos> {
  const entries = await Promise.all(
    plan.days.flatMap((day) =>
      day.stops.map(async (stop) => {
        const photos = await lookupStopPhotos(places, plan, stop);
        return [stop.id, photos] as const;
      }),
    ),
  );
  return new Map(entries);
}

async function lookupStopPhotos(
  places: PlaceProvider,
  plan: TripPlan,
  stop: TripDay["stops"][number],
): Promise<StopPhoto[]> {
  const queries = [places.searchText({ keywords: stop.name, city: plan.city, limit: 10 })];
  if (stop.location) {
    queries.push(
      places.searchAround({
        location: stop.location,
        keywords: stop.name,
        radiusMeters: 1200,
        limit: 10,
      }),
    );
  }
  const results = await Promise.allSettled(queries);
  const pois = results.flatMap((result) => (result.status === "fulfilled" ? result.value : []));
  if (pois.length === 0) return [];

  const place = pickPlacePhotos(pois, stop.location, { preferredName: stop.name });
  if (!place) return [];
  const photos = await Promise.all(
    place.photos.slice(0, MAX_PHOTOS_PER_STOP).map((url) => fetchStopPhoto(url, stop.name)),
  );
  return photos.filter((photo): photo is StopPhoto => photo !== null);
}

async function fetchStopPhoto(url: string, alt: string): Promise<StopPhoto | null> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(PHOTO_TIMEOUT_MS) });
    if (!response.ok) return null;
    const contentType = response.headers.get("content-type") ?? "";
    if (!contentType.startsWith("image/")) return null;
    const input = Buffer.from(await response.arrayBuffer());
    if (input.length === 0) return null;
    const output = await sharp(input)
      .rotate()
      .resize({ width: PHOTO_WIDTH, withoutEnlargement: true })
      .jpeg({ quality: PHOTO_QUALITY })
      .toBuffer();
    return { src: `data:image/jpeg;base64,${output.toString("base64")}`, alt };
  } catch {
    return null;
  }
}

async function buildDayMap(
  amap: MapProvider,
  plan: TripPlan,
  day: TripDay,
  dayLegs: PlanLeg[],
): Promise<DayMap> {
  const stops: MapStop[] = day.stops.map((stop) => ({
    name: stop.name,
    time: stop.time,
    location: stop.location,
  }));
  const mapLegs = toMapLegs(day, dayLegs);
  const points = [
    ...day.stops.map((stop) => stop.location),
    ...mapLegs.flatMap((leg) => [
      ...(leg.accessPolyline ?? []),
      ...leg.polyline,
      ...(leg.egressPolyline ?? []),
    ]),
  ];
  const viewport = fitViewport(points, { width: MAP_WIDTH, height: MAP_HEIGHT });
  const base = await amap.staticMapBase({
    center: viewport.center,
    zoom: viewport.zoom,
    width: viewport.width,
    height: viewport.height,
  });
  const size = outputSize(viewport);
  const overlaySvg = buildRouteOverlay(stops, mapLegs, viewport, {
    title: `${plan.title} · ${day.label}`,
    showLegLabels: true,
  });

  return {
    baseDataUri: `data:image/png;base64,${base.toString("base64")}`,
    overlaySvg,
    width: size.width,
    height: size.height,
    hotspots: stops.map((stop) => {
      const point = project(viewport, stop.location);
      return { xPct: (point.x / size.width) * 100, yPct: (point.y / size.height) * 100 };
    }),
  };
}

function renderHtmlPage(plan: TripPlan, days: DayView[], warnings: string[], photos: PlanPhotos): string {
  const totalStops = plan.days.reduce((sum, day) => sum + day.stops.length, 0);
  const exportedAt = new Date().toLocaleString("zh-CN", { hour12: false });
  const tabs =
    days.length > 1
      ? `<nav class="day-tabs" role="tablist" aria-label="切换天数">${days
          .map(
            (view) =>
              `<button class="day-tab${view.index === 0 ? " is-active" : ""}" type="button" role="tab" aria-selected="${view.index === 0}" data-day="${view.index}">${escapeHtml(view.day.label)}${view.day.date ? `<span>${escapeHtml(view.day.date)}</span>` : ""}</button>`,
          )
          .join("")}</nav>`
      : "";
  const sections = days.map((view) => renderDaySection(view, plan.title, photos)).join("\n");
  const warningBlock =
    warnings.length > 0
      ? `<details class="warnings"><summary>导出提醒（${warnings.length}）</summary><ul>${warnings
          .map((warning) => `<li>${escapeHtml(warning)}</li>`)
          .join("")}</ul></details>`
      : "";

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(plan.title)} · 奇迹行者行程单</title>
<style>${PAGE_CSS}</style>
</head>
<body>
<header class="hero">
  <p class="eyebrow">奇迹行者 · 可交互行程单</p>
  <h1>${escapeHtml(plan.title)}</h1>
  ${plan.summary ? `<p class="summary">${escapeHtml(plan.summary)}</p>` : ""}
  <div class="meta">
    <span>${days.length} 天</span>
    <span>${totalStops} 个地点</span>
    <span>预算 ${plan.budgetYuan != null ? `¥${plan.budgetYuan}` : "未设置"}</span>
    <span>导出于 ${escapeHtml(exportedAt)}</span>
  </div>
</header>
${tabs}
<main>
${sections}
</main>
${warningBlock}
<footer>
  <p>路线与耗时来自高德实时规划；评分、价格与营业时间可能变化，以现场和官方渠道为准。</p>
  <p>底图版权归高德所有，请保留水印，不要对外分发。</p>
</footer>
<div class="photo-lightbox" id="photo-lightbox" role="dialog" aria-modal="true" aria-label="地点实景大图" hidden>
  <button class="lightbox-close" type="button" aria-label="关闭大图">×</button>
  <button class="lightbox-arrow lightbox-prev" type="button" aria-label="上一张">‹</button>
  <figure class="lightbox-figure">
    <img class="lightbox-image" alt="">
    <figcaption class="lightbox-caption">
      <strong class="lightbox-name"></strong>
      <span class="lightbox-count"></span>
    </figcaption>
  </figure>
  <button class="lightbox-arrow lightbox-next" type="button" aria-label="下一张">›</button>
</div>
<script>${PAGE_JS}</script>
</body>
</html>`;
}

function renderDaySection(view: DayView, planTitle: string, photos: PlanPhotos): string {
  const { day, index, legs, map } = view;
  const timeline: string[] = [];
  day.stops.forEach((stop, stopIndex) => {
    timeline.push(renderStopRow(index, stop, stopIndex, photos.get(stop.id) ?? []));
    const next = day.stops[stopIndex + 1];
    if (!next) return;
    const leg = legs.find((item) => item.fromStopId === stop.id && item.toStopId === next.id);
    if (leg) timeline.push(renderLegRow(leg));
  });
  const photoSources = day.stops
    .map((stop, stopIndex) => {
      const items = photos.get(stop.id) ?? [];
      if (items.length === 0) return "";
      return `<template class="photo-data" data-day="${index}" data-stop="${stopIndex}" data-name="${escapeAttr(stop.name)}">${items
        .map(
          (photo) =>
            `<img src="${photo.src}" alt="${escapeAttr(photo.alt ?? stop.name)}" data-name="${escapeAttr(stop.name)}">`,
        )
        .join("")}</template>`;
    })
    .join("");

  const mapMarkup = map
    ? `<div class="map-viewport" style="aspect-ratio:${map.width} / ${map.height}">
        <div class="map-canvas">
          <img class="map-base" src="${map.baseDataUri}" alt="${escapeHtml(planTitle)} · ${escapeHtml(day.label)} 路线底图" draggable="false">
          ${map.overlaySvg}
          <div class="hotspots">${map.hotspots
            .map(
              (spot, stopIndex) =>
                `<button class="hotspot" type="button" data-day="${index}" data-stop="${stopIndex}" data-x="${spot.xPct}" data-y="${spot.yPct}" style="left:${spot.xPct}%;top:${spot.yPct}%" aria-label="定位到第 ${stopIndex + 1} 个地点：${escapeAttr(day.stops[stopIndex]?.name ?? "")}"></button>`,
            )
            .join("")}</div>
        </div>
        <div class="map-toolbar" aria-label="地图缩放">
          <button type="button" data-action="in" aria-label="放大">+</button>
          <button type="button" data-action="out" aria-label="缩小">−</button>
          <button type="button" data-action="reset" aria-label="复位">⟲</button>
        </div>
      </div>
      <p class="map-note">拖拽移动 · 滚轮/双指缩放 · 双击复位 · 点击编号定位</p>`
    : `<div class="map-empty">这一天的路线图未能生成，可回到网页端查看；下方时间轴仍然可用。</div>`;

  return `<section class="day" data-day="${index}"${index === 0 ? "" : " hidden"}>
  <div class="map-card">
    ${mapMarkup}
    <div class="photo-card" data-day="${index}" hidden>
      <button class="photo-close" type="button" aria-label="关闭实景图">×</button>
      <img class="photo-main" alt="">
      <div class="photo-info">
        <span class="photo-eyebrow">地点实景</span>
        <strong class="photo-name"></strong>
        <span class="photo-hint">点缩略图切换 · 点大图放大</span>
        <div class="photo-thumbs"></div>
      </div>
    </div>
  </div>
  <div class="timeline">
    ${timeline.join("\n")}
  </div>
  ${photoSources}
</section>`;
}

function renderStopRow(
  dayIndex: number,
  stop: TripDay["stops"][number],
  stopIndex: number,
  photos: StopPhoto[],
): string {
  const meta = [
    stop.stayMinutes ? `建议停留 ${stop.stayMinutes} 分钟` : null,
    KIND_LABELS[stop.kind],
  ]
    .filter(Boolean)
    .join(" · ");
  const cover = photos[0];
  return `<button class="stop-row${cover ? " has-photo" : ""}" type="button" data-day="${dayIndex}" data-stop="${stopIndex}" aria-label="定位到 ${escapeAttr(stop.time)} ${escapeAttr(stop.name)}">
    <span class="stop-time">${escapeHtml(stop.time)}</span>
    <span class="stop-dot kind-${stop.kind}">${stopIndex + 1}</span>
    <span class="stop-body">
      <strong>${escapeHtml(stop.name)}</strong>
      <span class="stop-meta">${escapeHtml(meta)}</span>
      ${stop.note ? `<span class="stop-note">${escapeHtml(stop.note)}</span>` : ""}
    </span>
    ${cover ? `<img class="stop-thumb" src="${cover.src}" alt="${escapeAttr(cover.alt ?? stop.name)}">` : ""}
  </button>`;
}

function renderLegRow(leg: PlanLeg): string {
  const icon = MODE_ICONS[leg.mode] ?? "➡️";
  const label = MODE_LABELS[leg.mode] ?? leg.mode;
  const timing = leg.durationSeconds > 0 ? `约 ${formatDuration(leg.durationSeconds)}` : "";
  const cost = leg.costYuan != null ? `约 ¥${Math.round(leg.costYuan)}` : "";
  const rides = leg.segments
    .filter((segment) => segment.mode !== "walk" && segment.lineName)
    .map((segment) => `<span class="leg-detail">${escapeHtml(describeRide(segment))}</span>`)
    .join("");
  const note = leg.note ? `<span class="leg-detail">${escapeHtml(leg.note)}</span>` : "";
  const error = leg.error
    ? `<span class="leg-detail is-error">路线未算出：${escapeHtml(leg.error)}</span>`
    : "";
  return `<div class="leg-row">
    <span class="leg-line"></span>
    <div class="leg-card">
      <div class="leg-head">
        <span class="leg-icon">${icon}</span>
        <strong>${escapeHtml(label)} ${escapeHtml(formatDistance(leg.distanceMeters))}</strong>
        ${timing ? `<span>${escapeHtml(timing)}</span>` : ""}
        ${cost ? `<span>${escapeHtml(cost)}</span>` : ""}
      </div>
      ${rides}${note}${error}
    </div>
  </div>`;
}

/** 地铁/公交/铁路段写成「地铁2号线：南京东路站（3号口进）→ 陆家嘴站（1号口出），2 站」 */
function describeRide(segment: LegSegment): string {
  const board = segment.fromStop
    ? `${segment.fromStop}${segment.entrance ? `（${segment.entrance}进）` : ""}`
    : "上车站";
  const alight = segment.toStop
    ? `${segment.toStop}${segment.exit ? `（${segment.exit}出）` : ""}`
    : "下车站";
  const count = segment.stopCount ? `，${segment.stopCount} 站` : "";
  return `${segment.lineName}：${board} → ${alight}${count}`;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function escapeAttr(value: string): string {
  return escapeHtml(value);
}

/** 文件名里去掉路径分隔符和 Windows 不允许的字符 */
function safeName(value: string): string {
  const cleaned = value
    .replace(/[\\/:*?"<>|]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return (cleaned || "行程").slice(0, 40);
}

const PAGE_CSS = `
:root {
  --paper: #f4efe5;
  --card: #fffdf8;
  --ink: #23201c;
  --muted: #7a7267;
  --line: #ddd2bf;
  --accent: #b8482f;
  --accent-deep: #8f3120;
  --teal: #2f6f68;
  --gold: #a9762a;
  --violet: #6b5b95;
  --slate: #5b6b7a;
  --shadow: 0 24px 60px -40px rgba(35, 32, 28, 0.55);
}
* { box-sizing: border-box; }
html, body { margin: 0; }
body {
  background: radial-gradient(rgba(35, 32, 28, 0.045) 1px, transparent 1px), var(--paper);
  background-size: 26px 26px;
  color: var(--ink);
  font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
  line-height: 1.65;
  padding: 28px clamp(16px, 4vw, 56px) 48px;
}
button { font-family: inherit; cursor: pointer; }
.hero { max-width: 1360px; margin: 0 auto 20px; }
.eyebrow { margin: 0 0 6px; font-size: 11px; letter-spacing: 0.22em; color: var(--accent); }
h1 { margin: 0; font-family: "Songti SC", "Noto Serif SC", Georgia, serif; font-size: clamp(26px, 3.4vw, 42px); letter-spacing: 0.04em; }
.summary { margin: 8px 0 0; max-width: 780px; color: var(--muted); font-size: 14px; }
.meta { display: flex; flex-wrap: wrap; gap: 7px; margin-top: 14px; }
.meta span { border: 1px solid var(--line); border-radius: 999px; padding: 3px 12px; font-size: 11.5px; color: var(--muted); background: rgba(255, 253, 248, 0.65); }
.day-tabs { position: sticky; top: 0; z-index: 30; max-width: 1360px; margin: 0 auto 14px; display: flex; gap: 8px; flex-wrap: wrap; padding: 10px 0; background: linear-gradient(var(--paper) 70%, transparent); }
.day-tab { display: inline-flex; align-items: center; gap: 7px; border: 1px solid var(--line); border-radius: 999px; background: var(--card); color: var(--muted); padding: 7px 16px; font-size: 13px; }
.day-tab span { font-size: 10.5px; opacity: 0.7; }
.day-tab.is-active { background: var(--ink); border-color: var(--ink); color: var(--paper); }
main { max-width: 1360px; margin: 0 auto; }
.day { display: grid; grid-template-columns: minmax(0, 1fr) 390px; gap: 20px; align-items: start; }
.day[hidden] { display: none; }
.map-card { min-width: 0; position: relative; }
.map-viewport { position: relative; overflow: hidden; border-radius: 20px; border: 1px solid var(--line); background: #e9e3d7; box-shadow: var(--shadow); touch-action: none; cursor: grab; }
.map-viewport.is-dragging { cursor: grabbing; }
.map-canvas { position: absolute; inset: 0; transform-origin: 0 0; will-change: transform; }
.map-base, .map-canvas svg { position: absolute; inset: 0; width: 100%; height: 100%; display: block; }
.map-base { object-fit: fill; user-select: none; -webkit-user-drag: none; }
.map-canvas svg { pointer-events: none; }
.hotspots { position: absolute; inset: 0; }
.hotspot { position: absolute; width: 38px; height: 38px; transform: translate(-50%, -50%); border-radius: 50%; border: 2px solid transparent; background: transparent; z-index: 5; padding: 0; }
.hotspot:hover { border-color: rgba(184, 72, 47, 0.55); background: rgba(184, 72, 47, 0.1); }
.hotspot.is-active { border-color: var(--accent); background: rgba(184, 72, 47, 0.16); box-shadow: 0 0 0 5px rgba(184, 72, 47, 0.18); }
.map-toolbar { position: absolute; right: 14px; bottom: 14px; z-index: 8; display: flex; flex-direction: column; gap: 6px; }
.map-toolbar button { width: 36px; height: 36px; border-radius: 9px; border: 1px solid var(--line); background: rgba(255, 253, 248, 0.94); color: var(--ink); font-size: 18px; line-height: 1; box-shadow: 0 6px 18px -12px rgba(35, 32, 28, 0.7); }
.map-toolbar button:hover { border-color: var(--accent); color: var(--accent-deep); }
.map-note { margin: 8px 3px 0; font-size: 11.5px; color: var(--muted); }
.photo-card { position: absolute; left: 14px; bottom: 42px; z-index: 6; width: min(340px, calc(100% - 28px)); display: grid; grid-template-columns: 120px minmax(0, 1fr); gap: 10px; padding: 10px; background: rgba(255, 253, 248, 0.96); border: 1px solid var(--line); border-radius: 14px; box-shadow: 0 16px 40px -24px rgba(35, 32, 28, 0.8); backdrop-filter: blur(6px); }
.photo-card[hidden] { display: none; }
.photo-main { width: 100%; height: 100px; object-fit: cover; border-radius: 9px; background: var(--paper); display: block; cursor: zoom-in; }
.photo-info { align-self: center; min-width: 0; display: flex; flex-direction: column; gap: 2px; padding-right: 18px; }
.photo-eyebrow { font-size: 9.5px; letter-spacing: 0.16em; color: var(--accent); }
.photo-name { font-size: 13px; overflow-wrap: anywhere; }
.photo-hint { font-size: 10.5px; color: var(--muted); }
.photo-thumbs { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 6px; }
.photo-thumb { width: 42px; height: 34px; padding: 0; border: 2px solid transparent; border-radius: 7px; overflow: hidden; background: none; }
.photo-thumb img { width: 100%; height: 100%; object-fit: cover; display: block; }
.photo-thumb.is-active { border-color: var(--accent); }
.photo-close { position: absolute; top: 5px; right: 6px; width: 22px; height: 22px; border: 0; border-radius: 50%; background: rgba(35, 32, 28, 0.08); color: var(--muted); font-size: 15px; line-height: 1; padding: 0; }
.photo-close:hover { background: rgba(35, 32, 28, 0.16); color: var(--ink); }
.photo-lightbox { position: fixed; inset: 0; z-index: 100; display: flex; align-items: center; justify-content: center; padding: 24px; background: rgba(20, 17, 14, 0.92); }
.photo-lightbox[hidden] { display: none; }
.lightbox-figure { margin: 0; display: flex; flex-direction: column; align-items: center; gap: 10px; max-width: min(1100px, 92vw); }
.lightbox-image { max-width: min(1100px, 92vw); max-height: 82vh; border-radius: 10px; object-fit: contain; background: #111; box-shadow: 0 28px 80px -30px #000; display: block; }
.lightbox-caption { display: flex; align-items: baseline; gap: 12px; color: #f4efe5; }
.lightbox-name { font-size: 14px; font-weight: 600; }
.lightbox-count { font-size: 12px; opacity: 0.7; }
.lightbox-close, .lightbox-arrow { position: absolute; border: 1px solid rgba(255, 255, 255, 0.24); background: rgba(255, 255, 255, 0.1); color: #fff; border-radius: 50%; width: 42px; height: 42px; font-size: 22px; line-height: 1; padding: 0; }
.lightbox-close { top: 18px; right: 20px; }
.lightbox-arrow { top: 50%; transform: translateY(-50%); }
.lightbox-prev { left: 20px; }
.lightbox-next { right: 20px; }
.lightbox-close:hover, .lightbox-arrow:hover { background: rgba(255, 255, 255, 0.2); }
body.lightbox-open { overflow: hidden; }
.map-empty { display: grid; place-items: center; min-height: 280px; border: 1px dashed var(--line); border-radius: 20px; color: var(--muted); background: rgba(255, 253, 248, 0.6); font-size: 13px; padding: 24px; text-align: center; }
.timeline { background: var(--card); border: 1px solid var(--line); border-radius: 20px; padding: 16px 18px 18px; box-shadow: var(--shadow); max-height: min(76vh, 820px); overflow: auto; }
.stop-row { display: grid; grid-template-columns: 56px 28px minmax(0, 1fr); gap: 10px; align-items: start; width: 100%; text-align: left; border: 1px solid transparent; border-radius: 14px; background: transparent; padding: 9px 8px; color: var(--ink); }
.stop-row.has-photo { grid-template-columns: 56px 28px minmax(0, 1fr) 64px; }
.stop-row:hover { background: var(--paper); }
.stop-row.is-active { border-color: #e0b3a8; background: #fdf1ec; }
.stop-thumb { width: 62px; height: 48px; object-fit: cover; border-radius: 9px; border: 1px solid var(--line); display: block; }
.stop-time { font-family: "SF Mono", Menlo, Consolas, monospace; font-size: 12px; color: var(--muted); text-align: right; padding-top: 3px; }
.stop-dot { width: 24px; height: 24px; border-radius: 50%; display: grid; place-items: center; color: #fff; font-size: 11px; font-weight: 700; background: var(--teal); }
.stop-dot.kind-start { background: var(--accent); }
.stop-dot.kind-food { background: var(--gold); }
.stop-dot.kind-hotel { background: var(--violet); }
.stop-dot.kind-transport { background: var(--slate); }
.stop-body { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.stop-body strong { font-size: 14px; line-height: 1.45; overflow-wrap: anywhere; }
.stop-meta { font-size: 11px; color: var(--muted); }
.stop-note { font-size: 11.5px; color: var(--muted); line-height: 1.55; overflow-wrap: anywhere; }
.leg-row { display: grid; grid-template-columns: 56px 28px minmax(0, 1fr); gap: 10px; align-items: center; padding: 2px 8px 8px; }
.leg-line { grid-column: 2; justify-self: center; width: 2px; height: 22px; background: repeating-linear-gradient(var(--line) 0 4px, transparent 4px 8px); }
.leg-card { grid-column: 3; border-left: 3px solid var(--teal); border-radius: 8px; background: var(--paper); padding: 7px 10px; font-size: 11.5px; color: var(--muted); }
.leg-head { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; color: var(--ink); }
.leg-head strong { font-size: 12.5px; }
.leg-head span { font-size: 11px; color: var(--muted); }
.leg-icon { font-size: 13px; }
.leg-detail { display: block; margin-top: 3px; }
.leg-detail.is-error { color: var(--accent-deep); }
.warnings { max-width: 1360px; margin: 18px auto 0; border: 1px solid var(--line); border-radius: 14px; background: rgba(255, 253, 248, 0.75); padding: 10px 16px; font-size: 12px; color: var(--muted); }
.warnings summary { cursor: pointer; color: var(--ink); }
.warnings ul { margin: 8px 0 0; padding-left: 18px; }
footer { max-width: 1360px; margin: 26px auto 0; color: var(--muted); font-size: 11px; border-top: 1px solid var(--line); padding-top: 12px; }
footer p { margin: 3px 0; }
@media (max-width: 980px) {
  body { padding: 18px 14px 32px; }
  .day { grid-template-columns: minmax(0, 1fr); }
  .timeline { max-height: none; }
  .map-note { font-size: 11px; }
}
@media (max-width: 640px) {
  .photo-card { left: 10px; right: 10px; bottom: 10px; width: auto; grid-template-columns: 96px minmax(0, 1fr); }
  .photo-main { height: 84px; }
  .photo-close { left: 6px; right: auto; }
  .stop-row.has-photo { grid-template-columns: 48px 26px minmax(0, 1fr) 56px; }
  .stop-thumb { width: 54px; height: 44px; }
  .stop-time { font-size: 11px; }
  .lightbox-arrow { width: 38px; height: 38px; top: auto; bottom: 22px; transform: none; }
  .lightbox-prev { left: 20px; }
  .lightbox-next { right: 20px; }
  .lightbox-image { max-height: 76vh; }
}
@media print {
  body { background: #fff; padding: 0; }
  .day-tabs, .map-toolbar, .hotspot { display: none !important; }
  .day { grid-template-columns: 1fr; }
  .day[hidden] { display: grid !important; }
  .map-viewport { break-inside: avoid; }
  .timeline { box-shadow: none; max-height: none; }
}
`;

// 交互脚本：切天、点地点联动、拖拽/滚轮缩放、双击复位。纯原生 JS，无外部依赖。
const PAGE_JS = `
(function () {
  var sections = Array.prototype.slice.call(document.querySelectorAll('.day'));
  var tabs = Array.prototype.slice.call(document.querySelectorAll('.day-tab'));
  var state = { day: 0, scale: 1, tx: 0, ty: 0 };
  var lightbox = document.getElementById('photo-lightbox');
  var lightboxPhotos = [];
  var lightboxIndex = 0;
  var lightboxName = '';

  function activeSection() { return sections[state.day] || null; }
  function activeCanvas() {
    var section = activeSection();
    return section ? section.querySelector('.map-canvas') : null;
  }
  function activeViewport() {
    var section = activeSection();
    return section ? section.querySelector('.map-viewport') : null;
  }
  function applyTransform() {
    var canvas = activeCanvas();
    if (!canvas) return;
    canvas.style.transform = 'translate(' + state.tx + 'px, ' + state.ty + 'px) scale(' + state.scale + ')';
  }
  function zoomAt(px, py, nextScale) {
    var scale = Math.min(4, Math.max(0.7, nextScale));
    var k = scale / state.scale;
    state.tx = px - (px - state.tx) * k;
    state.ty = py - (py - state.ty) * k;
    state.scale = scale;
    applyTransform();
  }
  function resetView() {
    state.scale = 1;
    state.tx = 0;
    state.ty = 0;
    applyTransform();
  }
  function showDay(index) {
    if (!sections[index]) return;
    state.day = index;
    sections.forEach(function (section, i) {
      section.hidden = i !== index;
      var card = section.querySelector('.photo-card');
      if (card) card.hidden = true;
    });
    tabs.forEach(function (tab, i) {
      tab.classList.toggle('is-active', i === index);
      tab.setAttribute('aria-selected', i === index ? 'true' : 'false');
    });
    resetView();
  }
  function showPhoto(dayIndex, stopIndex) {
    var section = sections[dayIndex];
    if (!section) return;
    var card = section.querySelector('.photo-card');
    if (!card) return;
    var source = section.querySelector('.photo-data[data-day="' + dayIndex + '"][data-stop="' + stopIndex + '"]');
    var images = source ? Array.prototype.slice.call(source.content.querySelectorAll('img')) : [];
    if (images.length === 0) {
      card.hidden = true;
      return;
    }
    var main = card.querySelector('.photo-main');
    var name = card.querySelector('.photo-name');
    var thumbs = card.querySelector('.photo-thumbs');
    if (main) {
      main.src = images[0].src;
      main.alt = images[0].alt || '';
    }
    if (name) name.textContent = source.getAttribute('data-name') || '';
    if (thumbs) {
      thumbs.replaceChildren();
      images.forEach(function (image, index) {
        var button = document.createElement('button');
        button.type = 'button';
        button.className = 'photo-thumb' + (index === 0 ? ' is-active' : '');
        button.setAttribute('aria-label', '查看第 ' + (index + 1) + ' 张实景图');
        var thumb = document.createElement('img');
        thumb.src = image.src;
        thumb.alt = image.alt || '';
        button.appendChild(thumb);
        button.addEventListener('click', function (event) {
          event.stopPropagation();
          if (main) {
            main.src = image.src;
            main.alt = image.alt || '';
          }
          Array.prototype.forEach.call(thumbs.children, function (node) {
            node.classList.toggle('is-active', node === button);
          });
        });
        thumbs.appendChild(button);
      });
    }
    card.__photos = images.map(function (image) {
      return { src: image.src, alt: image.alt || '' };
    });
    card.__name = source.getAttribute('data-name') || '';
    card.hidden = false;
  }
  function applyLightbox() {
    if (!lightbox) return;
    var photo = lightboxPhotos[lightboxIndex];
    if (!photo) return;
    var image = lightbox.querySelector('.lightbox-image');
    var name = lightbox.querySelector('.lightbox-name');
    var count = lightbox.querySelector('.lightbox-count');
    var prev = lightbox.querySelector('.lightbox-prev');
    var next = lightbox.querySelector('.lightbox-next');
    if (image) {
      image.src = photo.src;
      image.alt = photo.alt || lightboxName;
    }
    if (name) name.textContent = lightboxName;
    if (count) count.textContent = (lightboxIndex + 1) + ' / ' + lightboxPhotos.length;
    if (prev) prev.hidden = lightboxPhotos.length < 2;
    if (next) next.hidden = lightboxPhotos.length < 2;
  }
  function openLightbox(photos, name) {
    if (!lightbox || photos.length === 0) return;
    lightboxPhotos = photos;
    lightboxIndex = 0;
    lightboxName = name;
    applyLightbox();
    lightbox.hidden = false;
    document.body.classList.add('lightbox-open');
  }
  function closeLightbox() {
    if (!lightbox) return;
    lightbox.hidden = true;
    document.body.classList.remove('lightbox-open');
  }
  function stepLightbox(delta) {
    if (!lightbox || lightboxPhotos.length < 2) return;
    lightboxIndex = (lightboxIndex + delta + lightboxPhotos.length) % lightboxPhotos.length;
    applyLightbox();
  }
  function selectStop(dayIndex, stopIndex) {
    if (dayIndex !== state.day) showDay(dayIndex);
    var section = sections[dayIndex];
    if (!section) return;
    Array.prototype.forEach.call(section.querySelectorAll('.stop-row'), function (row) {
      row.classList.toggle('is-active', row.getAttribute('data-stop') === String(stopIndex));
    });
    Array.prototype.forEach.call(section.querySelectorAll('.hotspot'), function (spot) {
      spot.classList.toggle('is-active', spot.getAttribute('data-stop') === String(stopIndex));
    });
    var row = section.querySelector('.stop-row[data-stop="' + stopIndex + '"]');
    if (row && row.scrollIntoView) row.scrollIntoView({ behavior: 'smooth', block: 'center' });
    focusStop(dayIndex, stopIndex);
    showPhoto(dayIndex, stopIndex);
  }
  function focusStop(dayIndex, stopIndex) {
    var section = sections[dayIndex];
    if (!section) return;
    var spot = section.querySelector('.hotspot[data-stop="' + stopIndex + '"]');
    var viewport = section.querySelector('.map-viewport');
    var canvas = section.querySelector('.map-canvas');
    if (!spot || !viewport || !canvas) return;
    var x = (parseFloat(spot.getAttribute('data-x')) / 100) * canvas.clientWidth;
    var y = (parseFloat(spot.getAttribute('data-y')) / 100) * canvas.clientHeight;
    state.scale = Math.max(state.scale, 1.4);
    state.tx = viewport.clientWidth / 2 - x * state.scale;
    state.ty = viewport.clientHeight / 2 - y * state.scale;
    applyTransform();
  }

  tabs.forEach(function (tab) {
    tab.addEventListener('click', function () {
      showDay(parseInt(tab.getAttribute('data-day'), 10));
    });
  });
  Array.prototype.forEach.call(document.querySelectorAll('.stop-row'), function (row) {
    row.addEventListener('click', function () {
      selectStop(parseInt(row.getAttribute('data-day'), 10), parseInt(row.getAttribute('data-stop'), 10));
    });
  });
  Array.prototype.forEach.call(document.querySelectorAll('.hotspot'), function (spot) {
    spot.addEventListener('click', function (event) {
      event.stopPropagation();
      selectStop(parseInt(spot.getAttribute('data-day'), 10), parseInt(spot.getAttribute('data-stop'), 10));
    });
  });
  Array.prototype.forEach.call(document.querySelectorAll('.photo-close'), function (button) {
    button.addEventListener('click', function (event) {
      event.stopPropagation();
      var card = button.closest('.photo-card');
      if (card) card.hidden = true;
    });
  });
  Array.prototype.forEach.call(document.querySelectorAll('.photo-main'), function (image) {
    image.addEventListener('click', function (event) {
      event.stopPropagation();
      var card = image.closest('.photo-card');
      if (card && card.__photos && card.__photos.length > 0) {
        openLightbox(card.__photos, card.__name || '');
      }
    });
  });
  if (lightbox) {
    var lightboxClose = lightbox.querySelector('.lightbox-close');
    var lightboxPrev = lightbox.querySelector('.lightbox-prev');
    var lightboxNext = lightbox.querySelector('.lightbox-next');
    if (lightboxClose) lightboxClose.addEventListener('click', closeLightbox);
    if (lightboxPrev) lightboxPrev.addEventListener('click', function () { stepLightbox(-1); });
    if (lightboxNext) lightboxNext.addEventListener('click', function () { stepLightbox(1); });
    lightbox.addEventListener('click', function (event) {
      if (event.target === lightbox) closeLightbox();
    });
    document.addEventListener('keydown', function (event) {
      if (lightbox.hidden) return;
      if (event.key === 'Escape') closeLightbox();
      else if (event.key === 'ArrowLeft') stepLightbox(-1);
      else if (event.key === 'ArrowRight') stepLightbox(1);
    });
    var swipeStart = null;
    lightbox.addEventListener('touchstart', function (event) {
      if (event.touches.length === 1) swipeStart = event.touches[0].clientX;
    }, { passive: true });
    lightbox.addEventListener('touchend', function (event) {
      if (swipeStart === null) return;
      var dx = event.changedTouches[0].clientX - swipeStart;
      swipeStart = null;
      if (Math.abs(dx) > 40) stepLightbox(dx < 0 ? 1 : -1);
    }, { passive: true });
  }

  Array.prototype.forEach.call(document.querySelectorAll('.map-viewport'), function (viewport) {
    var pointers = new Map();
    var drag = null;
    var pinch = null;

    function pinchMetrics() {
      var values = Array.prototype.slice.call(pointers.values());
      var first = values[0];
      var second = values[1];
      if (!first || !second) return null;
      var rect = viewport.getBoundingClientRect();
      return {
        distance: Math.max(1, Math.hypot(first.x - second.x, first.y - second.y)),
        cx: (first.x + second.x) / 2 - rect.left,
        cy: (first.y + second.y) / 2 - rect.top,
      };
    }
    function beginPinch() {
      var metrics = pinchMetrics();
      if (!metrics) return;
      pinch = {
        distance: metrics.distance,
        cx: metrics.cx,
        cy: metrics.cy,
        scale: state.scale,
        tx: state.tx,
        ty: state.ty,
      };
    }
    function updatePinch() {
      if (!pinch) return;
      var metrics = pinchMetrics();
      if (!metrics) return;
      var next = Math.min(4, Math.max(0.7, (pinch.scale * metrics.distance) / pinch.distance));
      var k = next / pinch.scale;
      state.scale = next;
      state.tx = pinch.cx - (pinch.cx - pinch.tx) * k + (metrics.cx - pinch.cx);
      state.ty = pinch.cy - (pinch.cy - pinch.ty) * k + (metrics.cy - pinch.cy);
      applyTransform();
    }
    function endPointer(event) {
      pointers.delete(event.pointerId);
      if (pointers.size < 2) pinch = null;
      if (pointers.size === 0) {
        drag = null;
        viewport.classList.remove('is-dragging');
      } else if (pointers.size === 1) {
        var remaining = Array.prototype.slice.call(pointers.values())[0];
        drag = remaining ? { x: remaining.x, y: remaining.y } : null;
      }
    }

    viewport.addEventListener('wheel', function (event) {
      if (viewport.closest('.day').hidden) return;
      event.preventDefault();
      var rect = viewport.getBoundingClientRect();
      var px = event.clientX - rect.left;
      var py = event.clientY - rect.top;
      zoomAt(px, py, state.scale * (event.deltaY < 0 ? 1.12 : 0.9));
    }, { passive: false });
    viewport.addEventListener('pointerdown', function (event) {
      if (event.pointerType === 'touch') return;
      if (event.target.closest('.map-toolbar')) return;
      if (!event.target.closest('.hotspot')) viewport.setPointerCapture(event.pointerId);
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (pointers.size === 1) {
        drag = { x: event.clientX, y: event.clientY };
        viewport.classList.add('is-dragging');
      } else if (pointers.size === 2) {
        drag = null;
        beginPinch();
      }
    });
    viewport.addEventListener('pointermove', function (event) {
      if (!pointers.has(event.pointerId)) return;
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (pointers.size >= 2) {
        if (!pinch) beginPinch();
        else updatePinch();
        return;
      }
      if (!drag) return;
      state.tx += event.clientX - drag.x;
      state.ty += event.clientY - drag.y;
      drag = { x: event.clientX, y: event.clientY };
      applyTransform();
    });
    viewport.addEventListener('pointerup', endPointer);
    viewport.addEventListener('pointercancel', endPointer);

    // 手机端用 TouchEvent：单指拖动、双指捏合；桌面端仍走 PointerEvent + wheel。
    var touchState = null;
    function touchMetrics(event) {
      var first = event.touches[0];
      var second = event.touches[1];
      if (!first || !second) return null;
      var rect = viewport.getBoundingClientRect();
      return {
        distance: Math.max(1, Math.hypot(first.clientX - second.clientX, first.clientY - second.clientY)),
        cx: (first.clientX + second.clientX) / 2 - rect.left,
        cy: (first.clientY + second.clientY) / 2 - rect.top,
      };
    }
    viewport.addEventListener('touchstart', function (event) {
      if (event.touches.length >= 2) {
        var metrics = touchMetrics(event);
        if (metrics) {
          touchState = {
            mode: 'pinch',
            distance: metrics.distance,
            cx: metrics.cx,
            cy: metrics.cy,
            scale: state.scale,
            tx: state.tx,
            ty: state.ty,
          };
          event.preventDefault();
        }
      } else if (event.touches.length === 1) {
        var touch = event.touches[0];
        if (touch) touchState = { mode: 'drag', x: touch.clientX, y: touch.clientY };
      }
    }, { passive: false });
    viewport.addEventListener('touchmove', function (event) {
      if (!touchState) return;
      if (touchState.mode === 'pinch' && event.touches.length >= 2) {
        var metrics = touchMetrics(event);
        if (!metrics) return;
        var next = Math.min(4, Math.max(0.7, (touchState.scale * metrics.distance) / touchState.distance));
        var k = next / touchState.scale;
        state.scale = next;
        state.tx = touchState.cx - (touchState.cx - touchState.tx) * k + (metrics.cx - touchState.cx);
        state.ty = touchState.cy - (touchState.cy - touchState.ty) * k + (metrics.cy - touchState.cy);
        applyTransform();
        event.preventDefault();
        return;
      }
      if (touchState.mode === 'drag' && event.touches.length === 1) {
        var touch = event.touches[0];
        if (!touch) return;
        state.tx += touch.clientX - touchState.x;
        state.ty += touch.clientY - touchState.y;
        touchState.x = touch.clientX;
        touchState.y = touch.clientY;
        applyTransform();
        event.preventDefault();
      }
    }, { passive: false });
    viewport.addEventListener('touchend', function (event) {
      if (event.touches.length === 0) {
        touchState = null;
      } else if (event.touches.length === 1) {
        var touch = event.touches[0];
        touchState = touch ? { mode: 'drag', x: touch.clientX, y: touch.clientY } : null;
      }
    });
    viewport.addEventListener('dblclick', resetView);
    Array.prototype.forEach.call(viewport.querySelectorAll('.map-toolbar button'), function (button) {
      button.addEventListener('click', function (event) {
        event.stopPropagation();
        var action = button.getAttribute('data-action');
        if (action === 'reset') {
          resetView();
        } else {
          zoomAt(viewport.clientWidth / 2, viewport.clientHeight / 2, action === 'in' ? state.scale * 1.2 : state.scale / 1.2);
        }
      });
    });
  });
})();
`;
