import assert from "node:assert/strict";
import { test } from "node:test";
import type { MapProvider } from "../src/providers/types.js";
import { buildPlanArchive } from "../src/server/export-plan.js";
import type { PlanLegsResponse } from "../src/server/session-manager.js";
import type { TripPlan } from "../src/trip/types.js";

const PLAN: TripPlan = {
  id: "plan-1",
  title: "外滩半日",
  summary: "南京东路 → 外滩",
  budgetYuan: 300,
  city: "021",
  revision: 2,
  createdAt: "2026-11-27T00:00:00.000Z",
  updatedAt: "2026-11-27T00:00:00.000Z",
  days: [
    {
      label: "第一天",
      date: "2026-11-28",
      stops: [
        { id: "s1", time: "13:00", name: "南京东路", location: { lng: 121.484, lat: 31.237 }, kind: "start" },
        { id: "s2", time: "14:00", name: "外滩", location: { lng: 121.49, lat: 31.239 }, kind: "sight" },
      ],
    },
    {
      label: "第二天",
      stops: [
        { id: "s3", time: "09:00", name: "豫园", location: { lng: 121.492, lat: 31.227 }, kind: "sight" },
        { id: "s4", time: "11:00", name: "城隍庙", location: { lng: 121.49, lat: 31.226 }, kind: "food" },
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
    { label: "第二天", legs: [] },
  ],
};

function fakeAmap(options: { fail?: boolean } = {}): MapProvider {
  return {
    staticMapBase: async () => {
      if (options.fail) throw new Error("底图服务不可用");
      return Buffer.from("fake-png");
    },
    staticMap: async () => Buffer.from("fake-png"),
  } as unknown as MapProvider;
}

test("导出为单文件可交互 HTML，包含底图、路线、时间轴和切天页签", async () => {
  const photos = new Map([
    ["s1", [{ src: "data:image/jpeg;base64,AAAA", alt: "南京东路" }]],
  ]);
  const archive = await buildPlanArchive({ plan: PLAN, legs: LEGS, amap: fakeAmap(), photos });
  const html = archive.buffer.toString("utf8");

  assert.match(archive.filename, /\.html$/);
  assert.match(html, /^<!doctype html>/i);
  assert.match(html, /外滩半日/);
  assert.match(html, /南京东路/);
  assert.match(html, /data-day="0"/);
  assert.match(html, /data-day="1"/);
  assert.match(html, /class="day-tab/);
  assert.match(html, /data-stop="0"/);
  assert.match(html, /class="hotspot"/);
  assert.match(html, /data:image\/png;base64,/);
  assert.match(html, /<svg /);
  assert.match(html, /addEventListener\('wheel'/);
  assert.match(html, /addEventListener\('touchstart'/);
  assert.match(html, /addEventListener\('touchmove'/);
  assert.match(html, /class="photo-card"/);
  assert.match(html, /class="photo-data"/);
  assert.match(html, /class="stop-thumb"/);
  assert.match(html, /function showPhoto/);
  assert.match(html, /class="photo-lightbox"/);
  assert.match(html, /function openLightbox/);
  assert.doesNotMatch(html, /<script src=/);
  assert.doesNotMatch(html, /jszip/i);
  assert.deepEqual(archive.warnings, []);
});

test("底图生成失败时降级为时间轴页面并给出提醒", async () => {
  const archive = await buildPlanArchive({ plan: PLAN, legs: LEGS, amap: fakeAmap({ fail: true }) });
  const html = archive.buffer.toString("utf8");

  assert.match(html, /class="map-empty"/);
  assert.match(html, /导出提醒/);
  assert.ok(archive.warnings.some((warning) => warning.includes("底图服务不可用")));
  assert.match(html, /class="timeline"/);
});

test("标题和备注做 HTML 转义，避免注入脚本", async () => {
  const plan: TripPlan = {
    ...PLAN,
    title: '<script>alert("x")</script>',
    summary: "<b>不是标签</b>",
    days: [
      {
        label: "第一天",
        stops: [
          {
            id: "s1",
            time: "13:00",
            name: "南京东路",
            location: { lng: 121.484, lat: 31.237 },
            kind: "start",
            note: '<img src=x onerror=alert(1)>',
          },
          { id: "s2", time: "14:00", name: "外滩", location: { lng: 121.49, lat: 31.239 }, kind: "sight" },
        ],
      },
    ],
  };

  const archive = await buildPlanArchive({
    plan,
    legs: { ...LEGS, days: [{ label: "第一天", legs: LEGS.days[0]?.legs ?? [] }] },
    amap: fakeAmap(),
  });
  const html = archive.buffer.toString("utf8");

  assert.doesNotMatch(html, /<script>alert\("x"\)<\/script>/);
  assert.doesNotMatch(html, /<img src=x/);
  assert.match(html, /&lt;script&gt;alert/);
  assert.match(html, /&lt;img src=x/);
});
