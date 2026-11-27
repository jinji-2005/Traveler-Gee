import type { Express, Response } from "express";
import { Type } from "typebox";
import { Value } from "typebox/value";
import { AmapError } from "../amap/client.js";
import { HotelQueryError, hotelSearchSchema, searchHotels } from "../skills/hotel/search.js";
import { HotelNotFoundError, WorkspaceConflictError } from "../trip/store.js";
import { BusyError, type SessionManager } from "./session-manager.js";

const revision = Type.Integer({ minimum: 0 });
const searchBody = Type.Object({ revision, query: hotelSearchSchema }, { additionalProperties: false });
const selectBody = Type.Object({
  revision,
  hotelId: Type.String({ minLength: 1, maxLength: 200 }),
}, { additionalProperties: false });

function writeError(error: unknown, res: Response): boolean {
  if (error instanceof WorkspaceConflictError || error instanceof BusyError) {
    res.status(409).json({ error: error.message });
  } else if (error instanceof HotelNotFoundError || error instanceof HotelQueryError) {
    res.status(error instanceof HotelNotFoundError ? 404 : 400).json({ error: error.message });
  } else if (error instanceof AmapError) {
    res.status(502).json({ error: "高德酒店搜索失败，请稍后重试", infocode: error.infocode ?? null });
  } else return false;
  return true;
}

/** 注册住宿状态、候选搜索和选择接口。 */
export function registerHotelRoutes(app: Express, manager: SessionManager): void {
  app.get("/api/sessions/:id/hotels", (req, res) => {
    const session = manager.get(req.params.id);
    if (!session) {
      res.status(404).json({ error: "会话不存在或已过期" });
      return;
    }
    const { revision: current, hotelCandidates, selectedHotel } = session.travel.tripStore.snapshot();
    res.json({ revision: current, hotelCandidates, selectedHotel });
  });

  app.post("/api/sessions/:id/hotels/search", async (req, res, next) => {
    const session = manager.get(req.params.id);
    if (!session) {
      res.status(404).json({ error: "会话不存在或已过期" });
      return;
    }
    const body: unknown = req.body;
    if (!Value.Check(searchBody, body)) {
      res.status(400).json({ error: "请提供有效的 revision 和酒店搜索参数 query" });
      return;
    }
    const store = session.travel.tripStore;
    try {
      const workspace = store.snapshot();
      if (session.busy) throw new BusyError();
      if (workspace.revision !== body.revision) throw new WorkspaceConflictError();
      const result = await searchHotels(session.travel.amap, workspace, body.query);
      if (session.busy) throw new BusyError();
      store.setHotelCandidates(result.hotels, body.revision);
      res.json({ ...result, revision: store.getRevision() });
    } catch (error) {
      if (!writeError(error, res)) next(error);
    }
  });

  app.post("/api/sessions/:id/hotels/select", async (req, res, next) => {
    const session = manager.get(req.params.id);
    if (!session) {
      res.status(404).json({ error: "会话不存在或已过期" });
      return;
    }
    const body: unknown = req.body;
    if (!Value.Check(selectBody, body)) {
      res.status(400).json({ error: "请提供有效的 revision 和 hotelId" });
      return;
    }
    try {
      if (session.busy) throw new BusyError();
      const store = session.travel.tripStore;
      const plan = store.selectHotel(body.hotelId, body.revision);
      if (plan) await session.travel.planning.routes(plan);
      res.json(store.snapshot());
    } catch (error) {
      if (!writeError(error, res)) next(error);
    }
  });
}
