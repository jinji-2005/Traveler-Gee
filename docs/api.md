# 行迹 Web API

## 旅行工作区

- `GET /api/sessions/:id/workspace` 返回 `{revision, requirements, savedPlaces, plans, activePlanId}`。
- `PATCH /api/sessions/:id/workspace` 接收 `{revision, requirements?, savedPlaces?}`，返回更新后快照。需求按字段覆盖，收藏数组整体替换。可写需求字段见 `TripRequirements`，日期形如 `YYYY-MM-DD`。收藏项为 `{id,name,location:{lng,lat}}`，最多 30 条，坐标为 GCJ-02。
- 参数错误返回 400，会话不存在返回 404，当前轮忙或快照版本过期返回 409。错误体统一为 `{error: string}`。
- 现有 SSE 增加 `{type:"workspace_updated", revision, changed}`，收到后可重新读取快照。方案保存与选中事件仍保留。
