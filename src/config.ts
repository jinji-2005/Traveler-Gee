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

export interface LlmConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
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
    llm = {
      baseUrl: llmBaseUrl.replace(/\/+$/, ""),
      apiKey,
      model,
      contextWindow: readPositiveInt(env, "LLM_CONTEXT_WINDOW", 128_000),
      maxTokens: readPositiveInt(env, "LLM_MAX_TOKENS", 8_192),
    };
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