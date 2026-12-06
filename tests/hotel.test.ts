import { PlanningRoutes } from "../src/planning/route.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { searchHotels } from "../src/skills/hotel/search.js";
import { TripPlanStore } from "../src/trip/store.js";
import type { PlaceProvider, RouteProvider } from "../src/providers/types.js";

test("酒店候选使用真实样本时长排序，缺失价格与预订状态保持未知", async () => {
  const store = new TripPlanStore();
  store.save({ title: "上海", days: [{ label: "第一天", stops: [
    { name: "外滩", time: "10:00", location: { lng: 121.48, lat: 31.23 } },
  ] }] });
  const byPoi = (id: string, lng: number) => ({
    id, name: id, location: { lng, lat: 31.23 }, district: "黄浦区",
  });
  const provider: PlaceProvider & RouteProvider = {
    async geocode() { return []; }, async regeocode() { return undefined; },
    async poiDetail() { return undefined; },
    async searchText() { return [byPoi("甲酒店", 121.45), byPoi("乙酒店", 121.46)]; },
    async searchAround() { return []; },
    async searchPlace() { return []; },
    async planRoute({ origin, mode }) { return {
      mode, distanceMeters: 2000, durationSeconds: origin.lng === 121.45 ? 600 : 1800, polyline: "",
    }; },
  };
  const { hotels, areas } = await searchHotels(provider, store.snapshot(), { city: "上海" });
  assert.deepEqual(hotels.map((hotel) => hotel.name), ["甲酒店", "乙酒店"]);
  assert.equal(hotels[0]?.price, null);
  assert.equal(hotels[0]?.availability, "unknown");
  assert.equal(areas[0]?.district, "黄浦区");
});

test("选择酒店更新已有住宿停留点，并补充当日出发交通", async () => {
  const store = new TripPlanStore();
  const plan = store.save({ title: "上海", days: [{ label: "第一天", stops: [
    { name: "外滩", time: "10:00", location: { lng: 121.48, lat: 31.23 } },
    { name: "原酒店", time: "20:00", location: { lng: 121.5, lat: 31.23 }, kind: "hotel" },
  ] }] });
  store.setHotelCandidates([{
    id: "hotel-1", name: "新酒店", location: { lng: 121.46, lat: 31.23 },
    district: null, rating: null, address: null, nearestMetro: null, commutes: [],
    price: null, availability: "unknown",
  }], store.getRevision());
  const updated = store.selectHotel("hotel-1", store.getRevision());
  assert.ok(updated);
  assert.equal(updated.id, plan.id);
  assert.equal(updated.days[0]?.stops[1]?.name, "新酒店");
  const planning = new PlanningRoutes({
    async regeocode() { return undefined; },
    async searchAround() { return []; },
    async searchText() { return []; }, async planRoute({ mode, origin, destination }) {
    return { mode, distanceMeters: 1000, durationSeconds: 600,
      polyline: `${origin.lng},${origin.lat};${destination.lng},${destination.lat}` };
  } }, store);
  const routes = await planning.routes(updated);
  assert.equal(routes.days[0]?.hotelAccess?.departure?.polyline, "121.46,31.23;121.48,31.23");
  assert.equal(routes.days[0]?.hotelAccess?.return, undefined);
  assert.equal(routes.days[0]?.legs[0]?.polyline, "121.48,31.23;121.46,31.23");
});
