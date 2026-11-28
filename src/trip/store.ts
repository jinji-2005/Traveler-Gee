import type { PlanLegsResponse } from "./routes.js";
import { assertDayTimes, assertLockedStops } from "../planning/validate.js";
import { randomUUID } from "node:crypto";
import type { TripDay, TripPlan, TripPlanDraft, TripPlanPatch, TravelWorkspace, TripRequirements, SavedPlace, HotelCandidate, PlanProposal } from "./types.js";

/** 每个会话最多保留的方案数，超出后淘汰最早创建的 */
const MAX_PLANS_PER_SESSION = 8;

/** 写入来源：Agent 通过 trip_save_plan 写入，或用户在网页上编辑 */
export type PlanSource = "agent" | "user";

export type TripStoreEvent =
  | { type: "plan_saved"; plan: TripPlan; source: PlanSource }
  | { type: "plan_selected"; planId: string }
  | { type: "workspace_updated"; revision: number; changed: Array<keyof TravelWorkspace> };

/** 工作区中没有该住宿候选。 */
export class HotelNotFoundError extends Error {}

/** 客户端提交的旅行状态版本已过期。 */
export class WorkspaceConflictError extends Error {
  constructor() {
    super("旅行状态已更新，请读取最新版本后重试");
  }
}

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
  private revision = 0;
  private requirements: TripRequirements = {};
  private savedPlaces: SavedPlace[] = [];
  private hotelCandidates: HotelCandidate[] = [];
  private selectedHotel: HotelCandidate | null = null;
  private proposal: PlanProposal | null = null;

  /** 酒店选择应用于当前方案，固定酒店停留点保留原样。 */
  selectHotel(hotelId: string, expectedRevision: number): TripPlan | undefined {
    if (expectedRevision !== this.revision) throw new WorkspaceConflictError();
    const hotel = this.hotelCandidates.find((candidate) => candidate.id === hotelId);
    if (!hotel) throw new HotelNotFoundError("酒店候选不存在，请先搜索");
    const active = this.selectedId ? this.plans.get(this.selectedId) : undefined;
    if (this.selectedHotel?.id === hotelId && (!active || active.hotel?.id === hotelId)) return active;
    this.selectedHotel = hotel;
    if (!active) {
      this.touch(["selectedHotel"]);
      return undefined;
    }
    const plan: TripPlan = {
      ...active,
      hotel,
      days: active.days.map((day) => ({
        ...day,
        stops: day.stops.map((stop) => stop.kind === "hotel" && !stop.locked
          ? { ...stop, name: hotel.name, location: hotel.location, address: hotel.address ?? undefined, note: undefined }
          : stop),
      })),
      routes: undefined,
      revision: active.revision + 1,
      updatedAt: new Date().toISOString(),
    };
    this.plans.set(plan.id, plan);
    this.touch(["selectedHotel", "plans"]);
    this.emit({ type: "plan_saved", plan, source: "user" });
    return plan;
  }

  /** 写入与当前行程版本匹配的酒店候选。 */
  setHotelCandidates(hotels: HotelCandidate[], expectedRevision: number): void {
    if (expectedRevision !== this.revision) throw new WorkspaceConflictError();
    this.hotelCandidates = structuredClone(hotels);
    this.touch(["hotelCandidates"]);
  }

  /** 返回快照的当前版本。 */
  getRevision(): number {
    return this.revision;
  }

  /** 读取隔离的快照，以免调用方绕过版本检查修改状态。 */
  snapshot(): TravelWorkspace {
    return structuredClone({
      revision: this.revision,
      requirements: this.requirements,
      plans: this.list(),
      activePlanId: this.selectedId,
      planProposal: this.proposal,
      savedPlaces: this.savedPlaces,
      hotelCandidates: this.hotelCandidates,
      selectedHotel: this.selectedHotel,
    });
  }

  /** 更新需求与收藏，未提供的状态保留。 */
  updateWorkspace(patch: { requirements?: TripRequirements; savedPlaces?: SavedPlace[] },
    expectedRevision: number,
  ): TravelWorkspace {
    if (expectedRevision !== this.revision) throw new WorkspaceConflictError();
    const changed: Array<keyof TravelWorkspace> = [];
    if (patch.requirements) {
      const next = { ...this.requirements, ...patch.requirements };
      for (const date of [next.startDate, next.endDate]) {
        if (date === undefined) continue;
        const parsed = new Date(date + "T00:00:00Z");
        if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
          throw new Error("旅行日期无效，请使用有效的 YYYY-MM-DD");
        }
      }
      if (next.startDate && next.endDate && next.startDate > next.endDate) {
        throw new Error("旅行结束日期应晚于或等于开始日期");
      }
      this.requirements = structuredClone(next);
      changed.push("requirements");
    }
    if (patch.savedPlaces) {
      this.savedPlaces = structuredClone(patch.savedPlaces);
      changed.push("savedPlaces");
    }
    if (changed.length) this.touch(changed);
    return this.snapshot();
  }

  private touch(changed: Array<keyof TravelWorkspace>): void {
    this.revision += 1;
    this.emit({ type: "workspace_updated", revision: this.revision, changed });
  }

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
    return this.prepareSave(draft, planId).commit(undefined, source);
  }

  /** 先生成经校验的方案，供异步核验成功后一次性提交。 */
  prepareSave(draft: TripPlanDraft, planId?: string) {
    const now = new Date().toISOString();
    const existing = planId ? this.plans.get(planId) : undefined;
    if (planId && !existing) {
      throw new Error(`方案 ${planId} 不存在，若要新建请省略 planId`);
    }

    const id = existing?.id ?? randomUUID();
    const citycode = draft.city ?? draft.citycode ?? existing?.city ?? existing?.citycode;
    const plan: TripPlan = {
      id,
      citycode,
      transportMode: draft.transportMode ?? existing?.transportMode,
      hotel: existing?.hotel ?? (!this.selectedId ? this.selectedHotel ?? undefined : undefined),
      title: draft.title,
      summary: draft.summary,
      budgetYuan: draft.budgetYuan,
      city: citycode,
      days: buildDays(id, draft.days, existing),
      revision: (existing?.revision ?? 0) + 1,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    return {
      plan,
      commit: (routes?: PlanLegsResponse, source: PlanSource = "agent"): TripPlan => {
        if (this.plans.get(id)?.revision !== existing?.revision) throw new WorkspaceConflictError();
        const saved = routes ? { ...plan, routes } : plan;
        this.plans.set(id, saved);
        this.evictOverflow();
        const select = this.selectedId === null || !this.plans.has(this.selectedId);
        if (select) this.selectedId = id;
        this.revision += 1;
        this.emit({ type: "plan_saved", plan: saved, source });
        if (select) this.emit({ type: "plan_selected", planId: id });
        return saved;
      },
    };
  }

  /**
   * 用户编辑：只覆盖传入的字段，保留未传的字段和已有停留点 id。
   * 与 save 分开，是为了让事件带上 source="user"，服务层据此同步给 Agent。
   */
  update(planId: string, patch: TripPlanPatch, source: PlanSource = "user"): TripPlan {
    const plan = this.previewUpdate(planId, patch);
    this.plans.set(planId, plan);
    this.revision += 1;
    this.emit({ type: "plan_saved", plan, source });
    return plan;
  }

  /** 预览版本更新，复用编辑校验且不写入行程。 */
  previewUpdate(planId: string, patch: TripPlanPatch): TripPlan {
    const existing = this.plans.get(planId);
    if (!existing) throw new Error(`方案 ${planId} 不存在`);
    if (patch.revision !== undefined && patch.revision !== existing.revision) throw new WorkspaceConflictError();

    const citycode = patch.city ?? patch.citycode ?? existing.city ?? existing.citycode;
    return {
      ...existing,
      city: citycode,
      citycode,
      transportMode: patch.transportMode ?? existing.transportMode,
      title: patch.title ?? existing.title,
      summary: patch.summary === null ? undefined : (patch.summary ?? existing.summary),
      budgetYuan:
        patch.budgetYuan === null ? undefined : (patch.budgetYuan ?? existing.budgetYuan),
      days: patch.days ? buildDays(planId, patch.days, existing) : existing.days,
      routes: undefined,
      revision: existing.revision + 1,
      updatedAt: new Date().toISOString(),
    };
  }

  /** 读取当前等待确认的建议。 */
  getProposal(): PlanProposal | null {
    return this.proposal;
  }

  /** 只有基于当前已选版本的调整可以进入待确认状态。 */
  stageProposal(proposal: PlanProposal): void {
    if (this.selectedId !== proposal.plan.id ||
        this.plans.get(proposal.plan.id)?.revision !== proposal.baseRevision) throw new WorkspaceConflictError();
    this.proposal = proposal;
    this.touch(["planProposal"]);
  }

  /** 用户可拒绝建议，或用可选的编辑内容覆盖建议后应用。 */
  decideProposal(id: string, action: "apply" | "reject", edits?: TripPlanPatch): TripPlan | null | undefined {
    const proposal = this.proposal;
    if (proposal?.id !== id) return undefined;
    if (action === "apply" && this.selectedId !== proposal.plan.id) throw new WorkspaceConflictError();
    const plan = action === "apply"
      ? this.update(proposal.plan.id, { ...proposal.plan, ...edits, revision: proposal.baseRevision }, "user")
      : null;
    this.proposal = null;
    this.touch(["planProposal"]);
    return plan;
  }

  /** 写入派生路线。较早版本的异步结果不能覆盖新编辑。 */
  setRoutes(routes: PlanLegsResponse): void {
    const plan = this.plans.get(routes.planId);
    if (!plan || plan.revision !== routes.revision) return;
    this.plans.set(plan.id, { ...plan, routes });
    this.touch(["plans"]);
  }

  /** 选中方案；方案不存在时返回 false */
  select(planId: string): boolean {
    if (!this.plans.has(planId)) return false;
    if (this.selectedId === planId) return true;
    this.selectedId = planId;
    this.revision += 1;
    this.emit({ type: "plan_selected", planId });
    return true;
  }

  clear(): void {
    this.plans.clear();
    this.selectedId = null;
    this.requirements = {};
    this.savedPlaces = [];
    this.hotelCandidates = [];
    this.selectedHotel = null;
    this.proposal = null;
    this.touch(["plans", "activePlanId", "requirements", "savedPlaces", "hotelCandidates", "selectedHotel", "planProposal"]);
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

  const previousStops = existing?.days.flatMap((day) => day.stops) ?? [];
  const reserved = new Set(previousStops.map((stop) => stop.id));
  const locked = new Set(previousStops.filter((stop) => stop.locked).map((stop) => stop.id));
  const result = days.map((day, dayIndex) => ({
    label: day.label,
    date: day.date,
    stops: day.stops.map((stop, stopIndex) => {
      let id = stop.id && /^[\w:.-]+$/.test(stop.id) ? stop.id : undefined;
      if (!id) {
        id = `${planId}:d${dayIndex}:s${stopIndex}`;
      }
      if (seen.has(id) || (!stop.id && reserved.has(id))) {
        id = `${id}-${randomUUID().slice(0, 8)}`;
      }
      seen.add(id);
      return {
        id,
        time: stop.time,
        name: stop.name,
        location: stop.location,
        address: stop.address,
        kind: stop.kind ?? "sight",
        stayMinutes: stop.stayMinutes,
        locked: stop.locked ?? (locked.has(id) || undefined),
        arriveBy: stop.arriveBy,
        note: stop.note,
      };
    }),
  }));
  assertDayTimes(result);
  assertLockedStops(result, existing);
  return result;
}
