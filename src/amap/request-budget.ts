import { AsyncLocalStorage } from "node:async_hooks";

const budget = new AsyncLocalStorage<{ remaining: number }>();

/** 为一个 Agent 回合的高德请求设置独立额度。 */
export function withAmapTurnBudget<T>(limit: number, run: () => T): T {
  return budget.run({ remaining: limit }, run);
}

/** 发出一次请求（含重试）前扣除额度，无回合上下文时允许执行。 */
export function takeAmapRequest(): boolean {
  const turn = budget.getStore();
  if (!turn) return true;
  if (turn.remaining <= 0) return false;
  turn.remaining -= 1;
  return true;
}
