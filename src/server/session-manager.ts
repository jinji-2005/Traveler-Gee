import { randomUUID } from "node:crypto";
import type { Response } from "express";
import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import { createTravelSession, type TravelSession } from "../agent/session.js";
import { WEB_SURFACE_PROMPT } from "../agent/system-prompt.js";
import type { AppConfig } from "../config.js";
import type { TripStoreEvent } from "../trip/store.js";
import type { TripPlan, TripPlanPatch } from "../trip/types.js";
import { planTripLegs, type PlanLegsResponse } from "../trip/legs.js";
export type { LegSegment, PlanDayLegs, PlanLeg, PlanLegsResponse } from "../trip/legs.js";
import { planDayWeather, type PlanDayWeather } from "../trip/weather.js";
import { buildPlanArchive, type PlanArchive } from "./export-plan.js";
import { createAskUserTool, normalizeAskQuestions, type PendingAsk } from "../tools/ask-user.js";

/** 最多同时保留几个会话；闲置多久回收（会话列表里能回看的窗口） */
const MAX_SESSIONS = 8;
const IDLE_TIMEOUT_MS = 2 * 60 * 60_000;
const REPLAY_LIMIT = 400;
const SWEEP_INTERVAL_MS = 5 * 60_000;

/** 路线结果按 方案 id + revision 缓存，最多保留几份 */
const MAX_LEG_CACHE = 16;

/** 天气卡片按 方案 id + revision + 日期 缓存，预报一天更新几次，半小时后重查 */
const MAX_WEATHER_CACHE = 24;
const WEATHER_TTL_MS = 30 * 60_000;

const TOOL_LABELS: Record<string, string> = {
  amap_geocode: "解析地点",
  amap_regeocode: "反查地址",
  amap_search_poi: "搜索地点",
  amap_search_nearby: "搜索周边",
  amap_poi_detail: "地点详情",
  amap_plan_route: "规划路线",
  amap_weather: "查询天气",
  amap_static_map: "生成地图",
  trip_save_plan: "保存行程",
  trip_render_map: "生成路线图",
  ask_user: "等待确认",
};

/** 本次会话累计消耗的 token，来源是 Pi 会话统计 */
export interface SessionUsage {
  input: number;
  output: number;
  total: number;
}

/** 推给浏览器的 SSE 事件 */
export type ServerEvent =
  | {
      type: "ready";
      sessionId: string;
      busy: boolean;
      plans: TripPlan[];
      selectedPlanId: string | null;
      usage: SessionUsage;
      /** 还没回答的确认卡片，刷新页面时用来恢复 */
      pendingAsk: PendingAsk | null;
    }
  | { type: "status"; busy: boolean; note?: string }
  | { type: "ask"; ask: PendingAsk }
  | { type: "ask_clear" }
  | { type: "assistant_start" }
  | { type: "delta"; text: string }
  | { type: "thinking"; text: string }
  | { type: "tool_start"; toolCallId: string; toolName: string; label: string; detail: string }
  | { type: "tool_end"; toolCallId: string; toolName: string; ok: boolean; durationMs: number }
  | { type: "plan_saved"; plan: TripPlan }
  | { type: "plan_selected"; planId: string }
  | { type: "usage"; usage: SessionUsage }
  | { type: "done" }
  | { type: "error"; message: string };

export class BusyError extends Error {
  constructor() {
    super("上一条消息还在处理中，请稍候");
    this.name = "BusyError";
  }
}

/** 刷新页面后用来恢复对话的纯文本历史 */
export interface ChatHistoryItem {
  role: "user" | "assistant";
  text: string;
}

/** 会话列表里的一条：标题取第一条用户消息，够用来认出是哪次行程 */
export interface SessionSummary {
  id: string;
  title: string;
  /** ISO 时间，前端自己决定怎么显示 */
  lastActive: string;
  busy: boolean;
  turns: number;
  plans: number;
}

/**
 * 一个浏览器会话 = 一个 Pi Agent + 一个行程存储 + 若干条 SSE 连接。
 * 刷新页面会重新连接 SSE，但不新建会话，对话上下文保留。
 */
export class WebSession {
  readonly id = randomUUID();
  readonly travel: TravelSession;
  busy = false;
  lastActive = Date.now();
  /** 还没回答的确认卡片；用户一发消息就清掉 */
  pendingAsk: PendingAsk | null = null;

