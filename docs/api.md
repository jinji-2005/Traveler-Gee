# 行迹 Web API

## 旅行工作区

- `GET /api/sessions/:id/workspace` 返回 `{revision, requirements, savedPlaces, plans, activePlanId}`。
- `PATCH /api/sessions/:id/workspace` 接收 `{revision, requirements?, savedPlaces?}`，返回更新后快照。需求按字段覆盖，收藏数组整体替换。可写需求字段见 `TripRequirements`，日期形如 `YYYY-MM-DD`。收藏项为 `{id,name,location:{lng,lat}}`，最多 30 条，坐标为 GCJ-02。
- 参数错误返回 400，会话不存在返回 404，当前轮忙或快照版本过期返回 409。错误体统一为 `{error: string}`。
- 现有 SSE 增加 `{type:"workspace_updated", revision, changed}`，收到后可重新读取快照。方案保存与选中事件仍保留。

## 相邻路线

`GET /api/sessions/:id/plans/:planId/legs` 返回 `{planId,revision,days:[{label,date?,legs}],truncated}`。计算结果存入该方案的 `routes`，适用于同一方案版本。每段有停留点 ID、方式、距离（米）、耗时（秒）、GCJ-02 折线、状态及可用的费用（元）。`unknown`、空折线和 `error` 表示无可用结果，零耗时是旧接口兼容值。最多计算 24 段，超出时 `truncated=true`。

路线响应的 `schedule` 包含 `status`（`valid`、`conflict`、`incomplete`）、`issues[{type,dayIndex,stopId,message}]` 与 `days[].arrivals[{stopId,earliestMinute}]`。日内分钟从 00:00 起算，未知为 `null`。存在交通冲突时，方案仍可编辑并标为 `conflict`。

每轮 Agent 的高德请求默认上限为 48 次，含重试，可通过 `AMAP_TURN_REQUEST_LIMIT` 调整。超限工具返回 `LOCAL_TURN_LIMIT`，交通段按未知降级。该预算与应用共享的 QPS 队列共同生效。

工作区快照的 `hotelCandidates` 状态由 Agent 的 `hotel_search` 更新。候选项包含 POI 标识、GCJ-02 坐标、行政区、地址、评分、最近地铁直线距离和样本通勤；缺失项为 `null`，`price:null`、`availability:"unknown"`。

工作区包含 `selectedHotel`，未选择时为 `null`。选择会应用到当前方案的 `hotel`。交通响应中的 `days[].hotelAccess` 包含可用的 `departure` 和 `return`，使用 `hotel:<POI ID>` 表示住宿端点。订好的住宿时段保持原时间，固定活动不会被酒店选择替换。

## 酒店

| 方法与路径 | 请求 | 成功响应 |
| --- | --- | --- |
| GET `/api/sessions/:id/hotels` | 无 | `{revision,hotelCandidates,selectedHotel}` |
| POST `/api/sessions/:id/hotels/search` | `{revision,query:{city?,area?,keyword?,citycode?,center?}}` | `{revision,hotels,areas,warnings}`，最多 3 家；`areas` 列出各行政区及对应候选 ID |
| POST `/api/sessions/:id/hotels/select` | `{revision,hotelId}` | 完整工作区快照；有选中方案时重新计算首末接驳 |

搜索与选择均可能返回 400、404 或 409；高德主查询失败返回 502，带可用的 `infocode`。地铁及分项路线查询失败时保留可用候选，并在 `warnings` 中说明。SSE 使用 `workspace_updated.changed` 的 `hotelCandidates` 与 `selectedHotel`。

方案更新后按新版本重新校验排程。相同起终点、方式和城市的成功路线可在同一会话内短期复用；修改坐标或方式会查询新路段。

`PATCH /api/sessions/:id/plans/:planId` 可同时提供方案 `revision` 防止覆盖较新编辑，冲突返回 409。停留点坐标接受 JSON 对象 `{lng,lat}` 和旧客户端的 `"经度,纬度"` 字符串。
