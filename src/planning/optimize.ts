import type { TripDay, TripStop } from "../trip/types.js";
import { distanceMeters } from "../utils/geo.js";

function distance(path: TripStop[]): number {
  return path.slice(1).reduce((sum, stop, index) => {
    const previous = path[index];
    return sum + (previous ? distanceMeters(previous.location, stop.location) : 0);
  }, 0);
}

/** 在首尾、固定活动及非景点锚点之间试做最近邻排序，采用直线距离更短的结果。 */
export function suggestStopOrder(day: TripDay): string[] {
  const stops = day.stops;
  const result = stops.slice();
  let start = 0;
  for (let end = 1; end < stops.length; end += 1) {
    const anchor = stops[end];
    if (end !== stops.length - 1 && !anchor?.locked && anchor?.kind === "sight") continue;
    const segment = stops.slice(start, end + 1);
    start = end;
    const first = segment[0];
    const last = segment.at(-1);
    if (!first || !last || segment.length < 4) continue;
    const path = [first];
    const pending = segment.slice(1, -1);
    while (pending.length) {
      const previous = path.at(-1);
      pending.sort((a, b) => previous
        ? distanceMeters(previous.location, a.location) - distanceMeters(previous.location, b.location)
        : 0);
      const next = pending.shift();
      if (next) path.push(next);
    }
    path.push(last);
    if (distance(path) < distance(segment)) result.splice(end - path.length + 1, path.length, ...path);
  }
  return result.map((stop) => stop.id);
}
