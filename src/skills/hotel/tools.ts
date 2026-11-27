import { defineTool } from "@earendil-works/pi-coding-agent";
import type { PlaceProvider, RouteProvider } from "../../providers/types.js";
import type { TripPlanStore } from "../../trip/store.js";
import { jsonResult } from "../../tools/result.js";
import { hotelSearchSchema, searchHotels } from "./search.js";

/** 搜索并保存酒店候选，按实际样本通勤和地铁距离比较。 */
export function createHotelSearchTool(provider: PlaceProvider & RouteProvider, store: TripPlanStore) {
  return defineTool({
    name: "hotel_search",
    label: "搜索和比较酒店",
    description: "搜索区域或行程附近的酒店，给出可用评分、地铁直线距离及到行程样本景点的路线时间，返回适合讨论的行政区。房价与空房状态未知。",
    parameters: hotelSearchSchema,
    async execute(_id, params) {
      const workspace = store.snapshot();
      const result = await searchHotels(provider, workspace, params);
      store.setHotelCandidates(result.hotels, workspace.revision);
      return jsonResult(result);
    },
  });
}
