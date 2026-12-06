import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { AmapClient, AmapError } from "../src/amap/client.js";
import { normalizeInputTips } from "../src/amap/normalize.js";
import type { PlaceCandidate } from "../src/amap/types.js";
import { PROJECT_ROOT, type AppConfig } from "../src/config.js";
import type { PlaceProvider, TravelProviders } from "../src/providers/types.js";
import { createWebApp } from "../src/server/index.js";
import { composeMessageText, parseMessagePlaces } from "../src/server/place-message.js";
import { parsePlanPatch } from "../src/server/plan-patch.js";
import { createSearchPlaceTool } from "../src/tools/search-place.js";
import { wgs84ToGcj02 } from "../src/utils/coord.js";

const JSON_HEADERS = { "content-type": "application/json" };

function provider(overrides: Partial<PlaceProvider> = {}): PlaceProvider {
  return {
    async geocode() { return []; },
    async regeocode() { return undefined; },
    async searchText() { return []; },
    async searchAround() { return []; },
    async searchPlace() { return []; },
    async poiDetail() { return undefined; },
    ...overrides,
  };
}

async function startTestServer(providers?: TravelProviders) {
  const dataDir = await mkdtemp(join(tmpdir(), "travel-place-"));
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
    close: () => {
      manager.disposeAll();
      server.close();
    },
  };
}

test("输入提示只保留有名称和坐标的 POI，并补齐地址与类别", () => {
  const places = normalizeInputTips({
    tips: [
      {
        id: "B001",
        name: "外滩",
        address: "中山东一路",
        location: "121.490317,31.236305",
        adcode: "310101",
        typecode: "110202",
        district: "黄浦区",
      },
      // 公交线路和行政区没有坐标，选地点时用不上
      { id: "B002", name: "地铁2号线", location: [], address: "南京东路" },
      { id: "B003", name: "南京市", location: "", district: "南京市" },
      { id: "B004", address: "没有名字", location: "118.78,32.04" },
    ],
  });

  assert.equal(places.length, 1);
  assert.deepEqual(places[0], {
    name: "外滩",
    address: "中山东一路",
    location: { lng: 121.490317, lat: 31.236305 },
    adcode: "310101",
    poiId: "B001",
    category: "110202",
    city: "黄浦区",
    citycode: undefined,
  });
});

test("WGS-84 转 GCJ-02：境内坐标偏移，境外原样返回", () => {
  const shanghai = wgs84ToGcj02({ lng: 121.47, lat: 31.23 });
  assert.notDeepEqual(shanghai, { lng: 121.47, lat: 31.23 });
  // 上海一带偏移量在几百米以内，不会把点甩到别的城市
  assert.ok(Math.abs(shanghai.lng - 121.47) < 0.01);
  assert.ok(Math.abs(shanghai.lat - 31.23) < 0.01);

  assert.deepEqual(wgs84ToGcj02({ lng: -0.12, lat: 51.5 }), { lng: -0.12, lat: 51.5 });
});

test("地点联想走输入提示，按参考点距离排序并过滤半径", async () => {
  const urls: string[] = [];
  const client = new AmapClient({
    key: "test",
    qps: 1000,
    fetchImpl: async (input) => {
      urls.push(String(input));
      return new Response(
        JSON.stringify({
          status: "1",
          tips: [
            { id: "A", name: "近处", address: "甲路", location: "121.489,31.23" },
            { id: "B", name: "远处", address: "乙路", location: "121.60,31.23" },
          ],
        }),
        { headers: JSON_HEADERS },
      );
    },
  });
  const location = { lng: 121.48, lat: 31.23 };

  const all = await client.searchPlace({ keywords: "测试", city: "上海", location, limit: 8 });
  assert.deepEqual(all.map((place) => place.name), ["近处", "远处"]);
  assert.ok((all[0]?.distanceMeters ?? 0) < 1200);
  assert.match(urls[0] ?? "", /\/v3\/assistant\/inputtips/);
  assert.match(urls[0] ?? "", /datatype=poi/);
  assert.match(urls[0] ?? "", /citylimit=true/);

  const near = await client.searchPlace({
    keywords: "测试",
    location,
    radiusMeters: 2000,
    limit: 8,
  });
  assert.deepEqual(near.map((place) => place.name), ["近处"]);
});

test("输入提示为空时退回关键词搜索", async () => {
  const paths: string[] = [];
  const client = new AmapClient({
    key: "test",
    qps: 1000,
    fetchImpl: async (input) => {
      const path = new URL(String(input)).pathname;
      paths.push(path);
      if (path === "/v3/assistant/inputtips") {
        return new Response(JSON.stringify({ status: "1", tips: [] }), { headers: JSON_HEADERS });
      }
      return new Response(
        JSON.stringify({
          status: "1",
          pois: [{ id: "P1", name: "武康大楼", address: "淮海中路", location: "121.437,31.209" }],
        }),
        { headers: JSON_HEADERS },
      );
    },
  });

  const places = await client.searchPlace({ keywords: "武康大楼" });
  assert.deepEqual(paths, ["/v3/assistant/inputtips", "/v3/place/text"]);
  assert.equal(places[0]?.poiId, "P1");
  assert.equal(places[0]?.address, "淮海中路");
});

