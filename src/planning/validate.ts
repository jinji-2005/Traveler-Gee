import type { PlanLegsResponse } from "../trip/routes.js";
import type { TripDay, TripPlan } from "../trip/types.js";
import { earliestArrivals, minutesFromTime } from "./schedule.js";

/** 验证时间重叠和跨午夜，保留同日零停留的并列时间。 */
export function assertDayTimes(days: TripDay[]): void {
  for (const day of days) {
    let freeAt = 0;
    for (const stop of day.stops) {
      const arrival = minutesFromTime(stop.time);
      if (arrival < freeAt) throw new Error(`「${day.label}」的「${stop.name}」与前一活动时间冲突，请调整到达时间`);
      freeAt = arrival + (stop.stayMinutes ?? 0);
      if (freeAt > 1440) throw new Error(`「${stop.name}」的停留跨午夜，请拆到次日`);
    }
  }
}

/** 已锁定活动需保留原 id、日期、位置、时间与时长。 */
export function assertLockedStops(days: TripDay[], existing?: TripPlan): void {
  for (const [index, previous] of (existing?.days ?? []).entries()) {
    for (const stop of previous.stops.filter((item) => item.locked)) {
      const next = days[index]?.stops.find((item) => item.id === stop.id);
      if (!next?.locked || days[index]?.date !== previous.date ||
          next.time !== stop.time || next.name !== stop.name ||
          next.location.lng !== stop.location.lng || next.location.lat !== stop.location.lat ||
          next.stayMinutes !== stop.stayMinutes) {
        throw new Error(`固定活动「${stop.name}」不能移动、删除或修改时间地点`);
      }
    }
  }
}

/** 检查相邻交通是否有足够的到达间隔，并给出可计算的最早安排。 */
export function assessSchedule(plan: TripPlan, routes: PlanLegsResponse) {
  const issues: Array<{
    type: "insufficient_travel_time" | "unknown_route";
    dayIndex: number;
    stopId: string;
    message: string;
  }> = [];
  const days = plan.days.map((day, dayIndex) => {
    const legs = new Map((routes.days[dayIndex]?.legs ?? []).map((leg) => [leg.fromStopId, leg]));
    const findDuration = (from: string, to: string) => {
      const leg = legs.get(from);
      return leg?.toStopId === to && leg.status === "verified" ? leg.durationSeconds : undefined;
    };
    for (const [index, from] of day.stops.entries()) {
      const to = day.stops[index + 1];
      if (!to) continue;
      const seconds = findDuration(from.id, to.id);
      const available = minutesFromTime(to.time) - minutesFromTime(from.time) - (from.stayMinutes ?? 0);
      if (seconds === undefined) {
        issues.push({ type: "unknown_route", dayIndex, stopId: to.id,
          message: `「${from.name}」到「${to.name}」的交通时间待确认` });
      } else if (available < Math.ceil(seconds / 60)) {
        issues.push({ type: "insufficient_travel_time", dayIndex, stopId: to.id,
          message: `「${from.name}」到「${to.name}」需 ${Math.ceil(seconds / 60)} 分钟，只预留 ${available} 分钟` });
      }
    }
    return { label: day.label, arrivals: earliestArrivals(day, findDuration) };
  });
  const conflict = issues.some((issue) => issue.type === "insufficient_travel_time");
  return { status: conflict ? "conflict" : issues.length ? "incomplete" : "valid", issues, days };
}
