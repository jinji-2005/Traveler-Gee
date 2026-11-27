import { Type, type Static } from "typebox";
import type { TripPlanStore } from "../trip/store.js";

/** 模型使用网页当前选中的方案或唯一的完整标题定位方案。 */
export const planTargetSchema = Type.Union([
  Type.Literal("current"),
  Type.Object({ title: Type.String({ minLength: 1, maxLength: 60 }) }, { additionalProperties: false }),
], { description: "current 表示当前选中方案，也可通过完整方案标题定位" });

/** 在会话内解析目标，同名时请用户先选中要操作的方案。 */
export function resolvePlanTarget(store: TripPlanStore, target: Static<typeof planTargetSchema>) {
  if (target === "current") {
    const id = store.getSelectedId();
    const plan = id ? store.get(id) : undefined;
    if (!plan) throw new Error("当前没有选中的行程，请先选择要操作的方案");
    return plan;
  }

  const [plan, duplicate] = store.list().filter((item) => item.title === target.title.trim());
  if (duplicate) throw new Error("有多份同名行程，请让用户在行程栏选中目标，再用 current");
  if (!plan) throw new Error("未找到该标题的行程，请核对方案标题或让用户选中目标方案");
  return plan;
}
