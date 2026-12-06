import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_TURN_REQUEST_LIMIT } from "./trip/limits.js";

/** 仓库根目录。src/ 与编译后的 dist/ 都位于根目录下一层。 */
export const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

export interface AmapConfig {
  key: string;
  baseUrl: string;
  /** 每秒请求数上限，免费个人 Key 默认 3 */
  qps: number;
  timeoutMs: number;
  turnRequestLimit?: number;
}

/** 模型接受的输入类型，与 Pi 的 `ModelInputModality` 保持一致 */
export type LlmInputModality = "text" | "image";

/**
 * 可选的视觉模型端点。
 * 只有当视觉模型和文本模型不是同一套 baseUrl / apiKey 时才需要配置；
 * 同一端点只换模型名时，直接改 LLM_MODEL 并设置 LLM_INPUT=text,image 即可。
 */
export interface LlmVisionConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
}

export interface LlmConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  /** 主模型能接受的输入类型，来自 LLM_INPUT；不含 image 时拒绝携带图片的请求 */
  input: LlmInputModality[];
  /** 单独一套端点的视觉模型；有图回合优先使用它 */
  vision?: LlmVisionConfig;
  contextWindow: number;
  maxTokens: number;
}

export interface WebConfig {
  host: string;
  port: number;
  /** 高德「Web端(JS API)」Key，仅用于浏览器地图；缺省时前端降级为坐标示意图 */
  amapJsKey?: string;
  /** 与 JS API Key 配套的安全密钥 */
  amapJsSecurityCode?: string;
}

export interface AppConfig {
  projectRoot: string;
  /** 静态地图等运行期产物的目录（绝对路径） */
  dataDir: string;
  amap: AmapConfig;
  /** 为空时沿用 Pi 已登录的模型 */
  llm: LlmConfig | null;
  web: WebConfig;
}

function readTrimmed(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const value = env[name]?.trim();
  return value ? value : undefined;
}

function readPositiveInt(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = readTrimmed(env, name);
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    throw new ConfigError(`环境变量 ${name} 必须是正数，当前值：${raw}`);
  }
  return Math.floor(value);
}

function loadDotEnv(): void {
  const envPath = resolve(PROJECT_ROOT, ".env");
  if (!existsSync(envPath)) return;
  process.loadEnvFile(envPath);
}

/**
 * 解析 LLM_INPUT。
 * 默认只有文本；写错时直接报错而不是悄悄退化成文本，
 * 否则用户会以为图片已经发出去了。
 */
function readLlmInput(env: NodeJS.ProcessEnv): LlmInputModality[] {
  const raw = readTrimmed(env, "LLM_INPUT");
  if (!raw) return ["text"];
  const parts = raw.split(",").map((part) => part.trim().toLowerCase()).filter(Boolean);
  const invalid = parts.filter((part) => part !== "text" && part !== "image");
  if (invalid.length > 0) {
    throw new ConfigError(
      `LLM_INPUT 只能写成 text 或 text,image，无法识别：${invalid.join("、")}。` +
        "换用支持视觉的模型时设为 LLM_INPUT=text,image，并确认 LLM_MODEL 也是视觉模型。",
    );
  }
  if (!parts.includes("text")) {
    throw new ConfigError("LLM_INPUT 必须包含 text，例如 LLM_INPUT=text,image。");
  }
  return parts.includes("image") ? ["text", "image"] : ["text"];
}

/**
 * 读取可选的视觉模型端点。
 * 优先级：LLM_VISION_BASE_URL / LLM_VISION_API_KEY 覆盖主端点，缺省时沿用主端点；
 * LLM_VISION_MODEL 是启用开关，只设它就能在同一端点换用视觉模型。
 */
function readVisionConfig(
  env: NodeJS.ProcessEnv,
  base: { baseUrl: string; apiKey: string },
): LlmVisionConfig | undefined {
  const model = readTrimmed(env, "LLM_VISION_MODEL");
  const visionBaseUrl = readTrimmed(env, "LLM_VISION_BASE_URL");
  const visionApiKey = readTrimmed(env, "LLM_VISION_API_KEY");
  if (!model) {
    if (visionBaseUrl || visionApiKey) {
      throw new ConfigError(
        "已设置 LLM_VISION_BASE_URL 或 LLM_VISION_API_KEY，但缺少 LLM_VISION_MODEL。" +
          "请补上视觉模型名，例如 LLM_VISION_MODEL=qwen-vl-max；若视觉模型就在原端点，只填这一项即可。",
      );
    }
    return undefined;
  }
  return {
    baseUrl: (visionBaseUrl ?? base.baseUrl).replace(/\/+$/, ""),
    apiKey: visionApiKey ?? base.apiKey,
    model,
  };
}

/**
 * 读取并校验运行配置。
 * 密钥只从环境变量读取，绝不落盘到代码或文档中。
 */
export function loadAppConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  loadDotEnv();

  const amapKey = readTrimmed(env, "AMAP_KEY");
  if (!amapKey) {
    throw new ConfigError(
      "缺少 AMAP_KEY。请复制 .env.example 为 .env，并填入高德开放平台「Web服务」类型的 Key。",
    );
  }

  const llmBaseUrl = readTrimmed(env, "LLM_BASE_URL");
  let llm: LlmConfig | null = null;
  if (llmBaseUrl) {
    const apiKey = readTrimmed(env, "LLM_API_KEY");
    const model = readTrimmed(env, "LLM_MODEL");
    if (!apiKey || !model) {
      throw new ConfigError("已设置 LLM_BASE_URL，但缺少 LLM_API_KEY 或 LLM_MODEL。");
    }
    const baseUrl = llmBaseUrl.replace(/\/+$/, "");
    llm = {
      baseUrl,
      apiKey,
      model,
      input: readLlmInput(env),
      vision: readVisionConfig(env, { baseUrl, apiKey }),
      contextWindow: readPositiveInt(env, "LLM_CONTEXT_WINDOW", 128_000),
      maxTokens: readPositiveInt(env, "LLM_MAX_TOKENS", 8_192),
    };
  } else if (
    readTrimmed(env, "LLM_VISION_MODEL") ||
    readTrimmed(env, "LLM_VISION_BASE_URL") ||
    readTrimmed(env, "LLM_VISION_API_KEY")
  ) {
    throw new ConfigError(
      "已设置视觉模型（LLM_VISION_*），但缺少 LLM_BASE_URL / LLM_API_KEY / LLM_MODEL。" +
        "视觉模型复用主模型的上下文窗口等参数，请先配好主模型，或直接在 LLM_MODEL 里填视觉模型。",
    );
  }

  return {
    projectRoot: PROJECT_ROOT,
    dataDir: resolve(PROJECT_ROOT, readTrimmed(env, "DATA_DIR") ?? "data"),
    amap: {
      turnRequestLimit: readPositiveInt(env, "AMAP_TURN_REQUEST_LIMIT", DEFAULT_TURN_REQUEST_LIMIT),
      key: amapKey,
      baseUrl: readTrimmed(env, "AMAP_BASE_URL") ?? "https://restapi.amap.com",
      qps: readPositiveInt(env, "AMAP_QPS", 3),
      timeoutMs: readPositiveInt(env, "AMAP_TIMEOUT_MS", 15_000),
    },
    llm,
    web: {
      host: readTrimmed(env, "WEB_HOST") ?? "127.0.0.1",
      port: readPositiveInt(env, "WEB_PORT", 3000),
      amapJsKey: readTrimmed(env, "AMAP_JS_KEY"),
      amapJsSecurityCode: readTrimmed(env, "AMAP_JS_SECURITY_CODE"),
    },
  };
}