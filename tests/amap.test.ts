import { withAmapTurnBudget } from "../src/amap/request-budget.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { AmapClient, AmapError } from "../src/amap/client.js";
import { mergePolylines, normalizePois, normalizeWeather } from "../src/amap/normalize.js";

const JSON_HEADERS = { "content-type": "application/json" };

test("mergePolylines 去掉相邻重复点", () => {
  assert.equal(
    mergePolylines(["121.0,31.0;121.1,31.1", "121.1,31.1;121.2,31.2"]),
    "121.0,31.0;121.1,31.1;121.2,31.2",
  );
});

test("高德返回的空数组字段被当作缺失", () => {
  const pois = normalizePois({
    pois: [
      {
        id: "B001",
        name: "测试酒店",
        location: "121.4,31.2",
        address: [],
        tel: "",
        distance: [],
        biz_ext: { rating: [], cost: "88.00" },
        photos: [],
      },
    ],
  });
  assert.equal(pois.length, 1);
  assert.equal(pois[0]?.address, undefined);
  assert.equal(pois[0]?.tel, undefined);
  assert.equal(pois[0]?.distanceMeters, undefined);
  assert.equal(pois[0]?.costYuan, 88);
});

test("POI 的全部图片按顺序保留并去重，photoUrl 是第一张", () => {
  const pois = normalizePois({
    pois: [
      {
        id: "B002",
        name: "外滩",
        location: "121.49,31.239",
        photos: [
          { url: "https://store.is.autonavi.com/a" },
          { url: "https://aos-comment.amap.com/b" },
          { url: "https://store.is.autonavi.com/a" },
        ],
      },
    ],
  });
  assert.deepEqual(pois[0]?.photoUrls, [
    "https://store.is.autonavi.com/a",
    "https://aos-comment.amap.com/b",
  ]);
  assert.equal(pois[0]?.photoUrl, "https://store.is.autonavi.com/a");
});

test("天气归一化同时支持预报与实况", () => {
  const report = normalizeWeather({
    forecasts: [
      {
        city: "上海市",
        reporttime: "2026-11-26 10:00:00",
        casts: [
          { date: "2026-11-26", week: "4", dayweather: "晴", daytemp: "19", nighttemp: "11" },
        ],
      },
    ],
  });
  assert.equal(report?.city, "上海市");
  assert.equal(report?.days[0]?.dayTempC, 19);
});

test("地理编码请求携带 key 并归一化坐标", async () => {
  const urls: string[] = [];
  const fetchImpl: typeof fetch = async (input) => {
    urls.push(String(input));
    return new Response(
      JSON.stringify({
        status: "1",
        info: "OK",
        geocodes: [
          {
            formatted_address: "上海市黄浦区中山东一路",
            location: "121.489968,31.238949",
            citycode: "021",
            adcode: "310101",
            city: "上海市",
            district: [],
          },
        ],
      }),
      { headers: JSON_HEADERS },
    );
  };

  const client = new AmapClient({ key: "test-key", qps: 1000, fetchImpl });
  const results = await client.geocode("中山东一路", "上海");

  assert.equal(results.length, 1);
  assert.deepEqual(results[0]?.location, { lng: 121.489968, lat: 31.238949 });
  assert.equal(results[0]?.citycode, "021");
  assert.equal(results[0]?.district, undefined);
  assert.match(urls[0] ?? "", /key=test-key/);
  assert.match(urls[0] ?? "", /city=%E4%B8%8A%E6%B5%B7/);
});

test("status=0 时抛出带 infocode 的 AmapError", async () => {
  const fetchImpl: typeof fetch = async () =>
    new Response(
      JSON.stringify({ status: "0", info: "INVALID_USER_KEY", infocode: "10001" }),
      { headers: JSON_HEADERS },
    );

  const client = new AmapClient({ key: "bad-key", qps: 1000, fetchImpl });
  await assert.rejects(
    () => client.geocode("外滩"),
    (error: unknown) => {
      assert.ok(error instanceof AmapError);
      assert.equal(error.infocode, "10001");
      assert.equal(error.retryable, false);
      return true;
    },
  );
});
test("共享高德客户端为每轮单独扣减请求预算", async () => {
  const client = new AmapClient({
    key: "test", qps: 1000,
    fetchImpl: async () => Response.json({ status: "1", geocodes: [] }),
  });
  await Promise.all(["甲", "乙"].map((name) => withAmapTurnBudget(1, async () => {
    await client.geocode(name);
    await assert.rejects(client.geocode(name), { infocode: "LOCAL_TURN_LIMIT" });
  })));
  assert.equal(client.getRequestCount(), 2);
});

test("高德请求串行执行，限流间隔从发出时算起", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const starts: number[] = [];
  let releaseFirst = () => {};
  const firstResponse = new Promise<void>((resolve) => { releaseFirst = resolve; });
  const flushQueue = () => new Promise<void>((resolve) => setImmediate(resolve));
  const client = new AmapClient({
    key: "test", qps: 10,
    fetchImpl: async () => {
      starts.push(now);
      if (starts.length === 1) await firstResponse;
      return Response.json({ status: "1", geocodes: [] });
    },
  });

  const requests = [client.geocode("甲"), client.geocode("乙"), client.geocode("丙")];
  await flushQueue();
  now = 125;
  t.mock.timers.tick(125);
  await flushQueue();
  assert.deepEqual(starts, [0]);

  releaseFirst();
  await flushQueue();
  assert.deepEqual(starts, [0, 125]);
  now = 224;
  t.mock.timers.tick(99);
  await flushQueue();
  assert.deepEqual(starts, [0, 125]);
  now = 225;
  t.mock.timers.tick(1);
  await Promise.all(requests);
  assert.deepEqual(starts, [0, 125, 225]);
});
