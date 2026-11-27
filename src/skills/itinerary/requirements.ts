import { defineTool } from "@earendil-works/pi-coding-agent";
import { tripRequirementsSchema } from "../../trip/requirements.js";
import type { TripPlanStore } from "../../trip/store.js";
import { jsonResult } from "../../tools/result.js";

/** 保存用户已明确给出的旅行需求，缺省字段保持现值。 */
export function createRecordRequirementsTool(store: TripPlanStore) {
  return defineTool({
    name: "trip_record_requirements",
    label: "记录旅行需求",
    description: "记录用户明确给出的新需求或变更，如目的地、日期、人数、预算、兴趣、必去地点和交通住宿偏好。只传确认过的字段。",
    parameters: tripRequirementsSchema,
    async execute(_id, params, signal) {
      signal?.throwIfAborted();
      const result = store.updateWorkspace({ requirements: params }, store.getRevision());
      const summary = { requirements: result.requirements };
      return jsonResult({ ...summary, revision: result.revision }, summary);
    },
  });
}
