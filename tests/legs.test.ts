import assert from "node:assert/strict";
import { test } from "node:test";
import type { AmapClient, PlanRouteParams } from "../src/amap/client.js";
import { normalizeTransit } from "../src/amap/normalize.js";
import type { LngLat, PoiSummary, RoutePlan } from "../src/amap/types.js";
import { inferTransportMode, planTripLegs } from "../src/trip/legs.js";
import type { TripPlan, TripStop } from "../src/trip/types.js";
import { distanceMeters } from "../src/utils/geo.js";

const A: LngLat = { lng: 121.475, lat: 31.235 };
const B: LngLat = { lng: 121.49, lat: 31.24 };
const C: LngLat = { lng: 121.505, lat: 31.24 };

function stop(id: string, location: LngLat, arriveBy?: TripStop["arriveBy"]): TripStop {
  return { id, time: "10:00", name: id, location, kind: "sight", arriveBy };
}

function plan(stops: TripStop[], city?: string): TripPlan {
  return {
    id: "p1",
    title: "测试",
    city,
    days: [{ label: "第一天", stops }],
    revision: 1,
    createdAt: "",
    updatedAt: "",
  };
}

function pathRoute(mode: RoutePlan["mode"], from: LngLat, to: LngLat, extra: Partial<RoutePlan> = {}): RoutePlan {
  return {
    mode,
    distanceMeters: 1200,
    durationSeconds: 600,
    polyline: `${from.lng},${from.lat};${to.lng},${to.lat}`,
    ...extra,
  };
}

/** 只实现路段规划用到的三个方法，记录调用便于断言 */
function fakeAmap(handlers: {
  planRoute?: (params: PlanRouteParams) => RoutePlan | undefined;
  searchAround?: (location: LngLat, keywords?: string) => PoiSummary[];
  citycode?: string;
}) {
  const calls: PlanRouteParams[] = [];
  const amap = {
    async planRoute(params: PlanRouteParams) {
      calls.push(params);
      return handlers.planRoute?.(params) ?? pathRoute(params.mode, params.origin, params.destination);
    },
    async searchAround(params: { location: LngLat; keywords?: string }) {
      return handlers.searchAround?.(params.location, params.keywords) ?? [];
    },
    async regeocode(location: LngLat) {
      return { formattedAddress: "测试地址", location, citycode: handlers.citycode };
    },
  };
  return { amap: amap as unknown as AmapClient, calls };
}

test("按 arriveBy 选择接口：步行与打车各自成段，打车带预估费用", async () => {
  const { amap, calls } = fakeAmap({
    planRoute: (params) =>
      pathRoute(params.mode, params.origin, params.destination, params.mode === "driving" ? { costYuan: 23 } : {}),
  });
  const result = await planTripLegs(amap, plan([stop("a", A), stop("b", B, "walking"), stop("c", C, "taxi")]));
  const [walk, taxi] = result.days[0]?.legs ?? [];

  assert.deepEqual(
    calls.map((call) => call.mode),
    ["walking", "driving"],
  );
  assert.equal(walk?.mode, "walking");
  assert.equal(walk?.inferred, false);
  assert.equal(walk?.segments[0]?.mode, "walk");
  assert.equal(taxi?.mode, "taxi");
  assert.equal(taxi?.costYuan, 23);
  assert.equal(taxi?.segments[0]?.mode, "taxi");
});

test("地铁：接驳步行 + 线路段，进站口取离起点最近的出入口", async () => {
  const station = (id: string, name: string, location: LngLat): PoiSummary => ({
    id,
    name,
    location,
    typecode: "150500",
  });
  const exit = (name: string, location: LngLat): PoiSummary => ({
    id: name,
    name,
    location,
    typecode: "150501",
  });
  const { amap } = fakeAmap({
    searchAround: (location) =>
      location.lng < 121.48
        ? [station("s1", "南京东路(地铁站)", A), exit("南京东路地铁站3号口", { lng: 121.4752, lat: 31.2351 })]
        : [station("s2", "陆家嘴(地铁站)", C), exit("陆家嘴地铁站1号口", { lng: 121.5049, lat: 31.2401 })],
    planRoute: (params) => {
      if (params.mode !== "transit") return pathRoute(params.mode, params.origin, params.destination);
      return {
        mode: "transit",
        distanceMeters: 2500,
        durationSeconds: 420,
        polyline: "121.475,31.235;121.505,31.24",
        costYuan: 3,
        legs: [
          {
            mode: "subway",
            description: "地铁2号线",
            lineName: "地铁2号线(浦东国际机场--徐泾东)",
            fromStop: "南京东路",
            toStop: "陆家嘴",
            stopCount: 0,
            durationSeconds: 180,
            polyline: "121.475,31.235;121.505,31.24",
          },
        ],
      };
    },
  });

  const result = await planTripLegs(amap, plan([stop("a", A), stop("b", { lng: 121.51, lat: 31.25 }, "subway")], "021"));
  const leg = result.days[0]?.legs[0];
  assert.equal(leg?.mode, "subway");
  assert.deepEqual(
    leg?.segments.map((segment) => segment.mode),
    ["walk", "subway", "walk"],
  );
  const ride = leg?.segments[1];
  assert.equal(ride?.lineName, "地铁2号线");
  assert.equal(ride?.fromStop, "南京东路");
  assert.equal(ride?.toStop, "陆家嘴");
  assert.equal(ride?.stopCount, 1);
  assert.equal(ride?.entrance, "3号口");
  assert.equal(ride?.exit, "1号口");
  assert.equal(leg?.costYuan, 3);
});