  private readonly clients = new Set<Response>();
  /** 当前这一轮的事件缓存，供中途刷新页面时补发 */
  private replay: ServerEvent[] = [];
  /** 已同步给 Agent 的方案版本，避免重复注入 */
  private readonly lastSyncedRevision = new Map<string, number>();
  private readonly legCache = new Map<string, PlanLegsResponse>();
  private readonly legInflight = new Map<string, Promise<PlanLegsResponse>>();
  private readonly weatherCache = new Map<string, { at: number; value: PlanDayWeather }>();
  private readonly weatherInflight = new Map<string, Promise<PlanDayWeather>>();
  private readonly exportCache = new Map<string, PlanArchive>();
  private readonly exportInflight = new Map<string, Promise<PlanArchive>>();
  private readonly unsubscribeAgent: () => void;
  private readonly unsubscribeStore: () => void;

  private constructor(travel: TravelSession) {
    this.travel = travel;
    this.unsubscribeAgent = travel.session.subscribe(this.handleAgentEvent);
    this.unsubscribeStore = travel.tripStore.subscribe(this.handleStoreEvent);
  }

  static async create(config: AppConfig): Promise<WebSession> {
    const travel = await createTravelSession({
      config,
      appendSystemPrompt: [WEB_SURFACE_PROMPT],
      extraTools: [createAskUserTool()],
    });
    return new WebSession(travel);
  }

  /** 建立 SSE 连接，先补发当前状态，必要时续传正在进行的一轮 */
  attach(res: Response): void {
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.write(": connected\n\n");

    this.sendTo(res, {
      type: "ready",
      sessionId: this.id,
      busy: this.busy,
      plans: this.travel.tripStore.list(),
      selectedPlanId: this.travel.tripStore.getSelectedId(),
      usage: this.tokenUsage(),
      pendingAsk: this.pendingAsk,
    });
    if (this.busy) {
      for (const event of this.replay) this.sendTo(res, event);
    }

    this.clients.add(res);
    const heartbeat = setInterval(() => res.write(": ping\n\n"), 25_000);
    res.on("close", () => {
      clearInterval(heartbeat);
      this.clients.delete(res);
    });
  }

  hasClients(): boolean {
    return this.clients.size > 0;
  }

  async prompt(text: string): Promise<void> {
    if (this.busy) throw new BusyError();
    this.busy = true;
    this.lastActive = Date.now();
    this.replay = [];
    // 用户一开口，上一张确认卡片就算回答过了
    if (this.pendingAsk) {
      this.pendingAsk = null;
      this.broadcast({ type: "ask_clear" });
    }
    this.broadcast({ type: "status", busy: true });
    try {
      await this.travel.session.prompt(text);
      this.broadcast({ type: "done" });
    } catch (error) {
      this.broadcast({ type: "error", message: error instanceof Error ? error.message : String(error) });
    } finally {
      this.busy = false;
      this.lastActive = Date.now();
      this.broadcast({ type: "usage", usage: this.tokenUsage() });
      this.broadcast({ type: "status", busy: false });
    }
  }

  /** 本次会话累计 token：直接用 Pi 会话统计，避免自己累加漏掉重试与压缩 */
  tokenUsage(): SessionUsage {
    const { tokens } = this.travel.session.getSessionStats();
    return { input: tokens.input, output: tokens.output, total: tokens.total };
  }

  selectPlan(planId: string): boolean {
    return this.travel.tripStore.select(planId);
  }

  /** 用户在网页上编辑方案；运行中拒绝，避免和 Agent 的写入互相覆盖 */
  updatePlan(planId: string, patch: TripPlanPatch): TripPlan {
    if (this.busy) throw new BusyError();
    return this.travel.tripStore.update(planId, patch, "user");
  }

  /** 给「添加地点」用的轻量搜索，只返回少量字段 */
  async searchPlaces(
    query: string,
    city?: string,
  ): Promise<Array<{ name: string; address: string; location: { lng: number; lat: number } }>> {
    const pois = await this.travel.amap.searchText({ keywords: query, city, limit: 6 });
    return pois.map((poi) => ({
      name: poi.name,
      address: poi.address ?? "",
      location: poi.location,
    }));
  }

