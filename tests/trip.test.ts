import assert from "node:assert/strict";
import { test } from "node:test";
import { TripPlanStore } from "../src/trip/store.js";
import type { TripPlanDraft } from "../src/trip/types.js";
import { createTripPlanTool } from "../src/tools/trip-plan.js";
import { PlanningRoutes } from "../src/planning/route.js";
import { createInspectPlanTool } from "../src/skills/itinerary/inspect.js";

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
        operation: "create",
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
        operation: "create",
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
      operation: "create",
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
  assert.ok(result.content.every((item) => item.type !== "text" || !item.text.includes(details.planId)));
});

test("按标题修订备选方案，后端保留固定活动标识并拒绝同名目标", async () => {
  const store = new TripPlanStore();
  const current = store.save(DRAFT);
  const tool = createTripPlanTool(store);
  const days = [{ label: "第一天", stops: [
    { time: "13:00", name: "南京东路", location: "121.484133,31.237124", locked: true },
    { time: "14:00", name: "外滩", location: "121.490405,31.239137" },
  ] }];
  const draft = { title: "备选行程", days };
  const run = (params: Parameters<typeof tool.execute>[1]) =>
    tool.execute("call", params, undefined, undefined, {} as never);
  const created = await run({ ...draft, operation: "create" });
  const id = created.details.planId;
  assert.ok(id);
  const original = store.get(id);
  const revise = { title: draft.title, operation: "update" as const, target: { title: draft.title },
    days: days.map((day) => ({ ...day, stops: day.stops.map((stop) =>
      stop.locked ? stop : { ...stop, time: "15:00" }) })),
  };
  const updated = await run(revise);
  assert.equal(updated.details.planId, id);
  assert.deepEqual(store.get(id)?.days[0]?.stops.map((stop) => stop.id), original?.days[0]?.stops.map((stop) => stop.id));
  assert.equal(store.get(id)?.days[0]?.stops[1]?.time, "15:00");
  assert.equal(store.getSelectedId(), current.id);
  await assert.rejects(run({ ...revise, target: { title: "未知方案" }, transportMode: "transit" }), /未找到/);
  await assert.rejects(run({ ...revise, target: undefined }), /指定 target/);
  assert.equal(store.list().length, 2);
  await run({ ...draft, operation: "create" });
  await assert.rejects(run(revise), /多份同名/);
  assert.equal(store.list().length, 3);
});

test("取消路线核验时不写入方案，重试后可用标题检查且模型结果不含内部标识", async () => {
  const store = new TripPlanStore();
  const controller = new AbortController();
  let cancel = true;
  const planning = new PlanningRoutes({
    async regeocode() { return undefined; },
    async searchAround() { return []; },
    async searchText() { return []; },
    planRoute: async (query) => {
      if (cancel) controller.abort();
      return { mode: query.mode, polyline: "121.4,31.2;121.41,31.2", distanceMeters: 1000, durationSeconds: 600 };
    },
  }, store);
  const tool = createTripPlanTool(store, planning);
  const params = { title: "待核验行程", operation: "create" as const, days: [{ label: "第一天", stops: [
    { time: "09:00", name: "起点", location: "121.4,31.2" },
    { time: "09:05", name: "终点", location: "121.41,31.2" },
  ] }] };
  await assert.rejects(tool.execute("cancel", params, controller.signal, undefined, {} as never), { name: "AbortError" });
  assert.equal(store.list().length, 0);
  cancel = false;
  const saved = await tool.execute("retry", params, undefined, undefined, {} as never);
  const inspect = createInspectPlanTool(store, planning);
  const inspected = await inspect.execute("inspect", { target: { title: params.title } }, undefined, undefined, {} as never);
  assert.equal(store.list().length, 1);
  assert.equal(store.list()[0]?.routes?.schedule?.status, "conflict");
  for (const result of [saved, inspected]) {
    const modelText = result.content.map((item) => item.type === "text" ? item.text : "").join("");
    assert.match(modelText, /insufficient_travel_time/);
    assert.doesNotMatch(modelText, /"\w*Id":|"revision":/);
  }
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

test("工具保存 city 与 arriveBy；第一站的 arriveBy 被忽略，city 传城市名报错", async () => {
  const store = new TripPlanStore();
  const tool = createTripPlanTool(store);
  const days = [
    {
      label: "第一天",
      stops: [
        { time: "09:00", name: "甲地", location: "121.4,31.2", arriveBy: "taxi" as const },
        { time: "10:00", name: "乙地", location: "121.5,31.2", arriveBy: "subway" as const },
      ],
    },
  ];

  const result = await tool.execute("call-4", { operation: "create", title: "带交通", city: "021", days }, undefined, undefined, {} as never);
  const plan = store.get((result.details as { planId: string }).planId);
  assert.equal(plan?.city, "021");
  assert.equal(plan?.days[0]?.stops[0]?.arriveBy, undefined);
  assert.equal(plan?.days[0]?.stops[1]?.arriveBy, "subway");

  await assert.rejects(
    tool.execute("call-5", { operation: "create", title: "城市名", city: "上海", days }, undefined, undefined, {} as never),
    /citycode/,
  );
});

test("天数与单日站点超过上限时拒绝保存", async () => {
  const store = new TripPlanStore();
  const tool = createTripPlanTool(store);
  const baseDay = DRAFT.days[0];
  assert.ok(baseDay);

  const tooManyDays = Array.from({ length: 8 }, (_, index) => ({
    ...baseDay,
    label: `第${index + 1}天`,
  }));
  await assert.rejects(
    tool.execute(
      "over-days",
      { operation: "create", title: "八天行程", days: tooManyDays },
      undefined,
      undefined,
      {} as never,
    ),
    /最多 7 天/,
  );

  const crowdedDay = {
    label: "第一天",
    stops: Array.from({ length: 16 }, (_, index) => ({
      time: "09:00",
      name: `第${index + 1}站`,
      location: "121.480,31.230",
    })),
  };
  await assert.rejects(
    tool.execute(
      "over-stops",
      { operation: "create", title: "一天十六站", days: [crowdedDay] },
      undefined,
      undefined,
      {} as never,
    ),
    /单日最多 15 个/,
  );
});
