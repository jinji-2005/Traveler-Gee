import { randomUUID } from "node:crypto";
import type { TravelProviders } from "../providers/types.js";
import { registerHotelRoutes } from "./hotels.js";
import { registerPlaceRoutes } from "./place-routes.js";
import { WorkspaceConflictError } from "../trip/store.js";
import { parseWorkspacePatch } from "./workspace-patch.js";
import express, { type Express, type NextFunction, type Request, type Response } from "express";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { loadAppConfig, type AppConfig } from "../config.js";
import { parseLngLat } from "../amap/normalize.js";
import { BusyError, SessionManager } from "./session-manager.js";
import { parsePlanPatch } from "./plan-patch.js";
import { imageSupportError, normalizeImages, readImagePayloads } from "./message-images.js";
import type { ImageContent } from "@earendil-works/pi-ai/compat";
import { composeMessageText, parseMessagePlaces, type MessagePlace } from "./place-message.js";

const MAX_MESSAGE_LENGTH = 4_000;
/**
 * 消息接口要携带 base64 图片，所以单独放宽请求体上限。
 * 4 张 × 5MB 解码后约 26.7MB base64；总量另有 16MB 上限，24mb 足够留出 JSON 结构开销。
 */
const MESSAGE_BODY_LIMIT = "24mb";
const WEATHER_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** Express 5 的路由参数在 strict 模式下是 string | string[] | undefined */
function routeParam(req: Request, name: string): string | undefined {
  const value = req.params[name];
  return typeof value === "string" ? value : undefined;
}

export interface WebApp {
  app: Express;
  manager: SessionManager;
}

/**
 * 组装 Web 服务：每个浏览器会话对应一个 Agent，事件通过 SSE 推送。
 * 只监听本机，密钥不进日志，模型 Key 不下发到浏览器。
 */
