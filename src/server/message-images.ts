import sharp from "sharp";
import type { ImageContent } from "@earendil-works/pi-ai/compat";

/** 单张图片解码后的最大字节数 */
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
/** 每轮最多几张图片 */
export const MAX_IMAGES_PER_TURN = 4;
/** 每轮所有图片解码后的总字节上限；base64 会膨胀约 1/3，请求体上限要按它留余量 */
export const MAX_TOTAL_IMAGE_BYTES = 16 * 1024 * 1024;

/**
 * 视觉模型对长边输入很敏感：超过 1568px 既贵又慢，收益也有限。
 * Pi SDK 内置的图片处理同样把长边收在这个量级（见 image-resize 默认值），
 * 这里保持一致，避免同一张图在两层被反复缩放。
 */
const MAX_IMAGE_EDGE = 1568;
const JPEG_QUALITY = 85;

const ALLOWED_FORMATS = new Set(["png", "jpeg", "webp"]);
const ALLOWED_MIME = new Set(["image/png", "image/jpeg", "image/webp"]);
const BASE64_PATTERN = /^[A-Za-z0-9+/=\s]+$/;
const DATA_URL_PATTERN = /^data:([^;,]*)(;base64)?,(.*)$/s;
/** 超过这个长度的 base64 一定超过单张上限，先拒绝可以省掉一次解码 */
const MAX_BASE64_LENGTH = Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 4;

/** 图片参数问题；Web 层据此返回 400，而不是 500 */
export class ImageInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ImageInputError";
  }
}

/** 模型不支持图片时的统一话术，接口 400 与前端首次选图提示共用 */
export function imageSupportError(modelName: string): string {
  return `当前模型 ${modelName} 不支持图片输入，请在 .env 设置 LLM_INPUT=text,image 并换用支持视觉的模型。`;
}

/**
 * 消息里的 images 字段：接受 data URL 或裸 base64 数组。
 * 这里只做结构与体积校验，不碰图片内容；解码和转码在 normalizeImages 里。
 */
export function readImagePayloads(raw: unknown): string[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    throw new ImageInputError("images 必须是图片数组，每一项为 data URL 或 base64 字符串");
  }
  if (raw.length === 0) return [];
  if (raw.length > MAX_IMAGES_PER_TURN) {
    throw new ImageInputError(`每轮最多 ${MAX_IMAGES_PER_TURN} 张图片，当前 ${raw.length} 张`);
  }

  return raw.map((item, index) => {
    if (typeof item !== "string" || !item.trim()) {
      throw new ImageInputError(`第 ${index + 1} 张图片格式不正确，应为 data URL 或 base64 字符串`);
    }
    const payload = extractBase64(item, index);
    if (payload.length > MAX_BASE64_LENGTH) {
      throw new ImageInputError(
        `第 ${index + 1} 张图片超过 ${MAX_IMAGE_BYTES / 1024 / 1024}MB，请压缩后再上传`,
      );
    }
    return payload;
  });
}

/** 取出 base64 正文，并校验 data URL 声明的 MIME */
function extractBase64(value: string, index: number): string {
  const match = DATA_URL_PATTERN.exec(value);
  if (!match) {
    const payload = value.replace(/\s/g, "");
    if (!payload || !BASE64_PATTERN.test(payload)) {
      throw new ImageInputError(`第 ${index + 1} 张图片不是有效的 base64 数据`);
    }
    return payload;
  }

  const declaredMime = (match[1] ?? "").toLowerCase();
  if (!match[2]) {
    throw new ImageInputError(`第 ${index + 1} 张图片的 data URL 必须是 base64 编码`);
  }
  if (declaredMime && !ALLOWED_MIME.has(declaredMime)) {
    throw new ImageInputError(
      `第 ${index + 1} 张图片类型为 ${declaredMime}，只支持 PNG、JPEG、WebP`,
    );
  }
  const payload = (match[3] ?? "").replace(/\s/g, "");
  if (!payload || !BASE64_PATTERN.test(payload)) {
    throw new ImageInputError(`第 ${index + 1} 张图片不是有效的 base64 数据`);
  }
  return payload;
}

/**
 * 解码、校验真实格式与大小，再统一转成 JPEG。
 * 统一转码有两个目的：把长边压到视觉模型划算的范围；不同来源的 PNG/WebP
 * 转成同一格式后，模型账单与行为更可预测。EXIF 方向会在 rotate() 里摆正，
 * 其余元数据（含定位）在转码时丢弃。
 */
export async function normalizeImages(payloads: string[]): Promise<ImageContent[]> {
  const decoded = payloads.map((payload, index) => {
    const buffer = Buffer.from(payload, "base64");
    if (buffer.length === 0) {
      throw new ImageInputError(`第 ${index + 1} 张图片为空`);
    }
    if (buffer.length > MAX_IMAGE_BYTES) {
      throw new ImageInputError(
        `第 ${index + 1} 张图片超过 ${MAX_IMAGE_BYTES / 1024 / 1024}MB，请压缩后再上传`,
      );
    }
    return { buffer, index };
  });

  const totalBytes = decoded.reduce((sum, item) => sum + item.buffer.length, 0);
  if (totalBytes > MAX_TOTAL_IMAGE_BYTES) {
    throw new ImageInputError(
      `图片总大小超过 ${MAX_TOTAL_IMAGE_BYTES / 1024 / 1024}MB，请减少数量或压缩后再上传`,
    );
  }

  const contents: ImageContent[] = [];
  for (const { buffer, index } of decoded) {
    let format: string | undefined;
    try {
      format = (await sharp(buffer).metadata()).format;
    } catch {
      throw new ImageInputError(`第 ${index + 1} 张图片无法解析，请换成 PNG、JPEG 或 WebP`);
    }
    if (!format || !ALLOWED_FORMATS.has(format)) {
      throw new ImageInputError(
        `第 ${index + 1} 张图片实际格式为 ${format ?? "未知"}，只支持 PNG、JPEG、WebP`,
      );
    }
    try {
      const jpeg = await sharp(buffer)
        .rotate()
        .resize({ width: MAX_IMAGE_EDGE, height: MAX_IMAGE_EDGE, fit: "inside", withoutEnlargement: true })
        .flatten({ background: "#ffffff" })
        .jpeg({ quality: JPEG_QUALITY })
        .toBuffer();
      contents.push({ type: "image", data: jpeg.toString("base64"), mimeType: "image/jpeg" });
    } catch {
      throw new ImageInputError(`第 ${index + 1} 张图片转码失败，请换一张图片重试`);
    }
  }
  return contents;
}