  /**
   * 点选地点时现查照片：先按坐标周边搜，再退回全国关键字搜；
   * 首选 POI 没有图片时再拉一次详情。找不到地点返回 null。
   */
  async findStopPhoto(
    name: string,
    city: string | undefined,
    location: { lng: number; lat: number } | undefined,
  ): Promise<{ name: string; address: string; photoUrl?: string } | null> {
    const pickBest = <T extends { name: string }>(pois: T[]): T | undefined => {
      const target = name.trim();
      return (
        pois.find((poi) => poi.name === target) ??
        pois.find((poi) => poi.name.includes(target) || target.includes(poi.name)) ??
        pois[0]
      );
    };

    let poi = location
      ? pickBest(
          await this.travel.amap.searchAround({
            location,
            keywords: name,
            radiusMeters: 800,
            limit: 8,
          }),
        )
      : undefined;
    if (!poi) {
      poi = pickBest(await this.travel.amap.searchText({ keywords: name, city, limit: 8 }));
    }
    if (!poi) return null;

    if (!poi.photoUrl) {
      const detail = await this.travel.amap.poiDetail(poi.id);
      if (detail?.photoUrl) poi = detail;
    }

    return { name: poi.name, address: poi.address ?? "", photoUrl: poi.photoUrl };
  }

  /** 从 Pi 会话里抽取纯文本对话，供页面刷新后恢复上下文 */
  history(): ChatHistoryItem[] {
    const items: ChatHistoryItem[] = [];
    for (const message of this.travel.session.messages) {
      if (message.role === "user") {
        const text =
          typeof message.content === "string"
            ? message.content
            : message.content.map((block) => (block.type === "text" ? block.text : "")).join("");
        if (text.trim()) items.push({ role: "user", text });
      } else if (message.role === "assistant") {
        const text = message.content
          .map((block) => (block.type === "text" ? block.text : ""))
          .join("");
        if (text.trim()) items.push({ role: "assistant", text });
      }
    }
    return items;
  }

  /** 会话列表用的概要：拿第一条用户消息当标题，够认出是哪次行程 */
  summary(): SessionSummary {
    const history = this.history();
    const first = history.find((item) => item.role === "user");
    const text = (first?.text ?? "").replace(/\s+/g, " ").trim();
    return {
      id: this.id,
      title: text ? (text.length > 32 ? `${text.slice(0, 32)}…` : text) : "新会话",
      lastActive: new Date(this.lastActive).toISOString(),
      busy: this.busy,
      turns: history.filter((item) => item.role === "user").length,
      plans: this.travel.tripStore.list().length,
    };
  }

  /**
   * 按相邻停靠点规划真实路线，供网页地图画线。
   * 结果按方案 revision 缓存；同一版本并发请求合并成一次计算。
   */
  async planLegs(planId: string): Promise<PlanLegsResponse> {
    const plan = this.travel.tripStore.get(planId);
    if (!plan) throw new Error(`方案 ${planId} 不存在`);

    const key = `${planId}:${plan.revision}`;
    const cached = this.legCache.get(key);
    if (cached) return cached;
    const running = this.legInflight.get(key);
    if (running) return running;

    const task = this.computeLegs(plan, key).finally(() => this.legInflight.delete(key));
    this.legInflight.set(key, task);
    return task;
  }

  private async computeLegs(plan: TripPlan, key: string): Promise<PlanLegsResponse> {
    const response = await planTripLegs(this.travel.amap, plan);
    this.legCache.set(key, response);
    this.pruneLegCache(plan.id, key);
    return response;
  }

  /** 只保留当前方案最新版本的路线，再按总量兜底，避免内存无限涨 */
  private pruneLegCache(planId: string, keepKey: string): void {
    const prefix = `${planId}:`;
    for (const key of [...this.legCache.keys()]) {
      if (key.startsWith(prefix) && key !== keepKey) this.legCache.delete(key);
    }
    while (this.legCache.size > MAX_LEG_CACHE) {
      const oldest = this.legCache.keys().next().value;
      if (!oldest) break;
      this.legCache.delete(oldest);
    }
  }

  /**
   * 地图左上角卡片要的天气：按方案城市和指定日期查高德预报。
   * 同一方案版本 + 日期在半小时内复用结果，避免每次切天数都打高德接口。
   */
  async planWeather(planId: string, date?: string): Promise<PlanDayWeather> {
    const plan = this.travel.tripStore.get(planId);
    if (!plan) throw new Error(`方案 ${planId} 不存在`);

    const key = `${planId}:${plan.revision}:${date ?? "today"}`;
    const cached = this.weatherCache.get(key);
    if (cached && Date.now() - cached.at < WEATHER_TTL_MS) return cached.value;

    const running = this.weatherInflight.get(key);
    if (running) return running;

    const task = planDayWeather(this.travel.amap, plan, date)
      .then((value) => {
        this.weatherCache.set(key, { at: Date.now(), value });
        this.pruneWeatherCache(plan.id, key);
        return value;
      })
      .finally(() => this.weatherInflight.delete(key));
    this.weatherInflight.set(key, task);
    return task;
  }

