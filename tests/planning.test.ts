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
  const planning = new PlanningRoutes({ async planRoute() { calls += 1; return undefined; } }, store);
  const [first, second] = await Promise.all([planning.routes(plan), planning.routes(plan)]);
  assert.equal(first, second);
  assert.equal(await planning.routes(plan), first);
  assert.equal(calls, 1);
  assert.equal(store.get(plan.id)?.routes?.days[0]?.legs[0]?.status, "unknown");
});