test("公交缺 citycode 且反查不到时返回可读错误，不中断其它路段", async () => {
  const { amap } = fakeAmap({});
  const result = await planTripLegs(amap, plan([stop("a", A), stop("b", C, "bus"), stop("c", B, "walking")]));
  const [bus, walk] = result.days[0]?.legs ?? [];
  assert.equal(bus?.polyline, "");
  assert.match(bus?.error ?? "", /citycode/);
  assert.equal(walk?.polyline.length ? "ok" : "missing", "ok");
});

test("未指定交通方式时按距离推断，并标记 inferred", async () => {
  assert.equal(inferTransportMode(800, true), "walking");
  assert.equal(inferTransportMode(5000, true), "subway");
  assert.equal(inferTransportMode(5000, false), "taxi");

  const { amap } = fakeAmap({});
  const nearby: LngLat = { lng: 121.481, lat: 31.236 };
  const result = await planTripLegs(amap, plan([stop("a", A), stop("b", nearby)]));
  assert.equal(result.days[0]?.legs[0]?.mode, "walking");
  assert.equal(result.days[0]?.legs[0]?.inferred, true);
});

test("公交方案只取每个分段的第一条备选线路，并保留地铁出入口", () => {
  const route = normalizeTransit({
    route: {
      transits: [
        {
          duration: "900",
          segments: [
            {
              walking: { distance: "200", duration: "180", steps: [{ polyline: "121.1,31.1;121.2,31.2" }] },
              bus: {
                buslines: [
                  { name: "地铁10号线(新江湾城--虹桥火车站)", polyline: "121.2,31.2;121.3,31.3", via_num: "2" },
                  { name: "地铁2号线(备选)", polyline: "121.2,31.2;121.4,31.4" },
                ],
              },
              entrance: { name: "3号口", location: "121.2,31.2" },
              exit: { name: "1号口", location: "121.3,31.3" },
            },
          ],
        },
      ],
    },
  });
  const rides = route?.legs?.filter((leg) => leg.mode !== "walk") ?? [];
  assert.equal(rides.length, 1);
  assert.equal(rides[0]?.entrance?.name, "3号口");
  assert.equal(rides[0]?.exit?.name, "1号口");
  assert.equal(rides[0]?.polyline, "121.2,31.2;121.3,31.3");
  assert.equal(route?.legs?.[0]?.polyline, "121.1,31.1;121.2,31.2");
});

test("按 busline.type 判断地铁：终点叫「XX地铁站」的公交不会被当成地铁", () => {
  const route = normalizeTransit({
    route: {
      transits: [
        {
          duration: "1500",
          segments: [
            { bus: { buslines: [{ name: "85路(长岛路东陆路--陆家嘴地铁站)", type: "普通公交线路", polyline: "121.1,31.1;121.2,31.2" }] } },
          ],
        },
        {
          duration: "1800",
          segments: [
            { bus: { buslines: [{ name: "地铁14号线(封浜--桂桥路)", type: "地铁线路", polyline: "121.1,31.1;121.3,31.3" }] } },
          ],
        },
      ],
    },
  });
  // 有地铁的方案优先，即使它更慢一些
  assert.equal(route?.legs?.[0]?.mode, "subway");
  assert.equal(route?.legs?.[0]?.lineName, "地铁14号线(封浜--桂桥路)");
});

test("打车绕行离谱时改成就近下车 + 步行，并说明原因", async () => {
  const origin: LngLat = { lng: 121.484628, lat: 31.238101 };
  const target: LngLat = { lng: 121.490405, lat: 31.239137 };
  const { amap, calls } = fakeAmap({
    planRoute: (params) => {
      if (params.mode === "driving") {
        const isDropOff = distanceMeters(params.destination, target) > 30;
        if (isDropOff) {
          return pathRoute("driving", params.origin, params.destination, {
            distanceMeters: 456,
            durationSeconds: 240,
            costYuan: 14,
          });
        }
        // 复刻外滩的实际返回：直线 561m 却绕了 10km，最后 4.6km 还在滨江绿道上
        return pathRoute("driving", params.origin, params.destination, {
          distanceMeters: 10_181,
          durationSeconds: 3_120,
          costYuan: 31,
          polyline: "121.484628,31.238101;121.493,31.239;121.490405,31.239137",
        });
      }
      return pathRoute(params.mode, params.origin, params.destination, {
        distanceMeters: 173,
        durationSeconds: 120,
      });
    },
  });

  const result = await planTripLegs(amap, plan([stop("a", origin), stop("b", target, "taxi")]));
  const leg = result.days[0]?.legs[0];

  assert.equal(leg?.mode, "taxi");
  assert.deepEqual(
    leg?.segments.map((segment) => segment.mode),
    ["taxi", "walk"],
  );
  assert.equal(leg?.costYuan, 14);
  assert.ok((leg?.distanceMeters ?? 0) < 1_000, "距离应回落到一公里以内");
  assert.match(leg?.note ?? "", /步行/);
  assert.ok(
    calls.some((call) => call.mode === "walking"),
    "应该补一段步行",
  );
});

test("正常距离的打车路线不会被拆成下车 + 步行", async () => {
  const { amap } = fakeAmap({
    planRoute: (params) =>
      pathRoute(params.mode, params.origin, params.destination, {
        distanceMeters: 1_200,
        durationSeconds: 600,
        costYuan: 14,
      }),
  });
  const result = await planTripLegs(amap, plan([stop("a", A), stop("b", B, "taxi")]));
  const leg = result.days[0]?.legs[0];

  assert.deepEqual(
    leg?.segments.map((segment) => segment.mode),
    ["taxi"],
  );
  assert.equal(leg?.note, undefined);
});
