import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { PROJECT_ROOT, type AppConfig } from "../src/config.js";
import { createWebApp } from "../src/server/index.js";

async function startTestServer() {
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

  const { app, manager } = createWebApp({ config });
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
