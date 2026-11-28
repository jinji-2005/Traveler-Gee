import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createTravelSession } from "../src/agent/session.js";
import { PROJECT_ROOT, type AppConfig } from "../src/config.js";

const EXPECTED_TOOLS = [
  "amap_geocode",
  "amap_plan_route",
  "amap_poi_detail",
  "amap_regeocode",
  "amap_search_food",
  "amap_search_nearby",
  "amap_search_place",
  "amap_search_poi",
  "amap_static_map",
  "amap_weather",
  "hotel_search",
  "hotel_select",
  "trip_inspect_plan",
  "trip_record_requirements",
  "trip_render_map",
  "trip_save_plan",
];

test("会话装配出完整的工具集", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "travel-agent-"));
  // 指向一个不存在的 LLM 端点：只验证装配，不发起推理请求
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
    web: { host: "127.0.0.1", port: 3000 },
  };

  const travel = await createTravelSession({ config });
  try {
    assert.equal(travel.tools.length, EXPECTED_TOOLS.length);
    assert.deepEqual(travel.session.getActiveToolNames().sort(), EXPECTED_TOOLS);
    assert.match(travel.session.systemPrompt, /奇迹行者/);
    assert.match(travel.session.systemPrompt, /一套方案最多 7 天/);
    assert.match(travel.session.systemPrompt, /每天最多 15 个停留点/);
    const first = travel.tripStore.save({ title: "甲", days: [] });
    const second = travel.tripStore.save({ title: "乙", days: [] });
    travel.tripStore.update(second.id, { title: "乙已编辑" });
    travel.tripStore.select(second.id);
    let context = "";
    travel.session.sendCustomMessage = async (message) => { context = String(message.content); };
    travel.session.prompt = async () => {
      assert.ok(!context.includes(first.id) && !context.includes(second.id));
      assert.match(context, /"title":"甲","selected":false/);
      assert.match(context, /"title":"乙已编辑","selected":true/);
    };
    await travel.prompt("调整当前方案");
  } finally {
    travel.dispose();
  }
});