test("amap_search_place 校验参数并裁剪返回字段", async () => {
  let received: Parameters<PlaceProvider["searchPlace"]>[0] | undefined;
  const tool = createSearchPlaceTool(
    provider({
      async searchPlace(params) {
        received = params;
        return [
          {
            name: "外滩",
            address: "中山东一路",
            location: { lng: 121.49, lat: 31.239 },
            adcode: "310101",
            poiId: "B001",
            category: "风景名胜",
            distanceMeters: 320,
            // 内部字段不该出现在给模型的 JSON 里
            extra: "should-not-leak",
          } as PlaceCandidate,
        ];
      },
    }),
  );

  const result = await tool.execute(
    "call",
    { keywords: " 外滩 ", city: "上海", location: "121.48,31.23", limit: 5 },
    undefined,
    undefined,
    {} as never,
  );
  assert.equal(received?.keywords, "外滩");
  assert.deepEqual(received?.location, { lng: 121.48, lat: 31.23 });

  const text = result.content[0]?.type === "text" ? result.content[0].text : "";
  const payload = JSON.parse(text) as { count: number; places: Array<Record<string, unknown>> };
  assert.equal(payload.count, 1);
  assert.deepEqual(Object.keys(payload.places[0] ?? {}).sort(), [
    "adcode",
    "address",
    "category",
    "distanceMeters",
    "location",
    "name",
    "poiId",
  ]);

  await assert.rejects(
    tool.execute("call", { keywords: "   " }, undefined, undefined, {} as never),
    /关键词不能为空/,
  );
  await assert.rejects(
    tool.execute("call", { keywords: "外滩", location: "abc" }, undefined, undefined, {} as never),
    /参考点坐标格式错误/,
  );
  await assert.rejects(
    tool.execute("call", { keywords: "外滩", radiusMeters: 1000 }, undefined, undefined, {} as never),
    /radiusMeters 需要配合 location/,
  );
});

test("消息附带地点：校验结构并拼成模型可读的固定字段", () => {
  const places = parseMessagePlaces([
    {
      name: "外滩",
      address: "上海市黄浦区中山东一路",
      location: { lng: 121.490317, lat: 31.236305 },
      adcode: "310101",
      poiId: "B000A7BD6C",
    },
    { name: "我的位置", location: "121.47,31.23" },
  ]);
  assert.equal(places.length, 2);
  assert.deepEqual(places[1]?.location, { lng: 121.47, lat: 31.23 });

  const text = composeMessageText("把这两个地方排进明天上午", places);
  assert.match(text, /^把这两个地方排进明天上午/);
  assert.match(text, /\[用户选定地点 1\]/);
  assert.match(text, /名称：外滩/);
  assert.match(text, /地址：上海市黄浦区中山东一路/);
  assert.match(text, /坐标：121\.490317,31\.236305（GCJ-02）/);
  assert.match(text, /POI：B000A7BD6C/);
  // 没有地址和 adcode 的地点不输出空行
  assert.match(text, /\[用户选定地点 2\]\n名称：我的位置\n坐标：121\.470000,31\.230000（GCJ-02）/);

  assert.equal(composeMessageText("", []), "");
  assert.throws(() => parseMessagePlaces({}), /places 必须是数组/);
  assert.throws(
    () => parseMessagePlaces([{ name: "外滩", location: "bad" }]),
    /需要有效的 GCJ-02 经纬度/,
  );
  assert.throws(
    () => parseMessagePlaces(Array.from({ length: 6 }, () => ({ name: "x", location: "121,31" }))),
    /最多附带 5 个地点/,
  );
});

test("行程 PATCH 接受地址字段，超长仍报错", () => {
  const patch = parsePlanPatch({
    days: [{
      label: "第一天",
      stops: [{
        time: "10:00",
        name: "外滩",
        location: "121.49,31.239",
        address: "上海市黄浦区中山东一路",
      }],
    }],
  });
  assert.equal(patch.days?.[0]?.stops[0]?.address, "上海市黄浦区中山东一路");
  assert.throws(
    () => parsePlanPatch({
      days: [{
        label: "第一天",
        stops: [{ time: "10:00", name: "外滩", location: "121,31", address: "长".repeat(121) }],
      }],
    }),
    /address 最长 120/,
  );
});

