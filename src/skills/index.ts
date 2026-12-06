import { createRecordRequirementsTool } from "./itinerary/requirements.js";
import { createFoodSearchTool } from "./dining/search.js";
import { createHotelSearchTool, createHotelSelectTool } from "./hotel/tools.js";
import { createInspectPlanTool } from "./itinerary/inspect.js";
import type { PlanningRoutes } from "../planning/route.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { TravelProviders } from "../providers/types.js";
import { createGeocodeTool } from "../tools/geocode.js";
import { createPlanRouteTool } from "../tools/plan-route.js";
import { createPoiDetailTool } from "../tools/poi-detail.js";
import { createRegeocodeTool } from "../tools/regeocode.js";
import { createRouteMapTool } from "../tools/route-map.js";
import { createSearchNearbyTool } from "../tools/search-nearby.js";
import { createSearchPlaceTool } from "../tools/search-place.js";
import { createSearchPoiTool } from "../tools/search-poi.js";
import { createStaticMapTool } from "../tools/static-map.js";
import { createTripPlanTool } from "../tools/trip-plan.js";
import { createWeatherTool } from "../tools/weather.js";
import type { TripPlanStore } from "../trip/store.js";

export interface AmapToolDeps {
  amap: TravelProviders;
  dataDir: string;
  projectRoot: string;
  tripStore: TripPlanStore;
  planning?: PlanningRoutes;
  requirePlanApproval?: boolean;
}

/**
 * 工具注册表：新增工具时在这里挂载，并同步更新 docs/amap-tools.md。
 */
export function createTravelTools(deps: AmapToolDeps): ToolDefinition[] {
  const destination = [
    createGeocodeTool(deps.amap),
    createRegeocodeTool(deps.amap),
    createSearchPlaceTool(deps.amap),
    createSearchPoiTool(deps.amap),
    createSearchNearbyTool(deps.amap),
    createPoiDetailTool(deps.amap),
  ];
  const transportation = [
    createPlanRouteTool(deps.amap),
    createStaticMapTool(deps),
    createRouteMapTool(deps),
  ];
  const dining = [createFoodSearchTool(deps.amap)];
  return [
    ...destination,
    ...dining,
    createHotelSearchTool(deps.amap, deps.tripStore),
    ...transportation,
    createTripPlanTool(deps.tripStore, deps.planning, deps.requirePlanApproval),
    createRecordRequirementsTool(deps.tripStore),
    ...(deps.planning ? [
      createInspectPlanTool(deps.tripStore, deps.planning),
      createHotelSelectTool(deps.tripStore, deps.planning),
    ] : []),
    createWeatherTool(deps.amap),
  ];
}

const SKILLS = ["itinerary", "destination", "transportation", "hotel", "dining", "weather"];

/** 静态加载随项目发布的旅行技能说明。 */
export function loadSkillInstructions(projectRoot: string): string {
  return SKILLS.map((skill) =>
    readFileSync(join(projectRoot, "src", "skills", skill, "SKILL.md"), "utf8").trim(),
  ).join("\n\n");
}
