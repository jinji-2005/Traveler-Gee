import { withAmapTurnBudget } from "../amap/request-budget.js";
import { PlanningRoutes } from "../planning/route.js";
import { buildTravelContext } from "./context.js";
import {
  createAgentSession,
  DefaultResourceLoader,
  getAgentDir,
  SessionManager,
  type AgentSession,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { createTravelProviders } from "../providers/index.js";
import type { TravelProviders } from "../providers/types.js";
import { loadAppConfig, type AppConfig } from "../config.js";
import { createTravelTools, loadSkillInstructions } from "../skills/index.js";
import { TripPlanStore } from "../trip/store.js";
import { detectOutOfScope, OUT_OF_SCOPE_REPLY } from "../utils/scope.js";
import { createModelRuntime, resolveModel } from "./model.js";
import { TRAVEL_AGENT_SYSTEM_PROMPT } from "./system-prompt.js";

export interface CreateTravelSessionOptions {
  config?: AppConfig;
  providers?: TravelProviders;
  /** 是否把会话持久化到 Pi 的 session 目录，默认内存态 */
  persistSession?: boolean;
  /** 覆盖系统提示词，仅供实验对比使用 */
  systemPrompt?: string;
  /** 追加在系统提示词之后的段落，Web 服务层用它注入网页端输出约定 */
  appendSystemPrompt?: string[];
  /** 复用外部行程存储（Web 服务层需要订阅变更），默认内部新建 */
  tripStore?: TripPlanStore;
  requirePlanApproval?: boolean;
  /** 额外挂载的工具，Web 服务层用它注入网页专用的 ask_user */
  extraTools?: ToolDefinition[];
}

/** 一次用户提问的结果；refused 有值时说明被能力边界拦下，没有走模型 */
export interface TravelPromptResult {
  refused?: string;
}

export interface TravelSession {
  session: AgentSession;
  config: AppConfig;
  amap: TravelProviders;
  tools: ToolDefinition[];
  tripStore: TripPlanStore;
  planning: PlanningRoutes;
  prompt(text: string, signal?: AbortSignal): Promise<TravelPromptResult>;
  dispose(): void;
}

/**
 * 组装完整的出行 Agent：
 * 配置 → 高德客户端 → 工具集 → 模型运行时 → Pi 会话。
 *
 * 后续接 Web 服务时，直接复用这个工厂，每个用户会话创建一个实例。
 */
export async function createTravelSession(
  options: CreateTravelSessionOptions = {},
): Promise<TravelSession> {
  const config = options.config ?? loadAppConfig();
  const tripStore = options.tripStore ?? new TripPlanStore();

  const amap = options.providers ?? createTravelProviders(config);

  const planning = new PlanningRoutes(amap, tripStore);
  const tools = createTravelTools({
    amap,
    dataDir: config.dataDir,
    projectRoot: config.projectRoot,
    tripStore,
    planning,
    requirePlanApproval: options.requirePlanApproval,
  });
  if (options.extraTools?.length) tools.push(...options.extraTools);

  const modelRuntime = await createModelRuntime(config);
  const model = await resolveModel(modelRuntime, config);

  // 运行期 Agent 只使用本项目的旅行提示词与工具，不加载编码类技能和 AGENTS.md，
  // 保证行为可复现。需要引入 Pi skills 时，把 noSkills 改为 false 即可。
  const systemPrompt = options.systemPrompt ??
    [TRAVEL_AGENT_SYSTEM_PROMPT, loadSkillInstructions(config.projectRoot)].join("\n\n");
  const resourceLoader = new DefaultResourceLoader({
    cwd: config.projectRoot,
    agentDir: getAgentDir(),
    noExtensions: true,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
    systemPromptOverride: () => systemPrompt,
    appendSystemPromptOverride: () => options.appendSystemPrompt ?? [],
  });
  await resourceLoader.reload();

  const sessionManager = options.persistSession
    ? SessionManager.create(config.projectRoot)
    : SessionManager.inMemory(config.projectRoot);

  const { session } = await createAgentSession({
    cwd: config.projectRoot,
    modelRuntime,
    model,
    thinkingLevel: "medium",
    noTools: "builtin",
    customTools: tools,
    resourceLoader,
    sessionManager,
  });

  return {
    session,
    config,
    amap,
    tools,
    tripStore,
    planning,
    async prompt(text, signal) {
      signal?.throwIfAborted();
      // 能力边界的第一道闸：越界问题不发给模型，直接回固定话术。
      // 提示词和工具层还会各自兜一层，这里保证「直接明确拒绝」不依赖模型发挥。
      if (detectOutOfScope(text)) return { refused: OUT_OF_SCOPE_REPLY };
      await session.sendCustomMessage({
        customType: "travel_workspace",
        display: false,
        content: buildTravelContext(tripStore.snapshot()),
      }, { deliverAs: "nextTurn" });
      signal?.throwIfAborted();
      await withAmapTurnBudget(config.amap.turnRequestLimit ?? 48, () => session.prompt(text));
      return {};
    },
    dispose: () => session.dispose(),
  };
}