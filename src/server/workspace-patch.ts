import { Type } from "typebox";
import { Value } from "typebox/value";

const text = Type.String({ minLength: 1, maxLength: 200 });
const date = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}$" });
const list = Type.Array(text, { maxItems: 30 });
const requirements = Type.Partial(Type.Object({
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

const workspacePatch = Type.Object({
  revision: Type.Integer({ minimum: 0 }),
  requirements: Type.Optional(requirements),
  savedPlaces: Type.Optional(Type.Array(Type.Object({
    id: text,
    name: text,
    location: Type.Object({
      lng: Type.Number({ minimum: -180, maximum: 180 }),
      lat: Type.Number({ minimum: -90, maximum: 90 }),
    }, { additionalProperties: false }),
  }, { additionalProperties: false }), { maxItems: 30 })),
}, { additionalProperties: false });

/** 校验旅行需求和收藏的客户端更新。 */
export function parseWorkspacePatch(body: unknown) {
  if (!Value.Check(workspacePatch, body)) throw new Error("旅行状态参数不合法，请检查 revision、需求和坐标");
  return body;
}
