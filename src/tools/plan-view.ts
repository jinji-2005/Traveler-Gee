import type { PlanLegsResponse } from "../trip/routes.js";
import type { TripPlan } from "../trip/types.js";

/** 给模型提供停留信息和保存工具可直接解析的坐标。 */
export function describeStop({ id: _id, location, ...stop }: TripPlan["days"][number]["stops"][number]) {
  return { ...stop, location: `${location.lng},${location.lat}` };
}

/** 将排程里的内部停留点引用转换为地点和计划时刻。 */
export function describeSchedule(plan: TripPlan, schedule?: PlanLegsResponse["schedule"]) {
  if (!schedule) return undefined;
  return {
    status: schedule.status,
    issues: schedule.issues.map(({ stopId: _stopId, ...issue }) => issue),
    days: schedule.days.map(({ label, arrivals }, index) => ({
      label,
      date: plan.days[index]?.date,
      arrivals: arrivals.map(({ stopId, earliestMinute }) => {
        const stop = plan.days[index]?.stops.find((item) => item.id === stopId);
        return { name: stop?.name, time: stop?.time, earliestMinute };
      }),
    })),
  };
}
