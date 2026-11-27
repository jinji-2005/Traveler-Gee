import { mkdir, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { TravelProviders } from "../providers/types.js";
import { findMetroHubNear, shortStationName } from "../amap/metro.js";
import { parseLngLat } from "../amap/normalize.js";
import { randomUUID } from "node:crypto";
import type { PlanningRoutes } from "../planning/route.js";
import { toMapLegs } from "../render/plan-legs.js";
import type { TripDay } from "../trip/types.js";
import { fitViewport } from "../render/projection.js";
import { renderRouteMap, type MapLeg, type MapStop } from "../render/route-map.js";
import type { TripPlanStore } from "../trip/store.js";
import { distanceMeters, parsePolyline } from "../utils/geo.js";
import { jsonResult } from "./result.js";
import { planTargetSchema, resolvePlanTarget } from "./plan-target.js";

const MAX_STOPS = 12;
/** auto 模式下，直线距离小于该值优先步行（1.5 公里内步行通常比地铁门到门更快） */
const AUTO_WALK_LIMIT_METERS = 1500;
const MIN_OUTPUT_WIDTH = 600;
const MAX_OUTPUT_WIDTH = 2048;

export interface RouteMapToolDeps {
  amap: TravelProviders;
  dataDir: string;
  projectRoot: string;
  tripStore: TripPlanStore;
  planning?: PlanningRoutes;
}

interface BuildLegContext {
  amap: TravelProviders;
  stops: MapStop[];
  index: number;
  mode: "auto" | "walking" | "transit";
  city?: string;
  warnings: string[];
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

async function buildWalkingLeg(
  amap: TravelProviders,
  from: MapStop,
  to: MapStop,
  index: number,
): Promise<MapLeg> {
  const route = await amap.planRoute({
    origin: from.location,
    destination: to.location,
    mode: "walking",
  });
  if (!route) {
    throw new Error(`无法规划「${from.name}」到「${to.name}」的步行路线`);
  }
  return {
    from: index,
    to: index + 1,
    mode: "walk",
    distanceMeters: route.distanceMeters,
    durationSeconds: route.durationSeconds,
    polyline: parsePolyline(route.polyline),
  };
}

async function buildTransitLeg(context: BuildLegContext): Promise<MapLeg | undefined> {
  const { amap, stops, index, city, warnings } = context;
  const from = stops[index];
  const to = stops[index + 1];
  if (!from || !to || !city) return undefined;

  // 先找两端最近的地铁站（同时带回出入口），再规划站到站，
  // 最后把两端接驳步行拼进同一条 polyline——否则高德会给出绕远的夜宵公交。
  const [originHub, destHub] = await Promise.all([
    findMetroHubNear(amap, from.location),
    findMetroHubNear(amap, to.location),
  ]);

  if (originHub && destHub && originHub.station.id !== destHub.station.id) {
    const ride = await amap.planRoute({
      origin: originHub.station.location,
      destination: destHub.station.location,
      mode: "transit",
      city,
      cityd: city,
    });
    const rides = (ride?.legs ?? []).filter(isRailRide);
    const hasSubway = rides.some((leg) => leg.mode === "subway");

    if (ride && hasSubway) {
      const [access, egress] = await Promise.all([
        amap.planRoute({
          origin: from.location,
          destination: originHub.station.location,
          mode: "walking",
        }),
        amap.planRoute({
          origin: destHub.station.location,
          destination: to.location,
          mode: "walking",
        }),
      ]);

      return {
        from: index,
        to: index + 1,
        mode: "transit",
        distanceMeters:
          (access?.distanceMeters ?? 0) + ride.distanceMeters + (egress?.distanceMeters ?? 0),
        durationSeconds:
          (access?.durationSeconds ?? 0) + ride.durationSeconds + (egress?.durationSeconds ?? 0),
        polyline: parsePolyline(ride.polyline),
        accessPolyline: access ? parsePolyline(access.polyline) : undefined,
        egressPolyline: egress ? parsePolyline(egress.polyline) : undefined,
        line: lineNames(rides),
        boardStation: shortStationName(originHub.station.name),
        alightStation: shortStationName(destHub.station.name),
        boardExit: originHub.nearestExit?.exit,
        alightExit: destHub.nearestExit?.exit,
        fareYuan: ride.costYuan,
      };
    }
  }

  // 两端附近没有地铁（或站到站没有地铁方案）时，退回直接点到点公交。
  // 这种情况下不标出入口——公交站没有「几号口」。
  const direct = await amap.planRoute({
    origin: from.location,
    destination: to.location,
    mode: "transit",
    city,
    cityd: city,
  });
  if (!direct) {
    warnings.push(`「${from.name}」到「${to.name}」没有公交方案，已降级为步行`);
    return undefined;
  }

  const directRides = (direct.legs ?? []).filter((leg) => leg.mode !== "walk");
  if (directRides.length === 0) return undefined;
  const firstDirect = directRides[0];
  const lastDirect = directRides[directRides.length - 1];

  return {
    from: index,
    to: index + 1,
    mode: "transit",
    distanceMeters: direct.distanceMeters,
    durationSeconds: direct.durationSeconds,
    polyline: parsePolyline(direct.polyline),
    line: lineNames(directRides),
    boardStation: firstDirect?.fromStop ? shortStationName(firstDirect.fromStop) : undefined,
    alightStation: lastDirect?.toStop ? shortStationName(lastDirect.toStop) : undefined,
    fareYuan: direct.costYuan,
  };
}

function isRailRide(leg: { mode: string }): boolean {
  return leg.mode === "subway" || leg.mode === "railway";
}

function lineNames(rides: Array<{ lineName?: string }>): string {
  const names = [
    ...new Set(
      rides
        .map((ride) => ride.lineName?.replace(/\([^)]*\)/g, "").trim())
        .filter((name): name is string => Boolean(name)),
    ),
  ];
  return names.length > 0 ? names.join(" → ") : "公共交通";
}

async function buildLeg(context: BuildLegContext): Promise<MapLeg> {
  const { amap, stops, index, mode, city, warnings } = context;
  const from = stops[index];
  const to = stops[index + 1];
  if (!from || !to) throw new Error("行程点不足，无法计算路段");

  const straight = distanceMeters(from.location, to.location);
  let effectiveMode: "walking" | "transit";
  if (mode === "walking") {
    effectiveMode = "walking";
  } else if (mode === "transit") {
    effectiveMode = "transit";
  } else {
    effectiveMode = straight <= AUTO_WALK_LIMIT_METERS ? "walking" : "transit";
  }

  if (effectiveMode === "transit" && !city) {
    warnings.push("缺少 citycode，公交段已降级为步行；请在参数里传 city（如上海为 021）");
    effectiveMode = "walking";
  }

  if (effectiveMode === "walking") {
    return buildWalkingLeg(amap, from, to, index);
  }

  const transit = await buildTransitLeg(context);
  return transit ?? buildWalkingLeg(amap, from, to, index);
}

export function createRouteMapTool(deps: RouteMapToolDeps) {
  return defineTool({
    name: "trip_render_map",
    label: "渲染行程路线图",
    description:
      "把一天的行程渲染成一张完整的路线图：按顺序编号的停留点、步行段（虚线）、公交/地铁段（实线），并在每段上标注线路名、上车站到站和最近出入口（如「地铁10号线 南京东路3号口 → 豫园1号口」）。方案确定后调用一次即可，不要为单个地点单独出图；细节图由前端按需放大。",
    parameters: Type.Object({
      target: Type.Optional(planTargetSchema),
      day: Type.Optional(
        Type.String({ description: "方案中的某一天：标签（如「第一天」）或从 1 开始的序号，默认第一天" }),
      ),
      stops: Type.Optional(
        Type.Array(
          Type.Object({
            name: Type.String({ maxLength: 60 }),
            location: Type.String({ description: "坐标「经度,纬度」" }),
            time: Type.Optional(Type.String({ description: "到达时间 HH:mm" })),
          }),
          { description: "临时路线的停留点；与 target 二选一，两者均省略时使用当前选中方案" },
        ),
      ),
      city: Type.Optional(
        Type.String({ description: "临时 stops 公交/地铁规划所需的 citycode，如上海「021」；有公交段时必填" }),
      ),
      mode: Type.Optional(
        Type.Union([Type.Literal("auto"), Type.Literal("walking"), Type.Literal("transit")], {
          description: "临时 stops 的 auto 模式在 1.5 公里内步行、超出走公交/地铁，默认 auto",
          default: "auto",
        }),
      ),
      title: Type.Optional(Type.String({ maxLength: 60, description: "图上的标题，默认用方案标题" })),
      width: Type.Optional(
        Type.Integer({ minimum: MIN_OUTPUT_WIDTH, maximum: MAX_OUTPUT_WIDTH, default: 1200 }),
      ),
      height: Type.Optional(
        Type.Integer({ minimum: 500, maximum: MAX_OUTPUT_WIDTH, default: 900 }),
      ),
      showLegLabels: Type.Optional(
        Type.Boolean({ description: "是否显示每段的线路与耗时标签，默认 true", default: true }),
      ),
    }, { additionalProperties: false }),
    async execute(_toolCallId, params, signal) {
      const warnings: string[] = [];
      let stops: MapStop[] = [];
      let title = params.title;
      let sharedLegs: MapLeg[] | undefined;

      if (params.target && params.stops) throw new Error("请选择已保存的方案或提供临时停留点");
      if (!params.stops) {
        const plan = resolvePlanTarget(deps.tripStore, params.target ?? "current");
        const day = resolveDay(plan.days, params.day);
        stops = day.stops.map((stop) => ({
          name: stop.name,
          time: stop.time,
          location: stop.location,
        }));
        const shared = await deps.planning?.routes(plan, signal);
        if (shared) {
          const legs = shared.days[plan.days.indexOf(day)]?.legs ?? [];
          sharedLegs = toMapLegs(day, legs);
          warnings.push(...legs.flatMap((leg) => leg.error ? [leg.error] : []));
          if (shared.truncated) warnings.push("路线达到查询上限，部分路段未绘制");
        }
        title = title ?? `${plan.title} · ${day.label}`;
      } else if (params.stops && params.stops.length > 0) {
        stops = params.stops.map((stop, index) => {
          const location = parseLngLat(stop.location);
          if (!location) throw new Error(`第 ${index + 1} 个停留点坐标格式错误：${stop.location}`);
          return { name: stop.name, time: stop.time, location };
        });
      } else {
        throw new Error("请至少提供 2 个临时停留点");
      }

      if (stops.length < 2) throw new Error("至少需要 2 个停留点才能画路线");
      if (stops.length > MAX_STOPS) {
        throw new Error(`停留点最多 ${MAX_STOPS} 个，超出的请拆到另一天或分多张图`);
      }

      const legs = sharedLegs ?? [];
      for (let index = 0; !sharedLegs && index < stops.length - 1; index += 1) {
        signal?.throwIfAborted();
        legs.push(
          await buildLeg({
            amap: deps.amap,
            stops,
            index,
            mode: params.mode ?? "auto",
            city: params.city?.trim(),
            warnings,
          }),
        );
      }

      const points = [
        ...stops.map((stop) => stop.location),
        ...legs.flatMap((leg) => [
          ...(leg.accessPolyline ?? []),
          ...leg.polyline,
          ...(leg.egressPolyline ?? []),
        ]),
      ];
      const outputWidth = clamp(params.width ?? 1200, MIN_OUTPUT_WIDTH, MAX_OUTPUT_WIDTH);
      const outputHeight = clamp(params.height ?? 900, 500, MAX_OUTPUT_WIDTH);
      const viewport = fitViewport(points, { width: outputWidth, height: outputHeight });

      const base = await deps.amap.staticMapBase({
        center: viewport.center,
        zoom: viewport.zoom,
        width: viewport.width,
        height: viewport.height,
      });
      const png = await renderRouteMap({
        base,
        stops,
        legs,
        viewport,
        options: { title, showLegLabels: params.showLegLabels ?? true },
      });

      await mkdir(deps.dataDir, { recursive: true });
      const absolutePath = join(deps.dataDir, `route-${randomUUID()}.png`);
      signal?.throwIfAborted();
      await writeFile(absolutePath, png);

      const summary = {
        title: title ?? "行程路线图",
        imageWidth: viewport.width * viewport.scale,
        imageHeight: viewport.height * viewport.scale,
        stopCount: stops.length,
        legs: legs.map((leg) => ({
          from: stops[leg.from]?.name,
          to: stops[leg.to]?.name,
          mode: leg.mode,
          line: leg.line,
          board: leg.boardStation
            ? { station: leg.boardStation, exit: leg.boardExit }
            : undefined,
          alight: leg.alightStation
            ? { station: leg.alightStation, exit: leg.alightExit }
            : undefined,
          distanceMeters: leg.distanceMeters,
          durationSeconds: leg.durationSeconds,
          fareYuan: leg.fareYuan,
        })),
        warnings,
        notice: "底图版权归高德所有，请保留水印；图中耗时来自实时路网，营业信息以现场为准。",
      };
      return jsonResult({ ...summary, filePath: relative(deps.projectRoot, absolutePath) }, summary);
    },
  });
}

function resolveDay(
  days: TripDay[],
  selector: string | undefined,
): TripDay {
  const first = days[0];
  if (!first) throw new Error("方案里没有任何一天");
  if (!selector) return first;

  const index = Number(selector);
  if (Number.isInteger(index) && index >= 1 && index <= days.length) {
    const day = days[index - 1];
    if (day) return day;
  }
  const byLabel = days.find((day) => day.label === selector);
  if (byLabel) return byLabel;
  throw new Error(`找不到「${selector}」这一天，可用标签：${days.map((day) => day.label).join("、")}`);
}
