import assert from "node:assert/strict";
import { test } from "node:test";
import { ConfigError, loadAppConfig } from "../src/config.js";

/** 只给 loadAppConfig 传测试环境；.env 仍会加载到 process.env，但读取只认这个对象 */
function env(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    AMAP_KEY: "test-key-0000",
    LLM_BASE_URL: "https://llm.example.com/v1",
    LLM_API_KEY: "test-key",
    LLM_MODEL: "text-model",
    ...extra,
  };
}

test("LLM_INPUT 默认只有 text，可显式开启 image", () => {
  assert.deepEqual(loadAppConfig(env()).llm?.input, ["text"]);
  assert.deepEqual(loadAppConfig(env({ LLM_INPUT: "text,image" })).llm?.input, ["text", "image"]);
  assert.deepEqual(loadAppConfig(env({ LLM_INPUT: " IMAGE , text " })).llm?.input, ["text", "image"]);
});

test("LLM_INPUT 写错时抛出可操作的中文 ConfigError", () => {
  assert.throws(
    () => loadAppConfig(env({ LLM_INPUT: "vision" })),
    (error: unknown) => {
      assert.ok(error instanceof ConfigError);
      assert.match(error.message, /只能写成 text 或 text,image/);
      assert.match(error.message, /LLM_INPUT=text,image/);
      return true;
    },
  );
  assert.throws(() => loadAppConfig(env({ LLM_INPUT: "image" })), /必须包含 text/);
});

test("视觉模型可复用原端点，也可单独指定端点", () => {
  const sameEndpoint = loadAppConfig(env({ LLM_VISION_MODEL: "vision-model" })).llm;
  assert.deepEqual(sameEndpoint?.vision, {
    baseUrl: "https://llm.example.com/v1",
    apiKey: "test-key",
    model: "vision-model",
  });

  const separate = loadAppConfig(
    env({
      LLM_VISION_BASE_URL: "https://vision.example.com/v1/",
      LLM_VISION_API_KEY: "vision-key",
      LLM_VISION_MODEL: "vision-model",
    }),
  ).llm;
  assert.deepEqual(separate?.vision, {
    baseUrl: "https://vision.example.com/v1",
    apiKey: "vision-key",
    model: "vision-model",
  });
});

test("视觉模型配置不完整时给出怎么修的提示", () => {
  assert.throws(
    () => loadAppConfig(env({ LLM_VISION_BASE_URL: "https://vision.example.com/v1" })),
    /缺少 LLM_VISION_MODEL/,
  );
  assert.throws(
    () =>
      loadAppConfig({
        AMAP_KEY: "test-key-0000",
        LLM_VISION_MODEL: "vision-model",
      }),
    /缺少 LLM_BASE_URL/,
  );
});