export function createWebApp(options: { config: AppConfig; providers?: TravelProviders }): WebApp {
  const { config } = options;
  const manager = new SessionManager(config, options.providers);
  const app = express();

  app.disable("x-powered-by");
  // 只有消息接口需要接收图片；先挂载更宽松的解析器，其他接口仍限制 256kb。
  app.use("/api/sessions/:id/messages", express.json({ limit: MESSAGE_BODY_LIMIT }));
  app.use(express.json({ limit: "256kb" }));

  app.get("/api/health", (_req: Request, res: Response) => {
    res.json({ ok: true, uptimeSeconds: Math.round(process.uptime()) });
  });

  // 浏览器地图所需的 JS API Key 必须下发（这是前端 SDK 的固有用法）；
  // Web 服务 Key 与模型 Key 只留在服务端。
  app.get("/api/config", (_req: Request, res: Response) => {
    const modelName = config.llm?.model ?? "pi-default";
    // 前端只知道「服务端声明能不能收图」，具体判断仍由消息接口按会话模型再做一次。
    // 未配置 LLM 时沿用 Pi 登录模型，能力未知，下发 null 让前端不要拦选图。
    const imageInput = config.llm
      ? config.llm.input.includes("image") || Boolean(config.llm.vision)
      : null;
    res.json({
      hasMap: Boolean(config.web.amapJsKey),
      amapJsKey: config.web.amapJsKey ?? null,
      amapJsSecurityCode: config.web.amapJsSecurityCode ?? null,
      model: modelName,
      imageInput,
      imageInputHint: imageSupportError(modelName),
      dataPrefix: "/data",
    });
  });

  app.get("/api/sessions", (_req: Request, res: Response) => {
    res.json({ sessions: manager.list().map((session) => session.summary()) });
  });

  app.post("/api/sessions", async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const session = await manager.create();
      res.status(201).json({
        sessionId: session.id,
        plans: session.travel.tripStore.list(),
        selectedPlanId: session.travel.tripStore.getSelectedId(),
        usage: session.tokenUsage(),
      });
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/sessions/:id", (req: Request, res: Response) => {
    const sessionId = routeParam(req, "id");
    const session = sessionId ? manager.get(sessionId) : undefined;
    if (!session) {
      res.status(404).json({ error: "会话不存在或已过期" });
      return;
    }
    res.json({
      sessionId: session.id,
      busy: session.busy,
      plans: session.travel.tripStore.list(),
      selectedPlanId: session.travel.tripStore.getSelectedId(),
      history: session.history(),
      usage: session.tokenUsage(),
      pendingAsk: session.pendingAsk,
    });
  });

  app.get("/api/sessions/:id/workspace", (req, res) => {
    const session = manager.get(routeParam(req, "id") ?? "");
    if (!session) {
      res.status(404).json({ error: "会话不存在或已过期" });
      return;
    }
    res.json(session.travel.tripStore.snapshot());
  });

  app.patch("/api/sessions/:id/workspace", (req, res) => {
    const session = manager.get(routeParam(req, "id") ?? "");
    if (!session) {
      res.status(404).json({ error: "会话不存在或已过期" });
      return;
    }
    if (session.busy) {
      res.status(409).json({ error: "上一条消息还在处理中，请稍候" });
      return;
    }
    try {
      const { revision, ...patch } = parseWorkspacePatch(req.body);
      res.json(session.travel.tripStore.updateWorkspace(patch, revision));
    } catch (error) {
      res.status(error instanceof WorkspaceConflictError ? 409 : 400)
        .json({ error: error instanceof Error ? error.message : "旅行状态更新失败" });
    }
  });

  app.get("/api/sessions/:id/events", (req: Request, res: Response) => {
    const sessionId = routeParam(req, "id");
    const session = sessionId ? manager.get(sessionId) : undefined;
    if (!session) {
      res.status(404).json({ error: "会话不存在或已过期，请刷新页面" });
      return;
    }
    res.setTimeout(0);
    session.attach(res);
  });

  app.post("/api/sessions/:id/messages", async (req: Request, res: Response) => {
    const sessionId = routeParam(req, "id");
    const session = sessionId ? manager.get(sessionId) : undefined;
    if (!session) {
      res.status(404).json({ error: "会话不存在或已过期，请刷新页面" });
      return;
    }
    const text = typeof req.body?.text === "string" ? req.body.text.trim() : "";
    let places: MessagePlace[];
    try {
      places = parseMessagePlaces(req.body?.places);
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : "附带地点不合法" });
      return;
    }
    // 允许只发一个选中地点（用户点「+」选了地方就直接发送）
    if (!text && places.length === 0) {
      res.status(400).json({ error: "消息不能为空" });
      return;
    }
    if (text.length > MAX_MESSAGE_LENGTH) {
      res.status(400).json({ error: `消息最长 ${MAX_MESSAGE_LENGTH} 字` });
      return;
    }

    // 先做便宜的体积/格式校验，再判断忙闲，最后才解码图片。
    let payloads: string[];
    try {
      payloads = readImagePayloads(req.body?.images);
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : "图片参数不合法" });
      return;
    }
    if (session.busy) {
      res.status(409).json({ error: "上一条消息还在处理中，请稍候" });
      return;
    }
    // 明确降级：模型不接收图片时绝不把图片塞给模型，以免静默丢失或运行时才报错。
    if (payloads.length > 0 && !session.travel.supportsImages) {
      res.status(400).json({ error: imageSupportError(session.travel.imageModelName) });
      return;
    }

    let images: ImageContent[] | undefined;
    if (payloads.length > 0) {
      try {
        images = await normalizeImages(payloads);
      } catch (error) {
        res.status(400).json({ error: error instanceof Error ? error.message : "图片处理失败" });
        return;
      }
    }

    const turnId = randomUUID();
    res.status(202).json({ accepted: true, turnId });
