import assert from "node:assert/strict";
import { test } from "node:test";
import type { PoiSummary } from "../src/amap/types.js";
import type { PlaceProvider } from "../src/providers/types.js";
import {
  coversMealTime,
  parseOpenPeriods,
  resolveCuisineKeyword,
  searchFood,
  selectFoodCandidates,
} from "../src/skills/dining/search.js";

const CENTER = { lng: 121.475213, lat: 31.228827 };

function poi(partial: Partial<PoiSummary> & { id: string; name: string }): PoiSummary {
  return {
    location: { lng: 121.4755, lat: 31.229 },
    ...partial,
  };
}

test("解析营业时间与午餐/晚餐窗口", () => {
  assert.deepEqual(parseOpenPeriods("10:30-14:00 16:30-21:00"), [
    { start: 630, end: 840 },
    { start: 990, end: 1260 },
  ]);
  assert.equal(coversMealTime("10:30-14:00 16:30-21:00", "lunch"), true);
  assert.equal(coversMealTime("10:30-14:00 16:30-21:00", "dinner"), true);
  assert.equal(coversMealTime("09:00-11:00", "lunch"), false);
  assert.equal(coversMealTime(undefined, "lunch"), undefined);
  assert.equal(coversMealTime("10:00-22:00", "any"), undefined);
});

test("selectFoodCandidates 过滤低分、超预算、饭点关门和过远的结果", () => {
  const selection = selectFoodCandidates(
    [
      poi({
        id: "good",
        name: "光明邨",
        rating: 4.7,
        costYuan: 69,
        openTime: "10:30-14:00 17:00-20:30",
      }),
      poi({ id: "low", name: "低分店", rating: 2.8, openTime: "10:00-22:00" }),
      poi({ id: "pricey", name: "超预算", rating: 4.8, costYuan: 300, openTime: "10:00-22:00" }),
      poi({ id: "closed", name: "中午不开", rating: 4.8, openTime: "17:00-21:00" }),
      poi({
        id: "far",
        name: "太远",
        location: { lng: 121.6, lat: 31.4 },
        rating: 4.9,
        openTime: "10:00-22:00",
      }),
    ],
    CENTER,
    { radiusMeters: 1500, mealTime: "lunch", budgetPerPerson: 100, limit: 5 },
  );

  assert.deepEqual(
    selection.candidates.map((candidate) => candidate.poi.name),
    ["光明邨"],
  );
  assert.ok(selection.warnings.some((warning) => warning.includes("过滤")));
});

test("selectFoodCandidates 支持人均区间，过滤低于下限和无报价的店", () => {
  const selection = selectFoodCandidates(
    [
      poi({ id: "cheap", name: "便宜", rating: 4.7, costYuan: 33, openTime: "10:00-22:00" }),
      poi({ id: "a", name: "一百零一", rating: 4.6, costYuan: 101, openTime: "10:00-22:00" }),
      poi({ id: "b", name: "一百一十九", rating: 4.6, costYuan: 119, openTime: "10:00-22:00" }),
      poi({ id: "over", name: "超上限", rating: 4.8, costYuan: 220, openTime: "10:00-22:00" }),
      poi({ id: "unknown", name: "人均未知", rating: 4.5, openTime: "10:00-22:00" }),
    ],
    CENTER,
    { radiusMeters: 1500, mealTime: "any", budgetMin: 100, budgetPerPerson: 199, limit: 5 },
  );

  assert.deepEqual(
    selection.candidates.map((candidate) => candidate.poi.name).sort(),
    ["一百一十九", "一百零一"],
  );
});

test("searchFood 区间内没有结果时返回空并提示放宽", async () => {
  const { provider } = providerWith({ around: [[], []] });
  const result = await searchFood(provider, {
    location: CENTER,
    city: "上海",
    cuisine: "本帮菜",
    budgetMin: 200,
    budgetPerPerson: 299,
  });

  assert.equal(result.count, 0);
  assert.ok(result.warnings.some((warning) => warning.includes("没有符合条件")));
});

test("searchFood 下限高于上限时给出明确报错", async () => {
  const { provider } = providerWith({ around: [[]] });
  await assert.rejects(
    () =>
      searchFood(provider, {
        location: CENTER,
        budgetMin: 200,
        budgetPerPerson: 100,
      }),
    /下限（200）不能高于上限（100）/,
  );
});

test("selectFoodCandidates 高分店不足时放宽评分门槛", () => {
  const selection = selectFoodCandidates(
    [
      poi({ id: "a", name: "A", rating: 3.6, openTime: "10:00-22:00" }),
      poi({ id: "b", name: "B", rating: 3.7, openTime: "10:00-22:00" }),
      poi({ id: "c", name: "C", rating: 3.8, openTime: "10:00-22:00" }),
      poi({ id: "d", name: "D", rating: 2.0, openTime: "10:00-22:00" }),
    ],
    CENTER,
    { radiusMeters: 1500, mealTime: "any", limit: 5 },
  );

  assert.equal(selection.minRating, 3.5);
  assert.equal(selection.candidates.length, 3);
  assert.ok(selection.warnings.some((warning) => warning.includes("放宽")));
});