test("REST 地点联想：参数校验、字段裁剪与高德错误码", async () => {
  const client = new AmapClient({ key: "test", qps: 1000, fetchImpl: async () => Response.json({ status: "1" }) });
  client.searchPlace = async () => [{
    name: "外滩",
    address: "中山东一路",
    location: { lng: 121.49, lat: 31.239 },
    adcode: "310101",
    poiId: "B001",
    category: "风景名胜",
    distanceMeters: 320,
    internal: "x",
  } as PlaceCandidate];
  const server = await startTestServer(client as TravelProviders);
  try {
    assert.equal((await fetch(`${server.base}/api/places/suggest`)).status, 400);
    assert.equal((await fetch(`${server.base}/api/places/suggest?q=${"长".repeat(51)}`)).status, 400);
    assert.equal((await fetch(`${server.base}/api/places/suggest?q=外滩&location=bad`)).status, 400);
    assert.equal((await fetch(`${server.base}/api/places/suggest?q=外滩&radius=1000`)).status, 400);
    assert.equal((await fetch(`${server.base}/api/places/suggest?q=外滩&limit=0`)).status, 400);

    const ok = await fetch(`${server.base}/api/places/suggest?q=外滩&city=上海&location=121.48,31.23`);
    assert.equal(ok.status, 200);
    const body = (await ok.json()) as { items: Array<Record<string, unknown>> };
    assert.deepEqual(Object.keys(body.items[0] ?? {}).sort(), [
      "adcode",
      "address",
      "category",
      "distanceMeters",
      "location",
      "name",
      "poiId",
    ]);

    client.searchPlace = async () => {
      throw new AmapError("CUQPS_HAS_EXCEEDED_THE_LIMIT", "10021");
    };
    const limited = await fetch(`${server.base}/api/places/suggest?q=外滩`);
    assert.equal(limited.status, 502);
    assert.deepEqual(await limited.json(), {
      error: "CUQPS_HAS_EXCEEDED_THE_LIMIT",
      infocode: "10021",
    });
  } finally {
    server.close();
  }
});

test("REST 当前位置：逆地理、WGS-84 转换与错误分支", async () => {
  const recorded: Array<{ lng: number; lat: number }> = [];
  const client = new AmapClient({ key: "test", qps: 1000, fetchImpl: async () => Response.json({ status: "1" }) });
  client.regeocode = async (location) => {
    recorded.push(location);
    return {
      formattedAddress: "上海市黄浦区人民大道",
      location,
      adcode: "310101",
      citycode: "021",
    };
  };
  const server = await startTestServer(client as TravelProviders);
  try {
    assert.equal((await fetch(`${server.base}/api/places/current?lng=121.47`)).status, 400);
    assert.equal((await fetch(`${server.base}/api/places/current?lng=abc&lat=31.23`)).status, 400);
    assert.equal(
      (await fetch(`${server.base}/api/places/current?lng=200&lat=31.23`)).status,
      400,
    );
    assert.equal(
      (await fetch(`${server.base}/api/places/current?lng=121.47&lat=31.23&coord=bd09`)).status,
      400,
    );

    const gcj = await fetch(`${server.base}/api/places/current?lng=121.47&lat=31.23`);
    assert.equal(gcj.status, 200);
    const gcjBody = (await gcj.json()) as {
      location: { lng: number; lat: number };
      address: { formattedAddress: string };
    };
    assert.deepEqual(gcjBody.location, { lng: 121.47, lat: 31.23 });
    assert.equal(gcjBody.address.formattedAddress, "上海市黄浦区人民大道");

    const wgs = await fetch(`${server.base}/api/places/current?lng=121.47&lat=31.23&coord=wgs84`);
    assert.equal(wgs.status, 200);
    const wgsBody = (await wgs.json()) as { location: { lng: number; lat: number } };
    const expected = wgs84ToGcj02({ lng: 121.47, lat: 31.23 });
    assert.deepEqual(recorded[1], expected);
    assert.notDeepEqual(wgsBody.location, { lng: 121.47, lat: 31.23 });

    client.regeocode = async () => undefined;
    assert.equal(
      (await fetch(`${server.base}/api/places/current?lng=121.47&lat=31.23`)).status,
      404,
    );
  } finally {
    server.close();
  }
});

test("消息接口先校验附带地点，失败时不进入模型", async () => {
  const server = await startTestServer();
  try {
    const created = (await (await fetch(`${server.base}/api/sessions`, { method: "POST" })).json()) as {
      sessionId: string;
    };
    const invalid = await fetch(`${server.base}/api/sessions/${created.sessionId}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "看看这个", places: [{ name: "外滩" }] }),
    });
    assert.equal(invalid.status, 400);
    assert.match(((await invalid.json()) as { error: string }).error, /GCJ-02/);

    const tooMany = await fetch(`${server.base}/api/sessions/${created.sessionId}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: "看看这些",
        places: Array.from({ length: 6 }, () => ({ name: "x", location: "121,31" })),
      }),
    });
    assert.equal(tooMany.status, 400);
  } finally {
    server.close();
  }
});