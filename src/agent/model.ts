import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { AppConfig } from "../config.js";

const PROVIDER_ID = "travel-llm";

/**
 * 构建模型运行时。
 * - 配置了 LLM_BASE_URL：注册一个 OpenAI 兼容供应商，用于课程网关 / 自建代理。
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
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: config.llm.contextWindow,
        maxTokens: config.llm.maxTokens,
      },
    ],
  });
  return runtime;
}

export async function resolveModel(runtime: ModelRuntime, config: AppConfig) {
  if (config.llm) {
    const model = runtime.getModel(PROVIDER_ID, config.llm.model);
    if (model) return model;
  }

  const available = await runtime.getAvailable();
  const fallback = available[0];
  if (!fallback) {
    throw new Error(
      "没有可用模型：请在 .env 中配置 LLM_BASE_URL / LLM_API_KEY / LLM_MODEL，或先运行 `pi` 并通过 /login 登录一个模型提供商。",
    );
  }
  return fallback;
}