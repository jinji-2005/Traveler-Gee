import type { PlanLeg } from "../trip/routes.js";
import type { TripDay } from "../trip/types.js";
import { parsePolyline } from "../utils/geo.js";
import type { MapLeg } from "./route-map.js";

/** 把共享行程路线转换成渲染索引，缺失折线的路段直接留空。 */
export function toMapLegs(day: TripDay, legs: PlanLeg[]): MapLeg[] {
  const byFrom = new Map(legs.map((leg) => [leg.fromStopId, leg]));
  return day.stops.flatMap((stop, index) => {
    const leg = byFrom.get(stop.id);
    const next = day.stops[index + 1];
    if (!leg || !next || leg.toStopId !== next.id || leg.error || !leg.polyline) return [];
    return [toMapLeg(leg, index)];
  });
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
    const mode = leg.mode === "walking" ? "walk" : leg.mode === "bicycling" ? "bicycling" :
      leg.mode === "subway" || leg.mode === "bus" || leg.mode === "railway" ? "transit" : "driving";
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
