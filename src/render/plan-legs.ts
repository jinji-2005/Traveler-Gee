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
    return [{
      from: index,
      to: index + 1,
      mode: leg.mode === "walking" ? "walk" : leg.mode,
      distanceMeters: leg.distanceMeters,
      durationSeconds: leg.durationSeconds,
      polyline: parsePolyline(leg.polyline),
      line: leg.line,
      boardStation: leg.boardStation,
      alightStation: leg.alightStation,
      fareYuan: leg.costYuan,
    }];
  });
}
