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
import { TRIP_SCALE_INSTRUCTIONS } from "../trip/limits.js";
import { detectOutOfScope, OUT_OF_SCOPE_REPLY } from "../utils/scope.js";
import { createModelRuntime, resolveModels } from "./model.js";
import type { ImageContent } from "@earendil-works/pi-ai/compat";
import { TRAVEL_AGENT_SYSTEM_PROMPT } from "./system-prompt.js";

export interface CreateTravelSessionOptions {
  config?: AppConfig;
  providers?: TravelProviders;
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
  /** 带图回合实际使用的模型是否接受 image 输入；Web 层据此拒绝或放行图片 */
  supportsImages: boolean;
  /** 带图回合的模型名，用于给用户的中文报错 */
  imageModelName: string;
  prompt(text: string, signal?: AbortSignal, images?: ImageContent[]): Promise<TravelPromptResult>;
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
  const models = await resolveModels(modelRuntime, config);
  // 带图回合：显式配置了视觉模型就用它，否则用主模型（LLM_INPUT 声明支持图片时）。
  const imageModel = models.vision ?? models.text;
  const supportsImages = imageModel.input.includes("image");
  let activeModel = models.text;

  // 运行期 Agent 只使用本项目的旅行提示词与工具，不加载编码类技能和 AGENTS.md，
  // 保证行为可复现。需要引入 Pi skills 时，把 noSkills 改为 false 即可。
  const systemPrompt = options.systemPrompt ??
    [
      TRAVEL_AGENT_SYSTEM_PROMPT,
      loadSkillInstructions(config.projectRoot),
      TRIP_SCALE_INSTRUCTIONS,
    ].join("\n\n");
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

  const sessionManager = SessionManager.inMemory(config.projectRoot);

  const { session } = await createAgentSession({
    cwd: config.projectRoot,
    modelRuntime,
    model: activeModel,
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
    supportsImages,
    imageModelName: imageModel.name,
    async prompt(text, signal, images) {
      signal?.throwIfAborted();
      // 能力边界的第一道闸：越界问题不发给模型，直接回固定话术。
      // 提示词和工具层还会各自兜一层，这里保证「直接明确拒绝」不依赖模型发挥。
      if (detectOutOfScope(text)) return { refused: OUT_OF_SCOPE_REPLY };
      const wantsImages = Boolean(images?.length);
      if (wantsImages && !supportsImages) {
        throw new Error(
          `当前模型 ${imageModel.name} 不支持图片输入，请在 .env 设置 LLM_INPUT=text,image 并换用支持视觉的模型。`,
        );
      }
      // 带图回合切到视觉模型，文本回合切回主模型；setModel 只影响本会话，不落盘。
      const nextModel = wantsImages ? imageModel : models.text;
      if (nextModel !== activeModel) {
        await session.setModel(nextModel);
        activeModel = nextModel;
      }
      await session.sendCustomMessage({
        customType: "travel_workspace",
        display: false,
        content: buildTravelContext(tripStore.snapshot()),
      }, { deliverAs: "nextTurn" });
      signal?.throwIfAborted();
      await withAmapTurnBudget(config.amap.turnRequestLimit ?? 48, () =>
        session.prompt(text, wantsImages ? { images } : undefined),
      );
      return {};
    },
    dispose: () => session.dispose(),
  };
}