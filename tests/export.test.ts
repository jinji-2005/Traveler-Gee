import assert from "node:assert/strict";
import { test } from "node:test";
import { planToMarkdown } from "../src/server/export-plan.js";
import type { PlanLegsResponse } from "../src/server/session-manager.js";
import type { TripPlan } from "../src/trip/types.js";

const PLAN: TripPlan = {
  id: "plan-1",
  title: "外滩半日",
  summary: "南京东路 → 外滩",
  budgetYuan: 300,
  revision: 2,
  createdAt: "2026-11-27T00:00:00.000Z",
  updatedAt: "2026-11-27T00:00:00.000Z",
  days: [
    {
      label: "第一天",
      stops: [
        { id: "s1", time: "13:00", name: "南京东路", location: { lng: 121.484, lat: 31.237 }, kind: "start" },
        { id: "s2", time: "14:00", name: "外滩", location: { lng: 121.49, lat: 31.239 }, kind: "sight" },
      ],
    },
  ],
};

const LEGS: PlanLegsResponse = {
  planId: "plan-1",
  revision: 2,
  truncated: false,
  days: [
    {
      label: "第一天",
      legs: [
        {
          fromStopId: "s1",
          toStopId: "s2",
          mode: "walking",
          inferred: false,
          distanceMeters: 1100,
          durationSeconds: 900,
          polyline: "121.484,31.237;121.49,31.239",
          segments: [
            { mode: "walk", polyline: "121.484,31.237;121.49,31.239", distanceMeters: 1100, durationSeconds: 900 },
          ],
        },
      ],
    },
  ],
};

test("行程单包含标题、预算、地点与路段耗时", () => {
  const markdown = planToMarkdown(PLAN, LEGS);

  assert.match(markdown, /^# 外滩半日/m);
  assert.match(markdown, /预算：¥300/);
  assert.match(markdown, /13:00 南京东路/);
  assert.match(markdown, /前往「外滩」：步行 1\.1 公里，约 15 分钟/);
});

test("没有路段数据时仍能导出基本行程", () => {
  const markdown = planToMarkdown(PLAN);
  assert.match(markdown, /第一天/);
  assert.doesNotMatch(markdown, /前往「外滩」/);
});