test("selectFoodCandidates 评分优先、其次距离，并补足无评分结果", () => {
  const selection = selectFoodCandidates(
    [
      poi({ id: "near", name: "近但一般", rating: 4.2, openTime: "10:00-22:00" }),
      poi({
        id: "high",
        name: "高分",
        location: { lng: 121.476, lat: 31.23 },
        rating: 4.9,
        openTime: "10:00-22:00",
      }),
      poi({ id: "unknown", name: "无评分", openTime: "10:00-22:00" }),
    ],
    CENTER,
    { radiusMeters: 1500, mealTime: "any", limit: 5 },
  );

  assert.deepEqual(
    selection.candidates.map((candidate) => candidate.poi.name),
    ["高分", "近但一般", "无评分"],
  );
});

test("selectFoodCandidates 合并同名 POI 的缺失字段", () => {
  const selection = selectFoodCandidates(
    [
      poi({ id: "same", name: "光明邨", openTime: "10:00-22:00" }),
      poi({ id: "same", name: "光明邨", rating: 4.7, tag: "蟹粉小笼,生煎" }),
    ],
    CENTER,
    { radiusMeters: 1500, mealTime: "any", limit: 5 },
  );

  assert.equal(selection.candidates.length, 1);
  assert.equal(selection.candidates[0]?.poi.rating, 4.7);
  assert.equal(selection.candidates[0]?.poi.tag, "蟹粉小笼,生煎");
});

test("resolveCuisineKeyword 按城市推断，找不到退回「餐厅」", () => {
  assert.equal(resolveCuisineKeyword(undefined, "上海市"), "本帮菜");
  assert.equal(resolveCuisineKeyword(undefined, "杭州"), "杭帮菜");
  assert.equal(resolveCuisineKeyword("面馆", "上海"), "面馆");
  assert.equal(resolveCuisineKeyword(undefined, "未知城市"), "餐厅");
  assert.equal(resolveCuisineKeyword(undefined, undefined), "餐厅");
});

function providerWith(options: {
  around: PoiSummary[][];
  text?: PoiSummary[];
  detail?: Record<string, PoiSummary>;
}) {
  const calls = { around: [] as string[], text: 0, detail: [] as string[] };
  let aroundIndex = 0;
  const provider = {
    searchAround: async (params: { keywords?: string }) => {
      calls.around.push(params.keywords ?? "");
      const result = options.around[Math.min(aroundIndex, options.around.length - 1)] ?? [];
      aroundIndex += 1;
      return result;
    },
    searchText: async () => {
      calls.text += 1;
      return options.text ?? [];
    },
    poiDetail: async (id: string) => {
      calls.detail.push(id);
      return options.detail?.[id];
    },
  } as unknown as PlaceProvider;
  return { provider, calls };
}

test("searchFood 合并周边与关键词结果，并补详情", async () => {
  const base = poi({
    id: "a",
    name: "光明邨",
    rating: 4.7,
    costYuan: 69,
    openTime: "07:30-14:00 17:00-20:30",
    tag: "蟹粉小笼,生煎",
  });
  const missing = poi({ id: "b", name: "李百蟹", costYuan: 118, openTime: "10:00-22:00" });
  const enriched = poi({
    id: "b",
    name: "李百蟹",
    rating: 4.7,
    costYuan: 118,
    openTime: "10:00-22:00",
    tag: "蟹黄面,秃黄油",
  });
  const { provider, calls } = providerWith({
    around: [[base, missing]],
    text: [base],
    detail: { b: enriched },
  });

  const result = await searchFood(provider, {
    location: CENTER,
    city: "上海",
    mealTime: "lunch",
    budgetPerPerson: 150,
    limit: 5,
  });

  assert.equal(result.query.cuisine, "本帮菜");
  assert.equal(result.count, 2);
  assert.deepEqual(
    result.candidates.map((candidate) => candidate.name),
    ["光明邨", "李百蟹"],
  );
  assert.deepEqual(result.candidates[1]?.signatureDishes, ["蟹黄面", "秃黄油"]);
  assert.equal(calls.text, 1);
  assert.deepEqual(calls.detail, ["b"]);
});

test("searchFood 未提供 city 时只搜周边并给出提示", async () => {
  const { provider, calls } = providerWith({
    around: [
      [
        poi({
          id: "a",
          name: "光明邨",
          rating: 4.7,
          openTime: "10:00-22:00",
        }),
      ],
    ],
  });

  const result = await searchFood(provider, { location: CENTER, mealTime: "any" });

  assert.equal(calls.text, 0);
  assert.ok(result.warnings.some((warning) => warning.includes("未提供 city")));
  assert.equal(result.count, 1);
});

test("searchFood 菜系没有结果时放宽为「餐厅」", async () => {
  const fallback = poi({
    id: "f",
    name: "普通餐厅",
    rating: 4.2,
    openTime: "10:00-22:00",
  });
  const { provider, calls } = providerWith({ around: [[], [fallback]] });

  const result = await searchFood(provider, {
    location: CENTER,
    cuisine: "素食",
    mealTime: "any",
  });

  assert.deepEqual(calls.around, ["素食", "餐厅"]);
  assert.equal(result.count, 1);
  assert.ok(result.warnings.some((warning) => warning.includes("放宽为「餐厅」")));
});