  private pruneWeatherCache(planId: string, keepKey: string): void {
    const prefix = `${planId}:`;
    for (const key of [...this.weatherCache.keys()]) {
      if (key.startsWith(prefix) && key !== keepKey) this.weatherCache.delete(key);
    }
    while (this.weatherCache.size > MAX_WEATHER_CACHE) {
      const oldest = this.weatherCache.keys().next().value;
      if (!oldest) break;
      this.weatherCache.delete(oldest);
    }
  }

  /**
   * 生成「行程图 + 行程单」压缩包。
   * 复用 planLegs 的路线缓存，按 revision 缓存 zip，避免重复渲染底图。
   */
  async exportPlan(planId: string): Promise<PlanArchive> {
    const plan = this.travel.tripStore.get(planId);
    if (!plan) throw new Error(`方案 ${planId} 不存在`);

    const key = `${planId}:${plan.revision}`;
    const cached = this.exportCache.get(key);
    if (cached) return cached;
    const running = this.exportInflight.get(key);
    if (running) return running;

    const task = (async () => {
      const legs = await this.planLegs(planId);
      const archive = await buildPlanArchive({ plan, legs, amap: this.travel.amap });
      this.exportCache.set(key, archive);
      this.pruneExportCache(planId, key);
      return archive;
    })().finally(() => this.exportInflight.delete(key));

    this.exportInflight.set(key, task);
    return task;
  }

  private pruneExportCache(planId: string, keepKey: string): void {
    const prefix = `${planId}:`;
    for (const key of [...this.exportCache.keys()]) {
      if (key.startsWith(prefix) && key !== keepKey) this.exportCache.delete(key);
    }
    while (this.exportCache.size > MAX_LEG_CACHE) {
      const oldest = this.exportCache.keys().next().value;
      if (!oldest) break;
      this.exportCache.delete(oldest);
    }
  }

  dispose(): void {
    this.unsubscribeAgent();
    this.unsubscribeStore();
    for (const client of this.clients) client.end();
    this.clients.clear();
    this.travel.dispose();
  }

  private readonly handleAgentEvent = (event: AgentSessionEvent): void => {
    this.lastActive = Date.now();
    switch (event.type) {
      case "message_start":
        if (event.message.role === "assistant") {
          this.broadcast({ type: "assistant_start" });
        }
        break;
      case "message_update": {
        const inner = event.assistantMessageEvent;
        if (inner.type === "text_delta") {
          this.broadcast({ type: "delta", text: inner.delta });
        } else if (inner.type === "thinking_delta") {
          this.broadcast({ type: "thinking", text: inner.delta });
        }
        break;
      }
      case "tool_execution_start":
        // ask_user 的参数就是给学生看的选项卡，直接推给浏览器
        if (event.toolName === "ask_user") this.recordAsk(event.args);
        this.broadcast({
          type: "tool_start",
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          label: TOOL_LABELS[event.toolName] ?? event.toolName,
          detail: summarizeToolArgs(event.args),
        });
        break;
      case "tool_execution_end":
        this.broadcast({
          type: "tool_end",
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          ok: !event.isError,
          durationMs: event.durationMs ?? 0,
        });
        break;
      case "auto_retry_start":
        this.broadcast({
          type: "status",
          busy: true,
          note: `模型返回异常，${Math.round(event.delayMs / 1000)} 秒后重试（${event.attempt}/${event.maxAttempts}）`,
        });
        break;
      default:
        break;
    }
  };

  /** 把 ask_user 的参数整形成前端能直接渲染的卡片，并记下「等回答」的状态 */
  private recordAsk(raw: unknown): void {
    const questions = normalizeAskQuestions(raw);
    if (questions.length === 0) return;
    const ask: PendingAsk = { id: randomUUID(), questions, createdAt: Date.now() };
    this.pendingAsk = ask;
    this.broadcast({ type: "ask", ask });
  }

  private readonly handleStoreEvent = (event: TripStoreEvent): void => {
    if (event.type === "plan_selected") {
      this.broadcast({ type: "plan_selected", planId: event.planId });
      return;
    }
    this.broadcast({ type: "plan_saved", plan: event.plan });
    if (event.source === "user") this.syncPlanToAgent(event.plan);
  };

