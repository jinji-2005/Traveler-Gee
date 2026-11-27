import JSZip from "jszip";
import type { AmapClient } from "../amap/client.js";
import { renderRouteMap, type MapLeg, type MapStop } from "../render/route-map.js";
import { fitViewport } from "../render/projection.js";
import type { TripPlan, TripTransportMode } from "../trip/types.js";
import { formatDistance, formatDuration } from "../utils/format.js";
import { parsePolyline } from "../utils/geo.js";
import type { LegSegment, PlanLeg, PlanLegsResponse } from "../trip/legs.js";

export interface PlanArchive {
  buffer: Buffer;
  filename: string;
  warnings: string[];
}

/**
 * 把一个方案打成压缩包：
 * 每天一张路线图 PNG + Markdown 行程单 + 原始 JSON。
 * 某天的图渲染失败时降级为只打行程单，不阻断整个下载。
 */
export async function buildPlanArchive(input: {
  plan: TripPlan;
  legs: PlanLegsResponse;
  amap: AmapClient;
}): Promise<PlanArchive> {
  const { plan, legs, amap } = input;
  const warnings: string[] = [];
  const zip = new JSZip();
  const folder = zip.folder(safeName(plan.title)) ?? zip;

  for (const [dayIndex, day] of plan.days.entries()) {
    const dayLegs = legs.days[dayIndex]?.legs ?? [];
    if (day.stops.length < 2) continue;

    try {
      const png = await renderDayMap(amap, plan, day, dayLegs);
      folder.file(`行程图-${dayIndex + 1}-${safeName(day.label)}.png`, png);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      warnings.push(`第 ${dayIndex + 1} 天路线图生成失败：${message}`);
    }
  }

  folder.file("行程方案.md", planToMarkdown(plan, legs, warnings));
  folder.file("行程方案.json", JSON.stringify({ plan, legs }, null, 2));

  const buffer = await zip.generateAsync({
    type: "nodebuffer",
    compression: "DEFLATE",
    compressionOptions: { level: 6 },
  });

  return {
    buffer,
    filename: `行迹-${safeName(plan.title)}-v${plan.revision}.zip`,
    warnings,
  };
}

async function renderDayMap(
  amap: AmapClient,
  plan: TripPlan,
  day: TripPlan["days"][number],
  dayLegs: PlanLeg[],
): Promise<Buffer> {
  const stops: MapStop[] = day.stops.map((stop) => ({
    name: stop.name,
    time: stop.time,
    location: stop.location,
  }));

  const mapLegs: MapLeg[] = [];
  day.stops.forEach((stop, index) => {
    const next = day.stops[index + 1];
    if (!next) return;
    const leg = dayLegs.find((item) => item.fromStopId === stop.id && item.toStopId === next.id);
    if (!leg || !leg.polyline) return;
    mapLegs.push(toMapLeg(leg, index));
  });

  const points = [
    ...day.stops.map((stop) => stop.location),
    ...mapLegs.flatMap((leg) => leg.polyline),
  ];
  const viewport = fitViewport(points, { width: 1400, height: 1000 });
  const base = await amap.staticMapBase({
    center: viewport.center,
    zoom: viewport.zoom,
    width: viewport.width,
    height: viewport.height,
  });

  return renderRouteMap({
    base,
    stops,
    legs: mapLegs,
    viewport,
    options: { title: `${plan.title} · ${day.label}`, showLegLabels: true },
  });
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

/** 把带分段的路线压成静态图渲染器的一条腿：首尾步行画成接驳虚线，中间合成主段 */
function toMapLeg(leg: PlanLeg, index: number): MapLeg {
  const base = {
    from: index,
    to: index + 1,
    distanceMeters: leg.distanceMeters,
    durationSeconds: leg.durationSeconds,
  };
  const rides = leg.segments.filter((segment) => segment.mode !== "walk");
  const isPublic = rides.some((segment) => ["subway", "bus", "railway"].includes(segment.mode));
  if (!isPublic) {
    const mode = leg.mode === "walking" ? "walk" : leg.mode === "bicycling" ? "bicycling" : "driving";
    return { ...base, mode, polyline: parsePolyline(leg.polyline) };
  }

  const first = leg.segments[0];
  const last = leg.segments[leg.segments.length - 1];
  const access = first?.mode === "walk" ? first : undefined;
  const egress = last?.mode === "walk" && last !== first ? last : undefined;
  const core = leg.segments.filter((segment) => segment !== access && segment !== egress);
  const firstRide = rides[0];
  const lastRide = rides[rides.length - 1];
  return {
    ...base,
    mode: "transit",
    polyline: parsePolyline(core.map((segment) => segment.polyline).join(";")),
    accessPolyline: access ? parsePolyline(access.polyline) : undefined,
    egressPolyline: egress ? parsePolyline(egress.polyline) : undefined,
    line: [...new Set(rides.map((segment) => segment.lineName).filter(Boolean))].join(" → ") || undefined,
    boardStation: firstRide?.fromStop,
    alightStation: lastRide?.toStop,
    boardExit: firstRide?.entrance,
    alightExit: lastRide?.exit,
    fareYuan: leg.costYuan,
  };
}

/** 生成给人看的 Markdown 行程单 */
export function planToMarkdown(
  plan: TripPlan,
  legs?: PlanLegsResponse,
  warnings: string[] = [],
): string {
  const lines: string[] = [`# ${plan.title}`, ""];
  if (plan.summary) lines.push(plan.summary, "");

  lines.push(
    `- 预算：${plan.budgetYuan != null ? `¥${plan.budgetYuan}` : "未设置"}`,
    `- 天数：${plan.days.length} 天`,
    `- 导出时间：${new Date().toLocaleString("zh-CN", { hour12: false })}`,
    "",
  );

  plan.days.forEach((day, dayIndex) => {
    lines.push(`## ${day.label}${day.date ? `（${day.date}）` : ""}`, "");
    const dayLegs = legs?.days[dayIndex]?.legs ?? [];

    day.stops.forEach((stop, stopIndex) => {
      lines.push(`${stopIndex + 1}. **${stop.time} ${stop.name}**`);
      if (stop.stayMinutes) lines.push(`   - 建议停留：${stop.stayMinutes} 分钟`);
      if (stop.note) lines.push(`   - 备注：${stop.note}`);

      const next = day.stops[stopIndex + 1];
      if (next) {
        const leg = dayLegs.find(
          (item) => item.fromStopId === stop.id && item.toStopId === next.id,
        );
        if (leg && leg.polyline) {
          const timing = leg.durationSeconds > 0 ? `，约 ${formatDuration(leg.durationSeconds)}` : "";
          lines.push(
            `   - 前往「${next.name}」：${MODE_LABELS[leg.mode]} ${formatDistance(leg.distanceMeters)}${timing}`,
          );
          for (const segment of leg.segments) {
            if (segment.mode === "walk" || !segment.lineName) continue;
            lines.push(`     - ${describeRide(segment)}`);
          }
          if (leg.note) lines.push(`     - ${leg.note}`);
        }
      }
      lines.push("");
    });
  });

  if (warnings.length > 0) {
    lines.push("## 导出提醒", "");
    for (const warning of warnings) lines.push(`- ${warning}`);
    lines.push("");
  }

  lines.push("---", "由「行迹」生成 · 路线与耗时来自高德实时规划 · 价格与营业时间以现场为准");
  return lines.join("\n");
}

/** 文件名里去掉路径分隔符和 Windows 不允许的字符 */
function safeName(value: string): string {
  const cleaned = value
    .replace(/[\\/:*?"<>|]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return (cleaned || "行程").slice(0, 40);
}