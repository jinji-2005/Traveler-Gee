import assert from "node:assert/strict";
import { test } from "node:test";
import { TripPlanStore } from "../src/trip/store.js";
import type { TripPlanDraft } from "../src/trip/types.js";
import { createTripPlanTool } from "../src/tools/trip-plan.js";

const DRAFT: TripPlanDraft = {
  title: "外滩半日",
  summary: "南京东路 → 外滩",
  days: [
    {
      label: "第一天",
      stops: [
        { time: "13:00", name: "南京东路", location: { lng: 121.484133, lat: 31.237124 }, kind: "start" },
        { time: "14:00", name: "外滩", location: { lng: 121.490405, lat: 31.239137 } },
      ],
    },
  ],
};

test("保存方案生成稳定 id 并自动选中第一套", () => {
  const store = new TripPlanStore();
  const events: string[] = [];
  store.subscribe((event) => events.push(event.type));

  const plan = store.save(DRAFT);

  assert.equal(plan.days.length, 1);
  assert.equal(plan.days[0]?.stops.length, 2);
  assert.equal(plan.days[0]?.stops[0]?.id, `${plan.id}:d0:s0`);
  assert.equal(plan.days[0]?.stops[1]?.kind, "sight", "未指定 kind 时默认 sight");
  assert.equal(store.getSelectedId(), plan.id);
  assert.deepEqual(events, ["plan_saved", "plan_selected"]);
});

test("同一 planId 更新保留创建时间且不新增方案", () => {
  const store = new TripPlanStore();
  const first = store.save(DRAFT);
  const updated = store.save({ ...DRAFT, title: "外滩半日（雨天版）" }, first.id);

  assert.equal(store.list().length, 1);
  assert.equal(updated.id, first.id);
  assert.equal(updated.createdAt, first.createdAt);
  assert.equal(updated.title, "外滩半日（雨天版）");
  assert.equal(store.getSelectedId(), first.id);
});

test("更新未知 planId 直接报错", () => {
  const store = new TripPlanStore();
  assert.throws(() => store.save(DRAFT, "missing-plan"), /不存在/);
});

test("选中未知方案返回 false", () => {
  const store = new TripPlanStore();
  assert.equal(store.select("nope"), false);
});

test("用户编辑预算与停靠点：revision 递增、保留已有 id、事件来源为 user", () => {
  const store = new TripPlanStore();
  const plan = store.save(DRAFT);
  const firstStopId = plan.days[0]?.stops[0]?.id;
  const sources: string[] = [];
  store.subscribe((event) => {
    if (event.type === "plan_saved") sources.push(event.source);
  });

  const updated = store.update(plan.id, {
    budgetYuan: 1500,
    days: [
      {
        label: "第一天",
        stops: [
          {
            id: firstStopId,
            time: "10:00",
            name: "南京东路",
            location: { lng: 121.484133, lat: 31.237124 },
            stayMinutes: 30,
          },
          { time: "11:00", name: "外滩", location: { lng: 121.490405, lat: 31.239137 } },
        ],
      },
    ],
  });

  assert.equal(updated.budgetYuan, 1500);
  assert.equal(updated.revision, plan.revision + 1);
  assert.equal(updated.days[0]?.stops[0]?.id, firstStopId);
  assert.ok(updated.days[0]?.stops[1]?.id.startsWith(`${plan.id}:`));
  assert.deepEqual(sources, ["user"]);
});

test("清空预算用 null，未知方案更新报错", () => {
  const store = new TripPlanStore();
  const plan = store.save({ ...DRAFT, budgetYuan: 2000 });
  assert.equal(store.update(plan.id, { budgetYuan: null }).budgetYuan, undefined);
  assert.throws(() => store.update("missing", { budgetYuan: 1 }), /不存在/);
});

test("工具拒绝非法时间与坐标", async () => {
  const tool = createTripPlanTool(new TripPlanStore());

  await assert.rejects(
    tool.execute(
      "call-1",
      {
        title: "坏方案",
        days: [{ label: "第一天", stops: [{ time: "25:00", name: "甲地", location: "121.4,31.2" }] }],
      },
      undefined,
      undefined,
      {} as never,
    ),
    /HH:mm/,
  );

  await assert.rejects(
    tool.execute(
      "call-2",
      {
        title: "坏方案",
        days: [{ label: "第一天", stops: [{ time: "09:00", name: "甲地", location: "不是坐标" }] }],
      },
      undefined,
      undefined,
      {} as never,
    ),
    /坐标/,
  );
});

test("工具保存后写入存储", async () => {
  const store = new TripPlanStore();
  const tool = createTripPlanTool(store);

  const result = await tool.execute(
    "call-3",
    {
      title: "工具写入",
      days: [
        {
          label: "第一天",
          stops: [{ time: "09:00", name: "甲地", location: "121.4,31.2", kind: "start" }],
        },
      ],
    },
    undefined,
    undefined,
    {} as never,
  );

  assert.equal(store.list().length, 1);
  const details = result.details as { planId: string; stopCount: number };
  assert.equal(details.stopCount, 1);
  assert.equal(store.get(details.planId)?.title, "工具写入");
});
test("活动时间重叠和改动固定活动均不写入方案", () => {
  const store = new TripPlanStore();
  const draft = structuredClone(DRAFT);
  const first = draft.days[0]?.stops[0];
  assert.ok(first);
  first.stayMinutes = 80;
  assert.throws(() => store.save(draft), /时间冲突/);
  assert.equal(store.list().length, 0);
  first.stayMinutes = 30;
  first.locked = true;
  const plan = store.save(draft);
  assert.throws(() => store.update(plan.id, { days: [] }), /固定活动/);
  assert.equal(store.get(plan.id)?.revision, 1);
});

test("需求补丁合并字段，拒绝不存在的日期及倒置区间", () => {
  const store = new TripPlanStore();
  store.updateWorkspace({ requirements: { destination: "上海", startDate: "2026-11-27" } }, 0);
  assert.throws(() => store.updateWorkspace({ requirements: { endDate: "2026-11-31" } }, 1), /日期无效/);
  assert.throws(() => store.updateWorkspace({ requirements: { endDate: "2026-11-01" } }, 1), /结束日期/);
  const state = store.updateWorkspace({ requirements: { travelers: 3 } }, 1);
  assert.equal(state.revision, 2);
  assert.deepEqual(state.requirements, { destination: "上海", startDate: "2026-11-27", travelers: 3 });
});
