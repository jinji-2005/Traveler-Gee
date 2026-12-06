import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import sharp from "sharp";
import { PROJECT_ROOT, type AppConfig, type LlmConfig } from "../src/config.js";
import {
  ImageInputError,
  MAX_IMAGE_BYTES,
  MAX_IMAGES_PER_TURN,
  normalizeImages,
  readImagePayloads,
} from "../src/server/message-images.js";
import { createWebApp } from "../src/server/index.js";

async function startServer(llm: Partial<LlmConfig> = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), "travel-images-"));
  const config: AppConfig = {
    projectRoot: PROJECT_ROOT,
    dataDir,
    amap: { key: "test-key-0000", baseUrl: "https://restapi.amap.com", qps: 3, timeoutMs: 5_000 },
    llm: {
      baseUrl: "http://127.0.0.1:9/v1",
      apiKey: "test-key",
      model: "test-model",
      input: ["text"],
      contextWindow: 8_192,
      maxTokens: 1_024,
      ...llm,
    },
    web: { host: "127.0.0.1", port: 0 },
  };

  const { app, manager } = createWebApp({ config });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  return {
    base: `http://127.0.0.1:${port}`,
    manager,
    config,
    close: () => {
      manager.disposeAll();
      server.close();
    },
  };
}

/** 真图片，避免用假字节测试转码分支 */
async function makePng(width = 8, height = 8): Promise<Buffer> {
  return sharp({
    create: { width, height, channels: 3, background: { r: 200, g: 120, b: 40 } },
  })
    .png()
    .toBuffer();
}

function dataUrl(buffer: Buffer, mime = "image/png"): string {
  return `data:${mime};base64,${buffer.toString("base64")}`;
}

function postMessage(base: string, sessionId: string, body: object): Promise<Response> {
  return fetch(`${base}/api/sessions/${sessionId}/messages`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

test("图片参数：数量、类型、体积与编码都会被拒绝", async () => {
  assert.deepEqual(readImagePayloads(undefined), []);
  assert.deepEqual(readImagePayloads([]), []);

  assert.throws(() => readImagePayloads("not-an-array"), (error: unknown) => {
    assert.ok(error instanceof ImageInputError);
    assert.match(error.message, /图片数组/);
    return true;
  });

  const png = await makePng(2, 2);
  const good = dataUrl(png);
  assert.throws(
    () => readImagePayloads(Array.from({ length: MAX_IMAGES_PER_TURN + 1 }, () => good)),
    /最多 4 张图片/,
  );

  assert.throws(() => readImagePayloads([dataUrl(png, "image/gif")]), /只支持 PNG、JPEG、WebP/);
  assert.throws(() => readImagePayloads(["not base64 !!"]), /不是有效的 base64/);
  await assert.rejects(
    normalizeImages([Buffer.from("not an image").toString("base64")]),
    /无法解析/,
  );

  const huge = Buffer.alloc(MAX_IMAGE_BYTES + 1, 0);
  await assert.rejects(normalizeImages([huge.toString("base64")]), /超过 5MB/);

  // 单张都合法，但 4 张合起来超过 16MB 的总量上限
  const each = Buffer.alloc(4.2 * 1024 * 1024, 0).toString("base64");
  await assert.rejects(normalizeImages([each, each, each, each]), /总大小超过 16MB/);
});

test("图片转码：长边收进 1568px 并统一成 JPEG", async () => {
  const png = await makePng(2_000, 1_000);
  const contents = await normalizeImages(readImagePayloads([dataUrl(png)]));
  assert.equal(contents.length, 1);
  const image = contents[0];
  assert.ok(image);
  assert.equal(image.type, "image");
  assert.equal(image.mimeType, "image/jpeg");

  const meta = await sharp(Buffer.from(image.data, "base64")).metadata();
  assert.equal(meta.format, "jpeg");
  assert.equal(meta.width, 1568);
  assert.equal(meta.height, 784);
});

test("带图但模型不支持视觉：返回中文 400，且不把请求交给 agent", async () => {
  const server = await startServer({ input: ["text"] });
  try {
    const created = (await (await fetch(`${server.base}/api/sessions`, { method: "POST" })).json()) as {
      sessionId: string;
    };
    const session = server.manager.get(created.sessionId);
    assert.ok(session);

    const config = (await (await fetch(`${server.base}/api/config`)).json()) as {
      imageInput: boolean;
      imageInputHint: string;
    };
    assert.equal(config.imageInput, false);
    assert.match(config.imageInputHint, /不支持图片输入/);

    const png = dataUrl(await makePng());
    const rejected = await postMessage(server.base, created.sessionId, { text: "看看这张图", images: [png] });
    assert.equal(rejected.status, 400);
    const body = (await rejected.json()) as { error: string };
    assert.match(body.error, /当前模型 test-model 不支持图片输入/);
    assert.match(body.error, /LLM_INPUT=text,image/);
    assert.equal(session.busy, false);
    assert.equal(session.travel.session.messages.length, 0);

    // 格式与张数错误在模型能力判断之前就该被挡住
    const gif = await postMessage(server.base, created.sessionId, {
      text: "动图",
      images: [dataUrl(await makePng(), "image/gif")],
    });
    assert.equal(gif.status, 400);
    assert.match(((await gif.json()) as { error: string }).error, /只支持 PNG、JPEG、WebP/);

    const tooMany = await postMessage(server.base, created.sessionId, {
      text: "太多",
      images: Array.from({ length: MAX_IMAGES_PER_TURN + 1 }, () => png),
    });
    assert.equal(tooMany.status, 400);
    assert.match(((await tooMany.json()) as { error: string }).error, /最多 4 张图片/);
  } finally {
    server.close();
  }
});

test("模型支持视觉时把图片以 ImageContent 数组交给 agent，无图时保持原路径", async () => {
  const server = await startServer({ input: ["text", "image"] });
  try {
    const session = await server.manager.create();
    const calls: Array<{ text: string; images?: Array<{ type: string; data: string; mimeType: string }> }> = [];
    session.travel.prompt = async (text, _signal, images) => {
      calls.push({ text, images });
      return {};
    };

    const png = dataUrl(await makePng(32, 16));
    const accepted = await postMessage(server.base, session.id, { text: "按这张图安排路线", images: [png] });
    assert.equal(accepted.status, 202);
    await new Promise((resolve) => setTimeout(resolve, 20));

    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.text, "按这张图安排路线");
    const images = calls[0]?.images;
    assert.ok(images, "应把图片交给 agent");
    assert.equal(images.length, 1);
    assert.equal(images[0]?.type, "image");
    assert.equal(images[0]?.mimeType, "image/jpeg");
    const meta = await sharp(Buffer.from(images[0]?.data ?? "", "base64")).metadata();
    assert.equal(meta.format, "jpeg");

    const plain = await postMessage(server.base, session.id, { text: "再规划一条地铁线路" });
    assert.equal(plain.status, 202);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(calls.length, 2);
    assert.equal(calls[1]?.images, undefined);
  } finally {
    server.close();
  }
});