import type { TripDay, TripPlan } from "../trip/types.js";
import { minutesFromTime } from "./schedule.js";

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
