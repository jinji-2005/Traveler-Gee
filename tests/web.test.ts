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
    const session = (await created.json()) as { sessionId: string; plans: unknown[] };
    assert.ok(session.sessionId);
    assert.deepEqual(session.plans, []);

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
