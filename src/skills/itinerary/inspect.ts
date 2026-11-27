import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { suggestStopOrder } from "../../planning/optimize.js";
import type { PlanningRoutes } from "../../planning/route.js";
import type { TripPlanStore } from "../../trip/store.js";
import { jsonResult } from "../../tools/result.js";
import { planTargetSchema, resolvePlanTarget } from "../../tools/plan-target.js";
import { describeSchedule, describeStop } from "../../tools/plan-view.js";

/** 检查方案时间并提供不修改工作区的顺序建议。 */
export function createInspectPlanTool(store: TripPlanStore, planning: PlanningRoutes) {
  return defineTool({
    name: "trip_inspect_plan",
    label: "检查行程和路线顺序",
    description: "检查当前或指定方案的交通时间冲突，并建议可减少折返的景点顺序。顺序为直线距离启发式，采用后需要重新计算路线。",
    parameters: Type.Object({ target: Type.Optional(planTargetSchema) }, { additionalProperties: false }),
    async execute(_id, params, signal) {
      const plan = resolvePlanTarget(store, params.target ?? "current");
      const routes = await planning.routes(plan, signal);
      const view = {
        title: plan.title,
        schedule: describeSchedule(plan, routes.schedule),
        days: plan.days.map(({ stops, ...day }) => ({ ...day, stops: stops.map(describeStop) })),
        suggestedDays: plan.days.map((day) => ({
          label: day.label,
          date: day.date,
          stops: suggestStopOrder(day).flatMap((id) => {
            const stop = day.stops.find((item) => item.id === id);
            return stop ? [{ name: stop.name, time: stop.time, locked: stop.locked }] : [];
          }),
        })),
      };
      return jsonResult({ ...view, planId: plan.id, revision: plan.revision }, view);
    },
  });
}
