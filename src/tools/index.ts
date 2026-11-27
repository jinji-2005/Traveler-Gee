import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { TravelProviders } from "../providers/types.js";
import { createGeocodeTool } from "./geocode.js";
import { createPlanRouteTool } from "./plan-route.js";
import { createPoiDetailTool } from "./poi-detail.js";
import { createRegeocodeTool } from "./regeocode.js";
import { createRouteMapTool } from "./route-map.js";
import { createSearchNearbyTool } from "./search-nearby.js";
import { createSearchPoiTool } from "./search-poi.js";
import { createStaticMapTool } from "./static-map.js";
import { createTripPlanTool } from "./trip-plan.js";
import { createWeatherTool } from "./weather.js";
import type { TripPlanStore } from "../trip/store.js";

export interface AmapToolDeps {
  amap: TravelProviders;
  dataDir: string;
  projectRoot: string;
  tripStore: TripPlanStore;
}

/**
 * 工具注册表：新增工具时在这里挂载，并同步更新 docs/amap-tools.md。
 */
export function createAmapTools(deps: AmapToolDeps): ToolDefinition[] {
  return [
    createGeocodeTool(deps.amap),
    createRegeocodeTool(deps.amap),
    createSearchPoiTool(deps.amap),
    createSearchNearbyTool(deps.amap),
    createPoiDetailTool(deps.amap),
    createPlanRouteTool(deps.amap),
    createWeatherTool(deps.amap),
    createStaticMapTool(deps),
    createTripPlanTool(deps.tripStore),
    createRouteMapTool(deps),
  ];
}