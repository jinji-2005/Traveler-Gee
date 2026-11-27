import { Type } from "typebox";

const text = Type.String({ minLength: 1, maxLength: 200 });
const date = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}$" });
const list = Type.Array(text, { maxItems: 30 });
/** 旅行需求的部分写入契约，Agent 工具与 HTTP 共用。 */
export const tripRequirementsSchema = Type.Partial(Type.Object({
  destination: text,
  startDate: date,
  endDate: date,
  days: Type.Integer({ minimum: 1, maximum: 365 }),
  budgetYuan: Type.Number({ minimum: 0 }),
  travelers: Type.Integer({ minimum: 1 }),
  interests: list,
  transportPreference: text,
  hotelPreference: text,
  mustVisit: list,
  notes: Type.String({ maxLength: 1000 }),
}, { additionalProperties: false }));
