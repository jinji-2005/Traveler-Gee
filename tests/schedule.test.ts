import assert from "node:assert/strict";
import { test } from "node:test";
import {
  describeConflict,
  detectDayConflicts,
  detectPlanConflicts,
  formatClock,
  leaveMinutes,
  parseClock,
  shiftStopsFrom,
} from "../public/schedule.js";

function stop(time: string, name: string, stayMinutes?: number) {
  return { id: `${name}-id`, time, name, stayMinutes };
}

test("解析与格式化 HH:mm", () => {
  assert.equal(parseClock("13:05"), 785);
  assert.equal(parseClock("9:05"), 545);
  assert.equal(parseClock("24:00"), undefined);
  assert.equal(parseClock("13:5"), undefined);
  assert.equal(formatClock(785), "13:05");
  assert.equal(formatClock(1440 + 30), "00:30");
});

test("没有停留时长时视为到达即离开", () => {
  assert.equal(leaveMinutes(stop("14:00", "甲")), 840);
  assert.equal(leaveMinutes(stop("14:00", "甲", 45)), 885);
});

test("检出离开晚于下一站到达的冲突", () => {
  const conflicts = detectDayConflicts({
    stops: [stop("13:00", "人民广场", 90), stop("14:00", "南京东路", 60), stop("15:30", "外滩")],
  });

  assert.equal(conflicts.length, 1);
  const first = conflicts[0];
  assert.ok(first);
  assert.equal(first.stopIndex, 0);
  assert.equal(first.leaveTime, "14:30");
  assert.equal(first.nextArriveTime, "14:00");
  assert.equal(first.minutesLate, 30);
  assert.match(describeConflict(first), /人民广场.*14:30.*南京东路.*14:00/);
});

test("离开时间恰好等于下一站到达不算冲突", () => {
  const conflicts = detectDayConflicts({
    stops: [stop("13:00", "甲", 60), stop("14:00", "乙")],
  });
  assert.deepEqual(conflicts, []);
});

test("没有停留时长但下一站时间更早也算冲突", () => {
  const conflicts = detectDayConflicts({
    stops: [stop("14:00", "甲"), stop("13:30", "乙")],
  });
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0]?.minutesLate, 30);
});

test("方案级冲突带 dayIndex，天与天之间独立", () => {
  const conflicts = detectPlanConflicts({
    days: [
      { label: "第一天", stops: [stop("13:00", "甲", 90), stop("14:00", "乙")] },
      { label: "第二天", stops: [stop("23:00", "丙")] },
    ],
  });
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0]?.dayIndex, 0);
  assert.deepEqual(detectPlanConflicts({}), []);
});

test("非法时间被静默跳过", () => {
  const conflicts = detectDayConflicts({
    stops: [stop("25:00", "甲"), stop("09:00", "乙")],
  });
  assert.deepEqual(conflicts, []);
});

test("一键顺延整体后移、不改原数组，且顺延后不再冲突", () => {
  const stops = [stop("13:00", "甲", 90), stop("14:00", "乙", 60), stop("15:30", "丙")];
  const shifted = shiftStopsFrom(stops, 1, 30);

  assert.equal(shifted[0]?.time, "13:00");
  assert.equal(shifted[1]?.time, "14:30");
  assert.equal(shifted[2]?.time, "16:00");
  assert.equal(shifted[1]?.stayMinutes, 60);
  assert.deepEqual(
    stops.map((item) => item.time),
    ["13:00", "14:00", "15:30"],
  );
  assert.deepEqual(detectDayConflicts({ stops: shifted }), []);
});
