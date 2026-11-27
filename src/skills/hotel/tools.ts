import { Type } from "typebox";
import type { PlanningRoutes } from "../../planning/route.js";
import { defineTool } from "@earendil-works/pi-coding-agent";
import type { PlaceProvider, RouteProvider } from "../../providers/types.js";
import type { TripPlanStore } from "../../trip/store.js";
import { jsonResult } from "../../tools/result.js";
import { describeSchedule } from "../../tools/plan-view.js";
import { hotelSearchSchema, searchHotels } from "./search.js";

/** 搜索并保存酒店候选，按实际样本通勤和地铁距离比较。 */
export function createHotelSearchTool(provider: PlaceProvider & RouteProvider, store: TripPlanStore) {
  return defineTool({
    name: "hotel_search",
    label: "搜索和比较酒店",
    description: "搜索区域或行程附近的酒店，给出可用评分、地铁直线距离及到行程样本景点的路线时间，返回适合讨论的行政区。房价与空房状态未知。",
    parameters: hotelSearchSchema,
    async execute(_id, params, signal) {
      const workspace = store.snapshot();
      const result = await searchHotels(provider, workspace, params, signal);
      signal?.throwIfAborted();
      store.setHotelCandidates(result.hotels, workspace.revision);
      return jsonResult(result);
    },
  });
}

/** 写入用户确认的酒店并更新当前方案的交通。 */
export function createHotelSelectTool(store: TripPlanStore, planning: PlanningRoutes) {
  return defineTool({
    name: "hotel_select",
    label: "选择已确认的酒店",
    description: "用户明确确认某个酒店后，传入酒店候选 id，保存选择并更新行程交通。",
    parameters: Type.Object({ hotelId: Type.String({ minLength: 1, maxLength: 200 }) }),
    async execute(_id, { hotelId }, signal) {
      signal?.throwIfAborted();
      const plan = store.selectHotel(hotelId, store.getRevision());
      const routes = plan && await planning.routes(plan, signal);
      const summary = {
        selectedHotel: store.snapshot().selectedHotel,
        routesTruncated: routes?.truncated,
      };
      return jsonResult(
        { ...summary, planId: plan?.id, schedule: routes?.schedule },
        { ...summary, schedule: plan && describeSchedule(plan, routes?.schedule) },
      );
    },
  });
}