  /**
   * 把用户的手动修改作为一条不显示的 custom message 挂进会话，
   * 下一轮对话时模型就能看到最新版本；不会触发新的一轮推理。
   */
  private syncPlanToAgent(plan: TripPlan): void {
    if (plan.revision <= (this.lastSyncedRevision.get(plan.id) ?? 0)) return;
    this.lastSyncedRevision.set(plan.id, plan.revision);
    void this.travel.session
      .sendCustomMessage(
        {
          customType: "trip_plan_updated",
          content: planSnapshot(plan),
          display: false,
          details: { planId: plan.id, revision: plan.revision },
        },
        { deliverAs: "nextTurn" },
      )
      .catch((error: unknown) => {
        console.error("[web] 同步方案到 Agent 失败：", error);
      });
  }

  private broadcast(event: ServerEvent): void {
    if (this.busy) {
      this.replay.push(event);
      if (this.replay.length > REPLAY_LIMIT) this.replay.shift();
    }
    for (const client of this.clients) this.sendTo(client, event);
  }

  private sendTo(res: Response, event: ServerEvent): void {
    res.write(`data: ${JSON.stringify(event)}\n\n`);
  }
}

/** 按会话 id 管理 WebSession，并回收闲置会话 */
export class SessionManager {
  private readonly sessions = new Map<string, WebSession>();
  private readonly sweeper: NodeJS.Timeout;

  constructor(private readonly config: AppConfig) {
    this.sweeper = setInterval(() => this.sweepIdle(), SWEEP_INTERVAL_MS);
    this.sweeper.unref();
  }

  async create(): Promise<WebSession> {
    if (this.sessions.size >= MAX_SESSIONS) {
      const oldest = [...this.sessions.values()]
        .filter((item) => !item.busy)
        .sort((a, b) => a.lastActive - b.lastActive)[0];
      if (!oldest) throw new BusyError();
      this.remove(oldest.id);
    }
    const session = await WebSession.create(this.config);
    this.sessions.set(session.id, session);
    return session;
  }

  get(sessionId: string): WebSession | undefined {
    return this.sessions.get(sessionId);
  }

  /** 最近活跃的会话排在前面，供前端「会话」列表展示 */
  list(): WebSession[] {
    return [...this.sessions.values()].sort((a, b) => b.lastActive - a.lastActive);
  }

  remove(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    this.sessions.delete(sessionId);
    session.dispose();
  }

  disposeAll(): void {
    clearInterval(this.sweeper);
    for (const session of this.sessions.values()) session.dispose();
    this.sessions.clear();
  }

  private sweepIdle(): void {
    const now = Date.now();
    for (const session of [...this.sessions.values()]) {
      if (session.busy || session.hasClients()) continue;
      if (now - session.lastActive > IDLE_TIMEOUT_MS) this.remove(session.id);
    }
  }
}

/** 把方案压成一段紧凑文本，作为 custom message 注入 Agent 上下文 */
function planSnapshot(plan: TripPlan): string {
  const lines = [
    `用户刚刚在网页上手动修改了方案《${plan.title}》（planId=${plan.id}），这是最新版本。`,
  ];
  if (plan.summary) lines.push(`摘要：${plan.summary}`);
  if (plan.budgetYuan !== undefined) lines.push(`总预算：${plan.budgetYuan} 元`);
  if (plan.city) lines.push(`city=${plan.city}`);

  for (const day of plan.days) {
    lines.push(`${day.label}${day.date ? `（${day.date}）` : ""}：`);
    day.stops.forEach((stop, index) => {
      const bits = [
        `${index + 1}. ${stop.time} ${stop.name}`,
        `@${stop.location.lng.toFixed(4)},${stop.location.lat.toFixed(4)}`,
      ];
      if (index > 0 && stop.arriveBy) bits.push(`arriveBy=${stop.arriveBy}`);
      if (stop.stayMinutes) bits.push(`停留 ${stop.stayMinutes} 分钟`);
      if (stop.note) bits.push(stop.note);
      lines.push(bits.join(" · "));
    });
  }

  lines.push("请以这份最新版为准，不要沿用旧版本；需要调整时用 trip_save_plan 覆盖同一个 planId。");
  return lines.join("\n");
}

/** 从工具参数里挑几个可读字段，避免把整条 polyline 推到前端 */
function summarizeToolArgs(args: unknown): string {
  if (!args || typeof args !== "object") return "";
  const record = args as Record<string, unknown>;
  const keys = [
    "address",
    "city",
    "keywords",
    "category",
    "location",
    "origin",
    "destination",
    "mode",
    "title",
    "radiusMeters",
  ];
  const parts: string[] = [];
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" || typeof value === "number") {
      parts.push(`${key}=${value}`);
    }
  }
  return parts.join(" · ").slice(0, 160);
}