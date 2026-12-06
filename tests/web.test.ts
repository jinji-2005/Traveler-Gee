import { AmapClient } from "../src/amap/client.js";
import type { TravelProviders } from "../src/providers/types.js";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { PROJECT_ROOT, type AppConfig } from "../src/config.js";
import { createWebApp } from "../src/server/index.js";
import { OUT_OF_SCOPE_REPLY } from "../src/utils/scope.js";

async function startTestServer(providers?: TravelProviders) {
  const dataDir = await mkdtemp(join(tmpdir(), "travel-web-"));
  const config: AppConfig = {
    projectRoot: PROJECT_ROOT,
    dataDir,
    amap: { key: "test-key-0000", baseUrl: "https://restapi.amap.com", qps: 3, timeoutMs: 5_000 },
    llm: {
      baseUrl: "http://127.0.0.1:9/v1",
      apiKey: "test-key",
      model: "test-model",
      input: ["text"],
      contextWindow: 8_192,
      maxTokens: 1_024,
    },
    web: { host: "127.0.0.1", port: 0 },
  };

  const { app, manager } = createWebApp({ config, providers });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  return {
    base: `http://127.0.0.1:${port}`,
    manager,
    close: () => {
      manager.disposeAll();
      server.close();
    },
  };
}

test("Web 服务：健康检查、配置下发与会话生命周期", async () => {
  const server = await startTestServer();
  try {
    const health = (await (await fetch(`${server.base}/api/health`)).json()) as { ok: boolean };
    assert.equal(health.ok, true);

    const config = (await (await fetch(`${server.base}/api/config`)).json()) as {
      hasMap: boolean;
      amapJsKey: string | null;
    };
    assert.equal(config.hasMap, false);
    assert.equal(config.amapJsKey, null);

    const created = await fetch(`${server.base}/api/sessions`, { method: "POST" });
    assert.equal(created.status, 201);
    const session = (await created.json()) as {
      sessionId: string;
      plans: unknown[];
      usage: { input: number; output: number; total: number };
    };
    assert.ok(session.sessionId);
    assert.deepEqual(session.plans, []);
    assert.equal(session.usage.total, 0);

    const unknownPlan = await fetch(
      `${server.base}/api/sessions/${session.sessionId}/plans/nope/select`,
      { method: "POST" },
    );
    assert.equal(unknownPlan.status, 404);

    const missingSession = await fetch(`${server.base}/api/sessions/nope/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "你好" }),
    });
    assert.equal(missingSession.status, 404);

    const deleted = await fetch(`${server.base}/api/sessions/${session.sessionId}`, {
      method: "DELETE",
    });
    assert.equal(deleted.status, 200);
  } finally {
    server.close();
  }
});

test("Web 服务：消息参数校验", async () => {
  const server = await startTestServer();
  try {
    const created = await fetch(`${server.base}/api/sessions`, { method: "POST" });
    const session = (await created.json()) as { sessionId: string };

    const empty = await fetch(`${server.base}/api/sessions/${session.sessionId}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "   " }),
    });
    assert.equal(empty.status, 400);
  } finally {
    server.close();
  }
});

