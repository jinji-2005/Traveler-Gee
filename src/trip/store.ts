import { randomUUID } from "node:crypto";
import type { TripDay, TripPlan, TripPlanDraft, TripPlanPatch } from "./types.js";

/** 每个会话最多保留的方案数，超出后淘汰最早创建的 */
const MAX_PLANS_PER_SESSION = 8;

/** 写入来源：Agent 通过 trip_save_plan 写入，或用户在网页上编辑 */
export type PlanSource = "agent" | "user";

export type TripStoreEvent =
  | { type: "plan_saved"; plan: TripPlan; source: PlanSource }
  | { type: "plan_selected"; planId: string };

/**
 * 会话级的行程方案存储。
 *
 * 模型通过 `trip_save_plan` 写入，用户通过网页 PATCH 接口写入；
 * Web 服务层订阅变更后推给浏览器，并把用户的修改同步回 Agent 上下文。
 * 只用内存，不落盘：一个会话一个实例，进程重启即清空。
 */
export class TripPlanStore {
  private readonly plans = new Map<string, TripPlan>();
  private readonly listeners = new Set<(event: TripStoreEvent) => void>();
  private selectedId: string | null = null;

  /** 订阅方案变更，返回取消订阅函数 */
  subscribe(listener: (event: TripStoreEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** 按创建时间升序列出全部方案 */
  list(): TripPlan[] {
    return [...this.plans.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  get(planId: string): TripPlan | undefined {
    return this.plans.get(planId);
  }

  getSelectedId(): string | null {
    return this.selectedId;
  }

  /**
   * 保存一份方案：带 planId 时覆盖更新，否则新建。
   * 新建方案会成为当前选中方案，方便前端直接展示。
   */
  save(draft: TripPlanDraft, planId?: string, source: PlanSource = "agent"): TripPlan {
    const now = new Date().toISOString();
    const existing = planId ? this.plans.get(planId) : undefined;
    if (planId && !existing) {
      throw new Error(`方案 ${planId} 不存在，若要新建请省略 planId`);
    }

    const id = existing?.id ?? randomUUID();
    const plan: TripPlan = {
      id,
      title: draft.title,
      summary: draft.summary,
      budgetYuan: draft.budgetYuan,
      city: draft.city,
      days: buildDays(id, draft.days),
      revision: (existing?.revision ?? 0) + 1,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    this.plans.set(id, plan);
    this.evictOverflow();
    this.emit({ type: "plan_saved", plan, source });

    if (!existing && this.selectedId === null) {
      this.select(id);
    }
    return plan;
  }

  /**
   * 用户编辑：只覆盖传入的字段，保留未传的字段和已有停留点 id。
   * 与 save 分开，是为了让事件带上 source="user"，服务层据此同步给 Agent。
   */
  update(planId: string, patch: TripPlanPatch, source: PlanSource = "user"): TripPlan {
    const existing = this.plans.get(planId);
    if (!existing) throw new Error(`方案 ${planId} 不存在`);

    const now = new Date().toISOString();
    const plan: TripPlan = {
      ...existing,
      title: patch.title ?? existing.title,
      summary: patch.summary === null ? undefined : (patch.summary ?? existing.summary),
      budgetYuan:
        patch.budgetYuan === null ? undefined : (patch.budgetYuan ?? existing.budgetYuan),
      days: patch.days ? buildDays(planId, patch.days, existing) : existing.days,
      revision: existing.revision + 1,
      updatedAt: now,
    };

    this.plans.set(planId, plan);
    this.emit({ type: "plan_saved", plan, source });
    return plan;
  }

  /** 选中方案；方案不存在时返回 false */
  select(planId: string): boolean {
    if (!this.plans.has(planId)) return false;
    if (this.selectedId === planId) return true;
    this.selectedId = planId;
    this.emit({ type: "plan_selected", planId });
    return true;
  }

  clear(): void {
    this.plans.clear();
    this.selectedId = null;
  }

  private evictOverflow(): void {
    const overflow = this.plans.size - MAX_PLANS_PER_SESSION;
    if (overflow <= 0) return;
    for (const plan of this.list().slice(0, overflow)) {
      this.plans.delete(plan.id);
    }
  }

  private emit(event: TripStoreEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch (error) {
        // 单个订阅方（如已断开的 SSE 连接）出错不应影响行程保存
        console.error("[trip-store] 订阅者处理事件失败：", error);
      }
    }
  }
}

/**
 * 把草稿里的天/停留点转成存储对象。
 * 编辑场景下客户端会带回已有 id，保留它们以便前端勾选状态不丢；
 * 新加的点按位置生成 id，冲突时补随机后缀。
 */
function buildDays(
  planId: string,
  days: TripPlanDraft["days"],
  existing?: TripPlan,
): TripDay[] {
  const seen = new Set<string>();

  return days.map((day, dayIndex) => ({
    label: day.label,
    date: day.date,
    stops: day.stops.map((stop, stopIndex) => {
      let id = stop.id && /^[\w:.-]+$/.test(stop.id) ? stop.id : undefined;
      if (!id) {
        id = `${planId}:d${dayIndex}:s${stopIndex}`;
      }
      if (seen.has(id)) {
        id = `${id}-${randomUUID().slice(0, 8)}`;
      }
      seen.add(id);
      return {
        id,
        time: stop.time,
        name: stop.name,
        location: stop.location,
        kind: stop.kind ?? "sight",
        stayMinutes: stop.stayMinutes,
        arriveBy: stop.arriveBy,
        note: stop.note,
      };
    }),
  }));
}