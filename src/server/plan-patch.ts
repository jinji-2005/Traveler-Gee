import { parseLngLat } from "../amap/normalize.js";
import {
  TRIP_TRANSPORT_MODES,
  type TripPlanPatch,
  type TripStopKind,
  type TripTransportMode,
} from "../trip/types.js";

const MAX_DAYS = 7;
const MAX_STOPS_PER_DAY = 15;
const MAX_BUDGET_YUAN = 10_000_000;
const TIME_PATTERN = /^([01]?\d|2[0-3]):[0-5]\d$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const KINDS: TripStopKind[] = ["start", "sight", "food", "hotel", "transport", "other"];

function fail(message: string): never {
  throw new Error(message);
}

function asRecord(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    fail(`${field} 必须是对象`);
  }
  return value as Record<string, unknown>;
}

function optionalString(
  value: unknown,
  field: string,
  max: number,
): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") fail(`${field} 必须是字符串`);
  const trimmed = value.trim();
  if (trimmed.length > max) fail(`${field} 最长 ${max} 个字符`);
  return trimmed;
}

function requiredString(value: unknown, field: string, max: number): string {
  const text = optionalString(value, field, max);
  if (!text) fail(`${field} 不能为空`);
  return text;
}

/**
 * 校验网页提交的方案修改。
 * 只做结构与长度校验；业务约束（比如时间递增）交给用户和 Agent 判断。
 */
export function parsePlanPatch(body: unknown): TripPlanPatch {
  const record = asRecord(body, "请求体");
  const patch: TripPlanPatch = {};

  if (record["title"] !== undefined) {
    patch.title = requiredString(record["title"], "title", 60);
  }
  if (record["summary"] !== undefined) {
    patch.summary = optionalString(record["summary"], "summary", 240) ?? null;
  }
  if (record["budgetYuan"] !== undefined) {
    const value = record["budgetYuan"];
    if (value === null) {
      patch.budgetYuan = null;
    } else {
      if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > MAX_BUDGET_YUAN) {
        fail(`budgetYuan 必须是 0–${MAX_BUDGET_YUAN} 的整数`);
      }
      patch.budgetYuan = value;
    }
  }
  if (record["days"] !== undefined) {
    patch.days = parseDays(record["days"]);
  }

  if (Object.keys(patch).length === 0) {
    fail("没有可更新的字段（title / summary / budgetYuan / days）");
  }
  return patch;
}

function parseDays(value: unknown): NonNullable<TripPlanPatch["days"]> {
  if (!Array.isArray(value)) fail("days 必须是数组");
  if (value.length < 1 || value.length > MAX_DAYS) {
    fail(`days 需要 1–${MAX_DAYS} 天`);
  }

  return value.map((rawDay, dayIndex) => {
    const day = asRecord(rawDay, `days[${dayIndex}]`);
    const label = requiredString(day["label"], `days[${dayIndex}].label`, 20);
    let date: string | undefined;
    if (day["date"] !== undefined && day["date"] !== null && day["date"] !== "") {
      const text = requiredString(day["date"], `days[${dayIndex}].date`, 10);
      if (!DATE_PATTERN.test(text)) fail(`days[${dayIndex}].date 必须是 YYYY-MM-DD`);
      date = text;
    }

    const rawStops = day["stops"];
    if (!Array.isArray(rawStops)) fail(`days[${dayIndex}].stops 必须是数组`);
    if (rawStops.length < 1 || rawStops.length > MAX_STOPS_PER_DAY) {
      fail(`days[${dayIndex}].stops 需要 1–${MAX_STOPS_PER_DAY} 个地点`);
    }

    const stops = rawStops.map((rawStop, stopIndex) => {
      const prefix = `days[${dayIndex}].stops[${stopIndex}]`;
      const stop = asRecord(rawStop, prefix);

      const time = requiredString(stop["time"], `${prefix}.time`, 5);
      if (!TIME_PATTERN.test(time)) fail(`${prefix}.time 必须是 HH:mm`);

      const name = requiredString(stop["name"], `${prefix}.name`, 60);

      const rawLocation = requiredString(stop["location"] as string, `${prefix}.location`, 32);
      const location = parseLngLat(rawLocation);
      if (!location) fail(`${prefix}.location 必须是「经度,纬度」`);

      let kind: TripStopKind | undefined;
      if (stop["kind"] !== undefined && stop["kind"] !== null && stop["kind"] !== "") {
        const value = requiredString(stop["kind"] as string, `${prefix}.kind`, 20) as TripStopKind;
        if (!KINDS.includes(value)) fail(`${prefix}.kind 取值非法`);
        kind = value;
      }

      let stayMinutes: number | undefined;
      if (stop["stayMinutes"] !== undefined && stop["stayMinutes"] !== null) {
        const value = stop["stayMinutes"];
        if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 600) {
          fail(`${prefix}.stayMinutes 必须是 1–600 的整数`);
        }
        stayMinutes = value;
      }

      let arriveBy: TripTransportMode | undefined;
      if (stop["arriveBy"] !== undefined && stop["arriveBy"] !== null && stop["arriveBy"] !== "") {
        const value = requiredString(stop["arriveBy"], `${prefix}.arriveBy`, 20) as TripTransportMode;
        if (!TRIP_TRANSPORT_MODES.includes(value)) {
          fail(`${prefix}.arriveBy 取值非法，可选 ${TRIP_TRANSPORT_MODES.join(" / ")}`);
        }
        arriveBy = value;
      }

      const note = optionalString(stop["note"], `${prefix}.note`, 160);
      const id = optionalString(stop["id"], `${prefix}.id`, 80);

      return { id, time, name, location, kind, stayMinutes, arriveBy, note };
    });

    return { label, date, stops };
  });
}