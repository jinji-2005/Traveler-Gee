import { parseLngLat } from "../amap/normalize.js";
import type { LngLat } from "../amap/types.js";

/**
 * 网页「+」选中的地点，随消息一起提交。
 * 前端不要自己拼文字：统一在服务端校验并格式化，模型读到的结构才稳定。
 */
export interface MessagePlace {
  name: string;
  address?: string;
  location: LngLat;
  adcode?: string;
  poiId?: string;
}

const MAX_PLACES = 5;
const MAX_NAME = 60;
const MAX_ADDRESS = 120;

function fail(message: string): never {
  throw new Error(message);
}

function optionalText(value: unknown, field: string, max: number): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") fail(`${field} 必须是字符串`);
  const trimmed = value.trim();
  if (trimmed.length > max) fail(`${field} 最长 ${max} 个字符`);
  return trimmed || undefined;
}

/** 解析消息附带的地点；空值视为没有附件，非法结构直接报中文错误 */
export function parseMessagePlaces(value: unknown): MessagePlace[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) fail("places 必须是数组");
  if (value.length > MAX_PLACES) fail(`一次最多附带 ${MAX_PLACES} 个地点`);

  return value.map((item, index) => {
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      fail(`places[${index}] 必须是对象`);
    }
    const record = item as Record<string, unknown>;
    const prefix = `places[${index}]`;
    const name = optionalText(record["name"], `${prefix}.name`, MAX_NAME);
    if (!name) fail(`${prefix}.name 不能为空`);

    const rawLocation = record["location"];
    const location =
      typeof rawLocation === "string"
        ? parseLngLat(rawLocation)
        : typeof rawLocation === "object" && rawLocation !== null
          ? parseLngLat(
              `${(rawLocation as Record<string, unknown>)["lng"]},${(rawLocation as Record<string, unknown>)["lat"]}`,
            )
          : undefined;
    if (
      !location ||
      !Number.isFinite(location.lng) ||
      !Number.isFinite(location.lat) ||
      Math.abs(location.lng) > 180 ||
      Math.abs(location.lat) > 90
    ) {
      fail(`${prefix}.location 需要有效的 GCJ-02 经纬度`);
    }

    return {
      name,
      address: optionalText(record["address"], `${prefix}.address`, MAX_ADDRESS),
      location,
      adcode: optionalText(record["adcode"], `${prefix}.adcode`, 12),
      poiId: optionalText(record["poiId"], `${prefix}.poiId`, 64),
    };
  });
}

/**
 * 把选中的地点拼到用户消息后面。
 * 用固定标题和逐行字段，模型不必从自然语言里猜哪个词是地点、哪串数字是坐标。
 */
export function composeMessageText(text: string, places: MessagePlace[]): string {
  if (places.length === 0) return text;
  const blocks = places.map((place, index) => {
    const lines = [`[用户选定地点 ${index + 1}]`, `名称：${place.name}`];
    if (place.address) lines.push(`地址：${place.address}`);
    lines.push(`坐标：${place.location.lng.toFixed(6)},${place.location.lat.toFixed(6)}（GCJ-02）`);
    if (place.adcode) lines.push(`adcode：${place.adcode}`);
    if (place.poiId) lines.push(`POI：${place.poiId}`);
    return lines.join("\n");
  });
  return text ? `${text}\n\n${blocks.join("\n\n")}` : blocks.join("\n\n");
}