void session.prompt(composeMessageText(text, places), turnId, images);
  });

  app.post("/api/sessions/:id/messages/abort", (req, res) => {
    const session = manager.get(req.params.id);
    if (!session) {
      res.status(404).json({ error: "会话不存在或已过期" });
      return;
    }
    const turnId: unknown = req.body?.turnId;
    if (typeof turnId !== "string" || !turnId) {
      res.status(400).json({ error: "请提供本轮消息的 turnId" });
      return;
    }
    const accepted = session.interrupt(turnId);
    res.status(accepted ? 202 : 200).json({ accepted });
  });

  app.patch("/api/sessions/:id/plans/:planId", (req: Request, res: Response) => {
    const sessionId = routeParam(req, "id");
    const planId = routeParam(req, "planId");
    const session = sessionId ? manager.get(sessionId) : undefined;
    if (!session) {
      res.status(404).json({ error: "会话不存在或已过期，请刷新页面" });
      return;
    }
    if (!planId) {
      res.status(404).json({ error: "方案不存在" });
      return;
    }

    let patch;
    try {
      patch = parsePlanPatch(req.body);
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : "参数不合法" });
      return;
    }

    try {
      const plan = session.updatePlan(planId, patch);
      res.json({ ok: true, plan });
    } catch (error) {
      if (error instanceof BusyError || error instanceof WorkspaceConflictError) {
        res.status(409).json({ error: error.message });
        return;
      }
      const message = error instanceof Error ? error.message : "保存失败";
      res.status(message.includes("不存在") ? 404 : 400).json({ error: message });
    }
  });

  app.post("/api/sessions/:id/plan-proposals/:proposalId/decision", async (req, res, next) => {
    const session = manager.get(req.params.id);
    if (!session) {
      res.status(404).json({ error: "会话不存在或已过期" });
      return;
    }
    if (session.busy) {
      res.status(409).json({ error: "当前回合还在生成，请稍候" });
      return;
    }
    const action: unknown = req.body?.action;
    if (action !== "apply" && action !== "reject") {
      res.status(400).json({ error: "action 必须为 apply 或 reject" });
      return;
    }
    let plan;
    try {
      const patch = action === "apply" && req.body.patch !== undefined ? parsePlanPatch(req.body.patch) : undefined;
      plan = session.travel.tripStore.decideProposal(req.params.proposalId, action, patch);
    } catch (error) {
      res.status(error instanceof WorkspaceConflictError ? 409 : 400)
        .json({ error: error instanceof Error ? error.message : "处理行程建议失败" });
      return;
    }
    if (plan === undefined) {
      res.status(404).json({ error: "这条行程建议已处理或不存在" });
      return;
    }
    try {
      const routes = plan ? await session.travel.planning.routes(plan) : undefined;
      res.json({ ok: true, plan, schedule: routes?.schedule });
    } catch (error) {
      next(error);
    }
  });

  /** 相邻停靠点的真实路线，前端据此在地图上画步行/驾车折线 */
  app.get(
    "/api/sessions/:id/plans/:planId/legs",
    async (req: Request, res: Response, next: NextFunction) => {
      const sessionId = routeParam(req, "id");
      const planId = routeParam(req, "planId");
      const session = sessionId ? manager.get(sessionId) : undefined;
      if (!session) {
        res.status(404).json({ error: "会话不存在或已过期，请刷新页面" });
        return;
      }
      if (!planId || !session.travel.tripStore.get(planId)) {
        res.status(404).json({ error: "方案不存在" });
        return;
      }
      try {
        res.json(await session.planLegs(planId));
      } catch (error) {
        next(error);
      }
    },
  );

  /** 地图左上角卡片的天气：按方案城市与选中日期查预报，按 revision 缓存半小时 */
  app.get(
    "/api/sessions/:id/plans/:planId/weather",
    async (req: Request, res: Response, next: NextFunction) => {
      const sessionId = routeParam(req, "id");
      const planId = routeParam(req, "planId");
      const session = sessionId ? manager.get(sessionId) : undefined;
      if (!session) {
        res.status(404).json({ error: "会话不存在或已过期，请刷新页面" });
        return;
      }
      const plan = planId ? session.travel.tripStore.get(planId) : undefined;
      if (!plan) {
        res.status(404).json({ error: "方案不存在" });
        return;
      }
      if (!plan.days.some((day) => day.stops.length > 0)) {
        res.status(400).json({ error: "方案还没有停靠点，暂时查不到天气" });
        return;
      }

      const date = typeof req.query.date === "string" ? req.query.date.trim() : "";
      if (date && !WEATHER_DATE_PATTERN.test(date)) {
        res.status(400).json({ error: "date 必须是 YYYY-MM-DD" });
        return;
      }

      try {
        res.json(await session.planWeather(plan.id, date || undefined));
      } catch (error) {
        next(error);
      }
    },
  );

  /** 一键下载：行程图（每天一张 PNG）+ 行程单（Markdown/JSON）压缩包 */
  app.get(
    "/api/sessions/:id/plans/:planId/export",
    async (req: Request, res: Response, next: NextFunction) => {
      const sessionId = routeParam(req, "id");
      const planId = routeParam(req, "planId");
      const session = sessionId ? manager.get(sessionId) : undefined;
      if (!session) {
        res.status(404).json({ error: "会话不存在或已过期，请刷新页面" });
        return;
      }
      if (!planId || !session.travel.tripStore.get(planId)) {
        res.status(404).json({ error: "方案不存在" });
        return;
      }
      try {
        const archive = await session.exportPlan(planId);
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.setHeader(
          "Content-Disposition",
          `attachment; filename*=UTF-8''${encodeURIComponent(archive.filename)}`,
        );
        res.setHeader("Content-Length", String(archive.buffer.length));
        res.end(archive.buffer);
      } catch (error) {
        next(error);
      }
    },
  );

  app.get("/api/sessions/:id/places", async (req: Request, res: Response, next: NextFunction) => {
    const sessionId = routeParam(req, "id");
    const session = sessionId ? manager.get(sessionId) : undefined;
    if (!session) {
      res.status(404).json({ error: "会话不存在或已过期，请刷新页面" });
      return;
    }
    const query = typeof req.query.q === "string" ? req.query.q.trim() : "";
    const city = typeof req.query.city === "string" ? req.query.city.trim() : undefined;
    if (!query) {
      res.status(400).json({ error: "缺少搜索关键词 q" });
      return;
    }
    if (query.length > 50) {
      res.status(400).json({ error: "关键词最长 50 字" });
      return;
    }

    try {
      const items = await session.searchPlaces(query, city || undefined);
      res.json({ items });
    } catch (error) {
      next(error);
    }
  });

  app.get(
    "/api/sessions/:id/stops/photo",
    async (req: Request, res: Response, next: NextFunction) => {
      const sessionId = routeParam(req, "id");
      const session = sessionId ? manager.get(sessionId) : undefined;
      if (!session) {
        res.status(404).json({ error: "会话不存在或已过期，请刷新页面" });
        return;
      }

      const name = typeof req.query.name === "string" ? req.query.name.trim() : "";
      if (!name || name.length > 60) {
        res.status(400).json({ error: "缺少地点名称 name（≤60 字）" });
        return;
      }
      const city = typeof req.query.city === "string" ? req.query.city.trim() : undefined;

      let location: { lng: number; lat: number } | undefined;
      if (typeof req.query.location === "string" && req.query.location) {
        const parsed = parseLngLat(req.query.location);
        if (!parsed) {
          res.status(400).json({ error: "location 必须是「经度,纬度」" });
          return;
        }
        location = parsed;
      }

      try {
        const item = await session.findStopPhoto(name, city || undefined, location);
        if (!item) {
          res.status(404).json({ error: "高德没有找到这个地点" });
          return;
        }
        res.json({ item });
      } catch (error) {
        next(error);
      }
    },
  );

  app.post("/api/sessions/:id/plans/:planId/select", (req: Request, res: Response) => {
    const sessionId = routeParam(req, "id");
    const planId = routeParam(req, "planId");
    const session = sessionId ? manager.get(sessionId) : undefined;
    if (!session) {
      res.status(404).json({ error: "会话不存在或已过期，请刷新页面" });
      return;
    }
    if (session.busy) {
      res.status(409).json({ error: "上一条消息还在处理中，请稍候" });
      return;
    }
    if (!planId || !session.selectPlan(planId)) {
      res.status(404).json({ error: "方案不存在" });
      return;
    }
    res.json({ ok: true });
  });

  app.delete("/api/sessions/:id", (req: Request, res: Response) => {
    const sessionId = routeParam(req, "id");
    if (sessionId) manager.remove(sessionId);
    res.json({ ok: true });
  });

  registerHotelRoutes(app, manager);
  registerPlaceRoutes(app, manager);

  app.use("/api", (_req: Request, res: Response) => {
    res.status(404).json({ error: "接口不存在" });
  });

  app.use("/data", express.static(config.dataDir, { maxAge: "1h" }));
  const publicDir = resolve(config.projectRoot, "public");
  app.use(express.static(publicDir));
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (req.method === "GET" && req.accepts("html")) {
      res.sendFile(resolve(publicDir, "index.html"));
      return;
    }
    next();
  });

  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (error instanceof BusyError) {
      res.status(429).json({ error: error.message });
      return;
    }
    // body-parser 在进入路由前就会拒绝超大请求体，这里翻译成中文提示而不是 500
    if (error instanceof Error && "status" in error && error.status === 413) {
      res.status(400).json({ error: "请求体过大：消息里的图片总量不能超过 16MB，请压缩后再发送" });
      return;
    }
    if (error instanceof SyntaxError && "status" in error && error.status === 400) {
      res.status(400).json({ error: "请求体不是有效的 JSON" });
      return;
    }
    console.error("[web] 请求处理失败：", error);
    res.status(500).json({ error: "服务端处理失败，请查看终端日志" });
  });

  return { app, manager };
}

async function main(): Promise<void> {
  const config = loadAppConfig();
  const port = config.web.port;
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(`WEB_PORT 非法：${port}`);
  }

  const { app, manager } = createWebApp({ config });
  const server = app.listen(port, config.web.host, () => {
    console.log(`奇迹行者 Web 版已启动：http://${config.web.host}:${port}`);
    console.log(`模型：${config.llm?.model ?? "Pi 已登录模型"}｜浏览器地图：${config.web.amapJsKey ? "高德 JS API" : "SVG 示意（未配置 AMAP_JS_KEY）"}`);
  });

  const shutdown = (signal: string) => {
    console.log(`\n收到 ${signal}，正在关闭…`);
    manager.disposeAll();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 3_000).unref();
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}