import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { suggestStopOrder } from "../../planning/optimize.js";
import type { PlanningRoutes } from "../../planning/route.js";
import type { TripPlanStore } from "../../trip/store.js";
import { jsonResult } from "../../tools/result.js";

/** 检查方案时间并提供不修改工作区的顺序建议。 */
export function createInspectPlanTool(store: TripPlanStore, planning: PlanningRoutes) {
  return defineTool({
    name: "trip_inspect_plan",
    label: "检查行程和路线顺序",
    description: "检查当前或指定方案的交通时间冲突，并建议可减少折返的景点顺序。顺序为直线距离启发式，采用后需要重新计算路线。",
    parameters: Type.Object({ planId: Type.Optional(Type.String()) }),
    async execute(_id, params, signal) {
      const planId = params.planId ?? store.getSelectedId();
      const plan = planId ? store.get(planId) : undefined;
      if (!plan) throw new Error("找不到方案，请先保存行程或指定正确的 planId");
      const routes = await planning.routes(plan, signal);
      return jsonResult({
        planId: plan.id,
        revision: plan.revision,
        schedule: routes.schedule,
        suggestedDays: plan.days.map((day) => ({
          label: day.label,
          stops: suggestStopOrder(day).map((id) => {
            const stop = day.stops.find((item) => item.id === id);
            return { id, name: stop?.name, time: stop?.time, locked: stop?.locked };
          }),
        })),
      });
    },
  });
}
