/**
 * 行程时间冲突检测与顺延（纯函数）。
 *
 * 冲突定义：本站「到达时间 + 停留时长」晚于下一站的到达时间。
 * 前端渲染与 node:test 共用本模块，因此保持无副作用、不依赖 DOM。
 * 时间一律按当天 HH:mm 计算；跨天不做特判（课程演示场景不涉及）。
 */

const DAY_MINUTES = 24 * 60;

/**
 * 解析 HH:mm 为当天分钟数；格式非法时返回 undefined。
 * @param {string} text
 * @returns {number | undefined}
 */
export function parseClock(text) {
  if (typeof text !== "string") return undefined;
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(text.trim());
  if (!match) return undefined;
  return Number(match[1]) * 60 + Number(match[2]);
}

/**
 * 分钟数转回 HH:mm；超出当天按 24 小时取模。
 * @param {number} minutes
 * @returns {string}
 */
export function formatClock(minutes) {
  const normalized = ((Math.round(minutes) % DAY_MINUTES) + DAY_MINUTES) % DAY_MINUTES;
  const hours = Math.floor(normalized / 60);
  return `${String(hours).padStart(2, "0")}:${String(normalized % 60).padStart(2, "0")}`;
}

/**
 * 本站的离开时间（分钟）。没填停留时长时视为到达即离开。
 * @param {{ time: string, stayMinutes?: number }} stop
 * @returns {number | undefined}
 */
export function leaveMinutes(stop) {
  const arrival = parseClock(stop.time);
  if (arrival === undefined) return undefined;
  const stay =
    typeof stop.stayMinutes === "number" && Number.isFinite(stop.stayMinutes) && stop.stayMinutes > 0
      ? stop.stayMinutes
      : 0;
  return arrival + stay;
}

/**
 * 检出一天内的所有冲突。
 * @param {{ label?: string, stops?: Array<{ id?: string, time: string, name: string, stayMinutes?: number }> }} day
 * @param {number} [dayIndex]
 * @returns {Array<{
 *   dayIndex: number,
 *   stopIndex: number,
 *   stopId: string | undefined,
 *   stopName: string,
 *   nextStopName: string,
 *   leaveTime: string,
 *   nextArriveTime: string,
 *   minutesLate: number,
 * }>}
 */
export function detectDayConflicts(day, dayIndex = 0) {
  const conflicts = [];
  const stops = Array.isArray(day?.stops) ? day.stops : [];

  for (let index = 0; index < stops.length - 1; index += 1) {
    const stop = stops[index];
    const next = stops[index + 1];
    if (!stop || !next) continue;

    const leave = leaveMinutes(stop);
    const nextArrival = parseClock(next.time);
    // 时间缺失或格式非法时静默跳过：保存前的 validatePlan 会拦格式错误
    if (leave === undefined || nextArrival === undefined) continue;
    if (leave <= nextArrival) continue;

    conflicts.push({
      dayIndex,
      stopIndex: index,
      stopId: stop.id,
      stopName: stop.name,
      nextStopName: next.name,
      leaveTime: formatClock(leave),
      nextArriveTime: formatClock(nextArrival),
      minutesLate: leave - nextArrival,
    });
  }
  return conflicts;
}

/**
 * 检出整个方案（所有天）的冲突，天与天之间独立判断。
 * @param {{ days?: Array<{ label?: string, stops?: Array<{ id?: string, time: string, name: string, stayMinutes?: number }> }> }} plan
 * @returns {ReturnType<typeof detectDayConflicts>}
 */
export function detectPlanConflicts(plan) {
  const days = Array.isArray(plan?.days) ? plan.days : [];
  return days.flatMap((day, dayIndex) => detectDayConflicts(day, dayIndex));
}

/**
 * 把 startIndex（含）之后的停留点时间整体后移 delta 分钟。
 * 返回新数组、不修改原对象，方便前端整表重渲染与测试断言。
 * @template {{ time: string }} T
 * @param {T[]} stops
 * @param {number} startIndex
 * @param {number} deltaMinutes
 * @returns {T[]}
 */
export function shiftStopsFrom(stops, startIndex, deltaMinutes) {
  return stops.map((stop, index) => {
    if (index < startIndex) return stop;
    const arrival = parseClock(stop.time);
    if (arrival === undefined) return stop;
    return { ...stop, time: formatClock(arrival + deltaMinutes) };
  });
}

/**
 * 冲突的一句话中文说明，前端直接显示。
 * @param {{ stopName: string, leaveTime: string, nextStopName: string, nextArriveTime: string, minutesLate: number }} conflict
 * @returns {string}
 */
export function describeConflict(conflict) {
  return `${conflict.stopName} 离开时间 ${conflict.leaveTime}，晚于「${conflict.nextStopName}」的 ${conflict.nextArriveTime}，相差 ${conflict.minutesLate} 分钟`;
}