test("Web 服务：编辑方案预算与参数校验", async () => {
  const server = await startTestServer();
  try {
    const created = (await (await fetch(`${server.base}/api/sessions`, { method: "POST" })).json()) as {
      sessionId: string;
    };
    const session = server.manager.get(created.sessionId);
    assert.ok(session, "会话应存在");

    const plan = session.travel.tripStore.save({
      title: "测试方案",
      days: [
        {
          label: "第一天",
          stops: [{ time: "09:00", name: "甲地", location: { lng: 121.4, lat: 31.2 } }],
        },
      ],
    });

    const patched = await fetch(
      `${server.base}/api/sessions/${created.sessionId}/plans/${plan.id}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ budgetYuan: 1200 }),
      },
    );
    assert.equal(patched.status, 200);
    const data = (await patched.json()) as { plan: { budgetYuan?: number; revision: number } };
    assert.equal(data.plan.budgetYuan, 1200);
    assert.equal(data.plan.revision, plan.revision + 1);

    const firstStopId = plan.days[0]?.stops[0]?.id;
    const replaced = await fetch(
      `${server.base}/api/sessions/${created.sessionId}/plans/${plan.id}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          days: [
            {
              label: "第一天",
              stops: [
                {
                  id: firstStopId,
                  time: "10:30",
                  name: "乙地",
                  location: "121.41,31.21",
                  stayMinutes: 45,
                },
              ],
            },
          ],
        }),
      },
    );
    assert.equal(replaced.status, 200);
    const replacedData = (await replaced.json()) as {
      plan: { days: Array<{ stops: Array<{ id: string; name: string; stayMinutes?: number }> }> };
    };
    assert.equal(replacedData.plan.days[0]?.stops[0]?.name, "乙地");
    assert.equal(replacedData.plan.days[0]?.stops[0]?.stayMinutes, 45);
    assert.equal(replacedData.plan.days[0]?.stops[0]?.id, firstStopId);

    const invalid = await fetch(
      `${server.base}/api/sessions/${created.sessionId}/plans/${plan.id}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          days: [
            {
              label: "第一天",
              stops: [{ time: "25:00", name: "甲地", location: "121.4,31.2" }],
            },
          ],
        }),
      },
    );
    assert.equal(invalid.status, 400);

    const unknown = await fetch(
      `${server.base}/api/sessions/${created.sessionId}/plans/nope`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ budgetYuan: 1 }),
      },
    );
    assert.equal(unknown.status, 404);
  } finally {
    server.close();
  }
});
test("Web 服务：未知方案的路线接口返回 404", async () => {
  const server = await startTestServer();
  try {
    const created = (await (await fetch(`${server.base}/api/sessions`, { method: "POST" })).json()) as {
      sessionId: string;
    };
    const missing = await fetch(
      `${server.base}/api/sessions/${created.sessionId}/plans/nope/legs`,
    );
    assert.equal(missing.status, 404);
  } finally {
    server.close();
  }
});

test("Web 工作区拒绝陈旧版本并保留最新旅行需求", async () => {
  const server = await startTestServer();
  try {
    const created = await fetch(server.base + "/api/sessions", { method: "POST" });
    const { sessionId } = await created.json() as { sessionId: string };
    const url = server.base + "/api/sessions/" + sessionId + "/workspace";
    const update = () => fetch(url, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ revision: 0, requirements: { destination: "上海" } }),
    });
    assert.equal((await update()).status, 200);
    assert.equal((await update()).status, 409);
    const state = await (await fetch(url)).json() as { revision: number; requirements: object };
    assert.equal(state.revision, 1);
    assert.deepEqual(state.requirements, { destination: "上海" });
  } finally {
    server.close();
  }
});

test("酒店 HTTP 搜索与选择采用同一工作区，并通过 SSE 通知", async () => {
  const providers = new AmapClient({ key: "test", qps: 1000 });
  providers.searchText = async () => [{
    id: "h1", name: "酒店甲", location: { lng: 121.48, lat: 31.23 },
  }];
  providers.searchAround = async () => [];
  const server = await startTestServer(providers);
  try {
    const created = await fetch(server.base + "/api/sessions", { method: "POST" });
    const { sessionId } = await created.json() as { sessionId: string };
    const root = server.base + "/api/sessions/" + sessionId;
    const stream = await fetch(root + "/events", { signal: AbortSignal.timeout(5000) });
    const reader = stream.body?.getReader();
    assert.ok(reader);
    const send = (action: string, params: object) => fetch(root + "/hotels/" + action, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(params),
    });
    const result = await send("search", { revision: 0, query: { city: "上海" } });
    assert.equal(result.status, 200);
    assert.equal((await send("select", { revision: 0, hotelId: "h1" })).status, 409);
    assert.equal((await send("select", { revision: 1, hotelId: "missing" })).status, 404);
    assert.equal((await send("select", { revision: 1, hotelId: "h1" })).status, 200);
    const state = await (await fetch(root + "/hotels")).json() as { selectedHotel: { id: string; price: null } };
    assert.equal(state.selectedHotel.id, "h1");
    assert.equal(state.selectedHotel.price, null);
    const decoder = new TextDecoder();
    let events = "";
    while (!events.includes('"changed":["selectedHotel"]')) {
      const frame = await reader.read();
      assert.equal(frame.done, false);
      events += decoder.decode(frame.value, { stream: true });
    }
    await reader.cancel();
    assert.match(events, /"changed":\["hotelCandidates"\]/);
  } finally {
    server.close();
  }
});

test("行程编辑可提交快照版本，旧版本返回 409", async () => {
  const server = await startTestServer();
  try {
    const session = await server.manager.create();
    const plan = session.travel.tripStore.save({ title: "原方案", days: [] });
    const url = server.base + "/api/sessions/" + session.id + "/plans/" + plan.id;
    const patch = () => fetch(url, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ revision: plan.revision, title: "改后的方案" }),
    });
    assert.equal((await patch()).status, 200);
    assert.equal((await patch()).status, 409);
  } finally {
    server.close();
  }
});

test("只停止指定回合，工具退出后推送 interrupted 并接受下一轮", async () => {
  const server = await startTestServer();
  try {
    const session = await server.manager.create();
    const root = `${server.base}/api/sessions/${session.id}`;
    const stream = await fetch(root + "/events", { signal: AbortSignal.timeout(5000) });
    const reader = stream.body?.getReader();
    assert.ok(reader);
    let finish = () => {};
    let turnSignal: AbortSignal | undefined;
    let abortCalls = 0;
    session.travel.prompt = async (_text, signal) => {
      turnSignal = signal;
      await new Promise<void>((resolve) => { finish = resolve; });
      return {};
    };
    session.travel.session.abort = async () => { abortCalls += 1; };
    const post = (suffix: string, body: object) => fetch(root + "/messages" + suffix, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const started = await post("", { text: "查询路线" });
    assert.equal(started.status, 202);
    const { turnId } = await started.json() as { turnId: string };
    assert.deepEqual(await (await post("/abort", { turnId: "stale" })).json(), { accepted: false });
    assert.equal((await post("/abort", { turnId })).status, 202);
    assert.equal((await post("/abort", { turnId })).status, 202);
    assert.equal(abortCalls, 1);
    assert.equal(turnSignal?.aborted, true);
    assert.equal((await post("", { text: "仍在退出" })).status, 409);
    finish();

    const decoder = new TextDecoder();
    let events = "";
    while (!events.includes('"type":"status","busy":false,"turnId":')) {
      const result = await reader.read();
      assert.equal(result.done, false);
      events += decoder.decode(result.value, { stream: true });
    }
    assert.ok(events.includes(`"type":"interrupted","turnId":"${turnId}"`));
    assert.ok(!events.includes('"type":"done"'));
    assert.equal((await post("", { text: "重新规划" })).status, 202);
    assert.deepEqual(await (await post("/abort", { turnId })).json(), { accepted: false });
    finish();
    await reader.cancel();
  } finally {
    server.close();
  }
});

test("Agent 的行程建议需经人工确认，支持拒绝、编辑应用和版本保护", async () => {
  const provider = new AmapClient({ key: "test" });
  provider.planRoute = async (query) => ({
    mode: query.mode, polyline: "121.4,31.2;121.41,31.2", distanceMeters: 1000, durationSeconds: 600,
  });
  const server = await startTestServer(provider);
  try {
    const session = await server.manager.create();
    const store = session.travel.tripStore;
    const original = store.save({ title: "原方案", days: [{ label: "当天", stops: [
      { name: "甲", time: "09:00", location: { lng: 121.4, lat: 31.2 } },
      { name: "乙", time: "10:00", location: { lng: 121.41, lat: 31.2 } },
    ] }] });
    const tool = session.travel.tools.find((item) => item.name === "trip_save_plan");
    assert.ok(tool);
    const stage = async () => {
      const result = await tool.execute("suggest", {
        operation: "update", target: "current", title: "建议方案", changeReason: "减少折返",
        days: original.days.map((day) => ({
          label: day.label,
          stops: day.stops.map(({ id: _id, ...stop }, index) => ({ ...stop, arriveBy: index ? "taxi" : undefined, location: `${stop.location.lng},${stop.location.lat}` })),
        })),
      }, undefined, undefined, {} as never);
      assert.equal((result.details as { pendingApproval: boolean }).pendingApproval, true);
      const proposal = store.getProposal();
      assert.ok(proposal);
      assert.ok(result.content.every((item) => item.type !== "text" ||
        (!item.text.includes(original.id) && !item.text.includes(proposal.id))));
      return proposal;
    };
    const decide = (id: string, body: object) => fetch(
      `${server.base}/api/sessions/${session.id}/plan-proposals/${id}/decision`,
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
    );
    const rejected = await stage();
    assert.equal(rejected.beforeSeconds, 600);
    assert.equal(store.get(original.id)?.revision, original.revision);
    assert.equal(store.get(original.id)?.routes, undefined);
    assert.equal((await decide(rejected.id, { action: "reject" })).status, 200);
    assert.equal(store.get(original.id)?.title, "原方案");
    const accepted = await stage();
    assert.equal((await decide(accepted.id, { action: "apply", patch: { title: "人工修改后" } })).status, 200);
    assert.equal(store.get(original.id)?.title, "人工修改后");
    const routeResponse = await fetch(
      `${server.base}/api/sessions/${session.id}/plans/${original.id}/legs`,
    );
    assert.equal(routeResponse.status, 200);
    const routes = await routeResponse.json() as NonNullable<typeof original.routes>;
    assert.equal(routes.schedule?.status, "valid");
    assert.equal(routes.days[0]?.legs[0]?.segments[0]?.mode, "taxi");
    assert.equal(store.getProposal(), null);
    assert.equal((await decide(accepted.id, { action: "apply" })).status, 404);
    const stale = await stage();
    store.update(original.id, { title: "另一次手动编辑" });
    assert.equal((await decide(stale.id, { action: "apply" })).status, 409);
    assert.equal(store.get(original.id)?.title, "另一次手动编辑");
  } finally {
    server.close();
  }
});

test("Web 服务：天气接口参数校验", async () => {
  const server = await startTestServer();
  try {
    const created = (await (await fetch(`${server.base}/api/sessions`, { method: "POST" })).json()) as {
      sessionId: string;
    };

    const missingPlan = await fetch(
      `${server.base}/api/sessions/${created.sessionId}/plans/nope/weather`,
    );
    assert.equal(missingPlan.status, 404);

    const session = server.manager.get(created.sessionId);
    assert.ok(session, "会话应存在");

    const emptyPlan = session.travel.tripStore.save({
      title: "空方案",
      days: [{ label: "第一天", stops: [] }],
    });
    const empty = await fetch(
      `${server.base}/api/sessions/${created.sessionId}/plans/${emptyPlan.id}/weather`,
    );
    assert.equal(empty.status, 400);

    const plan = session.travel.tripStore.save({
      title: "天气校验方案",
      days: [
        {
          label: "第一天",
          stops: [{ time: "09:00", name: "甲地", location: { lng: 121.4, lat: 31.2 } }],
        },
      ],
    });
    // 日期格式不合法时直接拒绝，不打高德接口
    const badDate = await fetch(
      `${server.base}/api/sessions/${created.sessionId}/plans/${plan.id}/weather?date=2026-11-8`,
    );
    assert.equal(badDate.status, 400);
  } finally {
    server.close();
  }
});

test("Web 服务：地点图片接口参数校验", async () => {
  const server = await startTestServer();
  try {
    const created = (await (await fetch(`${server.base}/api/sessions`, { method: "POST" })).json()) as {
      sessionId: string;
    };

    const missingName = await fetch(
      `${server.base}/api/sessions/${created.sessionId}/stops/photo`,
    );
    assert.equal(missingName.status, 400);

    const badLocation = await fetch(
      `${server.base}/api/sessions/${created.sessionId}/stops/photo?name=${encodeURIComponent("外滩")}&location=abc`,
    );
    assert.equal(badLocation.status, 400);

    const noSession = await fetch(`${server.base}/api/sessions/nope/stops/photo?name=x`);
    assert.equal(noSession.status, 404);
  } finally {
    server.close();
  }
});

test("Web 服务：新建会话不会销毁旧会话，列表接口给出概要", async () => {
  const server = await startTestServer();
  try {
    const first = (await (await fetch(`${server.base}/api/sessions`, { method: "POST" })).json()) as {
      sessionId: string;
    };
    const second = (await (await fetch(`${server.base}/api/sessions`, { method: "POST" })).json()) as {
      sessionId: string;
    };

    const list = (await (await fetch(`${server.base}/api/sessions`)).json()) as {
      sessions: Array<{
        id: string;
        title: string;
        lastActive: string;
        turns: number;
        plans: number;
      }>;
    };
    assert.equal(list.sessions.length, 2);
    assert.deepEqual(
      list.sessions.map((item) => item.id).sort(),
      [first.sessionId, second.sessionId].sort(),
    );
    for (const item of list.sessions) {
      assert.equal(item.title, "新会话");
      assert.equal(item.turns, 0);
      assert.equal(item.plans, 0);
      assert.ok(!Number.isNaN(Date.parse(item.lastActive)));
    }

    // 切回旧会话要能读到它，这正是「新会话后回不去」的回归点
    const resumed = await fetch(`${server.base}/api/sessions/${first.sessionId}`);
    assert.equal(resumed.status, 200);
    const resumedData = (await resumed.json()) as { sessionId: string };
    assert.equal(resumedData.sessionId, first.sessionId);
  } finally {
    server.close();
  }
});

test("Web 服务：境外行程被前置拦截，回复与历史都不走模型", async () => {
  const server = await startTestServer();
  try {
    const session = await server.manager.create();
    const root = `${server.base}/api/sessions/${session.id}`;
    const question = "帮我规划东京五日游";

    const sent = await fetch(`${root}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: question }),
    });
    assert.equal(sent.status, 202);

    const detail = (await (await fetch(root)).json()) as {
      history: Array<{ role: string; text: string }>;
    };
    assert.deepEqual(detail.history, [
      { role: "user", text: question },
      { role: "assistant", text: OUT_OF_SCOPE_REPLY },
    ]);

    // 拦截不产生 Pi 消息，所以下一轮正常提问时上下文仍是干净的
    assert.equal(session.travel.session.messages.length, 0);
  } finally {
    server.close();
  }
});
