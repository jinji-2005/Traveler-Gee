import { suggestStopOrder } from "../src/planning/optimize.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { PlanningRoutes } from "../src/planning/route.js";
import { TripPlanStore } from "../src/trip/store.js";

test("同版本路线只查询一次，缺失路线有结构化降级", async () => {
  const store = new TripPlanStore();
  const plan = store.save({ title: "路线", days: [{ label: "第一天", stops: [
    { name: "起点", time: "09:00", location: { lng: 121.4, lat: 31.2 } },
    { name: "终点", time: "10:00", location: { lng: 121.41, lat: 31.2 } },
  ] }] });
  let calls = 0;
  const planning = new PlanningRoutes({
    async regeocode() { return undefined; },
    async searchAround() { return []; },
    async searchText() { return []; }, async planRoute() { calls += 1; return undefined; } }, store);
  const [first, second] = await Promise.all([planning.routes(plan), planning.routes(plan)]);
  assert.equal(first, second);
  assert.equal(await planning.routes(plan), first);
  assert.equal(calls, 1);
  assert.equal(store.get(plan.id)?.routes?.days[0]?.legs[0]?.status, "unknown");
});

test("验证实际交通时间并保留固定活动的顺序锚点", async () => {
  const store = new TripPlanStore();
  const plan = store.save({ title: "路线", days: [{ label: "第一天", stops: [
    { name: "起点", time: "09:00", location: { lng: 121.4, lat: 31.2 }, stayMinutes: 30 },
    { name: "折返", time: "09:40", location: { lng: 121.43, lat: 31.2 } },
    { name: "顺路", time: "10:00", location: { lng: 121.41, lat: 31.2 } },
    { name: "预约", time: "11:00", location: { lng: 121.44, lat: 31.2 }, locked: true },
  ] }] });
  const planning = new PlanningRoutes({
    async regeocode() { return undefined; },
    async searchAround() { return []; },
    async searchText() { return []; }, async planRoute() {
    return { mode: "walking", durationSeconds: 900, distanceMeters: 1000, polyline: "121.4,31.2;121.43,31.2" };
  } }, store);
  const result = await planning.routes(plan);
  assert.equal(result.schedule?.status, "conflict");
  assert.equal(result.schedule?.days[0]?.arrivals[1]?.earliestMinute, 585);
  const day = plan.days[0];
  assert.ok(day);
  assert.deepEqual(suggestStopOrder(day), [0, 2, 1, 3].map((index) => day.stops[index]?.id));
});

test("仅日程变更时复用路线，改变地点后重新查询", async () => {
  const store = new TripPlanStore();
  const plan = store.save({ title: "路线", days: [{ label: "第一天", stops: [
    { name: "起点", time: "09:00", location: { lng: 121.4, lat: 31.2 } },
    { name: "终点", time: "10:00", location: { lng: 121.41, lat: 31.2 } },
  ] }] });
  let calls = 0;
  const planning = new PlanningRoutes({
    async regeocode() { return undefined; },
    async searchAround() { return []; },
    async searchText() { return []; }, async planRoute({ mode }) {
    calls += 1;
    return { mode, distanceMeters: 1000, durationSeconds: 900, polyline: "121.4,31.2;121.41,31.2" };
  } }, store);
  await planning.routes(plan);
  const onlyTitle = store.update(plan.id, { title: "新标题" });
  await planning.routes(onlyTitle);
  assert.equal(calls, 1);
  const updated = store.update(plan.id, { days: [{ label: "第一天",
    stops: onlyTitle.days[0]?.stops.map((stop, index) => index === 0
      ? { ...stop, location: { ...stop.location, lng: 121.42 } }
      : stop) ?? [],
  }] });
  await planning.routes(updated);
  assert.equal(calls, 2);
});

test("停止回合后忽略在途路线结果，并跳过后续路段", async () => {
  const store = new TripPlanStore();
  const plan = store.save({ title: "路线", days: [{ label: "第一天", stops: [
    { name: "甲", time: "09:00", location: { lng: 121.4, lat: 31.2 } },
    { name: "乙", time: "10:00", location: { lng: 121.41, lat: 31.2 } },
    { name: "丙", time: "11:00", location: { lng: 121.42, lat: 31.2 } },
  ] }] });
  const controller = new AbortController();
  let calls = 0;
  let release = () => {};
  const planning = new PlanningRoutes({
    async regeocode() { return undefined; },
    async searchAround() { return []; },
    async searchText() { return []; }, async planRoute() {
    calls += 1;
    await new Promise<void>((resolve) => { release = resolve; });
    return undefined;
  } }, store);
  const pending = assert.rejects(planning.routes(plan, controller.signal), { name: "AbortError" });
  controller.abort();
  release();
  await pending;
  assert.equal(calls, 1);
  assert.equal(store.get(plan.id)?.routes, undefined);
});
