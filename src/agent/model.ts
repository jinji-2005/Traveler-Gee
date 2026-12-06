import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { Api, Model } from "@earendil-works/pi-ai/compat";
import type { AppConfig } from "../config.js";

const PROVIDER_ID = "travel-llm";
const VISION_PROVIDER_ID = "travel-llm-vision";

/**
 * 构建模型运行时。
 * - 配置了 LLM_BASE_URL：注册一个 OpenAI 兼容供应商，用于课程网关 / 自建代理。
 * - 配置了 LLM_VISION_MODEL 且端点不同：额外注册视觉供应商（同一端点时也单独注册，
 *   以便带图回合按需切换，而不影响文本回合）。
 * - 未配置：沿用 Pi 已有的登录状态（~/.pi/agent/auth.json 或环境变量）。
 */
export async function createModelRuntime(config: AppConfig): Promise<ModelRuntime> {
  const runtime = await ModelRuntime.create();
  if (!config.llm) return runtime;

  runtime.registerProvider(PROVIDER_ID, {
    name: "Travel LLM",
    baseUrl: config.llm.baseUrl,
    apiKey: config.llm.apiKey,
    api: "openai-completions",
    models: [
      {
        id: config.llm.model,
        name: config.llm.model,
        reasoning: false,
        input: config.llm.input,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: config.llm.contextWindow,
        maxTokens: config.llm.maxTokens,
      },
    ],
  });

  const vision = config.llm.vision;
  if (vision) {
    runtime.registerProvider(VISION_PROVIDER_ID, {
      name: "Travel LLM Vision",
      baseUrl: vision.baseUrl,
      apiKey: vision.apiKey,
      api: "openai-completions",
      models: [
        {
          id: vision.model,
          name: vision.model,
          reasoning: false,
          // 用户显式配置为视觉模型，所以这里固定声明支持图片，不跟随 LLM_INPUT。
          input: ["text", "image"],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          contextWindow: config.llm.contextWindow,
          maxTokens: config.llm.maxTokens,
        },
      ],
    });
  }
  return runtime;
}

/** 当前会话可用的模型：文本回合用 text，带图回合优先用 vision */
export interface ResolvedModels {
  text: Model<Api>;
  vision?: Model<Api>;
}

/**
 * 解析配置里的文本与视觉模型。
 * 视觉模型找不到时直接报错，避免带图回合悄悄退回文本模型。
 */
export async function resolveModels(
  runtime: ModelRuntime,
  config: AppConfig,
): Promise<ResolvedModels> {
  if (config.llm) {
    const text = runtime.getModel(PROVIDER_ID, config.llm.model);
    if (!text) throw modelMissingError();
    const vision = config.llm.vision
      ? runtime.getModel(VISION_PROVIDER_ID, config.llm.vision.model)
      : undefined;
    if (config.llm.vision && !vision) {
      throw new Error(
        `没有找到视觉模型 ${config.llm.vision.model}：请检查 LLM_VISION_MODEL 是否与端点提供的模型名一致。`,
      );
    }
    return { text, vision };
  }

  const available = await runtime.getAvailable();
  const fallback = available[0];
  if (!fallback) throw modelMissingError();
  return { text: fallback };
}

function modelMissingError(): Error {
  return new Error(
    "没有可用模型：请在 .env 中配置 LLM_BASE_URL / LLM_API_KEY / LLM_MODEL，或先运行 `pi` 并通过 /login 登录一个模型提供商。",
  );
}