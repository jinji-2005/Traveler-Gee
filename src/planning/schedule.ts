import type { TripDay } from "../trip/types.js";

/** 把日内时间转换为分钟，供同日停留和交通检查。 */
export function minutesFromTime(time: string): number {
  const [hour = "0", minute = "0"] = time.split(":");
  return Number(hour) * 60 + Number(minute);
}

/** 按停留与已知路段耗时计算最早到达时间，未知路段从此处起无法排程。 */
export function earliestArrivals(day: TripDay, findDuration: (from: string, to: string) => number | undefined) {
  let previous: TripDay["stops"][number] | undefined;
  let earliest: number | undefined;
  return day.stops.map((stop) => {
    if (!previous) {
      earliest = minutesFromTime(stop.time);
    } else {
      const duration = findDuration(previous.id, stop.id);
      earliest = earliest === undefined || duration === undefined
        ? undefined
        : Math.max(earliest, minutesFromTime(previous.time)) +
          (previous.stayMinutes ?? 0) + Math.ceil(duration / 60);
    }
    previous = stop;
    return { stopId: stop.id, earliestMinute: earliest ?? null };
  });
}
