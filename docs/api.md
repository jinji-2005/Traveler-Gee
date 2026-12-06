# 奇迹行者 HTTP 与 SSE 接口

## 会话

下表的 `:id` 为 `sessionId`。请求体使用 JSON，请发送 `Content-Type: application/json`。坐标为 GCJ-02，距离用米，路段耗时用秒，停留用分钟，金额用人民币元。

| 方法与路径 | 请求 | 成功响应 |
| --- | --- | --- |
| GET `/api/health` | 无 | `{ok,uptimeSeconds}` |
| GET `/api/config` | 无 | `{hasMap,amapJsKey,amapJsSecurityCode,model,imageInput,imageInputHint,dataPrefix}`；浏览器地图配置可为空 |
| GET `/api/sessions` | 无 | `{sessions:[{id,title,lastActive,busy,turns,plans}]}` |
| POST `/api/sessions` | 无 | 201 `{sessionId,plans,selectedPlanId}` |
| GET `/api/sessions/:id` | 无 | `{sessionId,busy,plans,selectedPlanId,history}`，历史项为 `{role,text}` |
| DELETE `/api/sessions/:id` | 无 | `{ok:true}`，结束会话并关闭 SSE 连接 |
| POST `/api/sessions/:id/messages` | `{text?,images?,places?}`；`text` 去掉首尾空白后 ≤4000 字符；`images` 为 data URL 或裸 base64 数组；`places` 为 `[{name,address?,location,adcode?,poiId?}]`，最多 5 个；三者至少一个非空 | 202 `{accepted:true,turnId}`，订阅 SSE 获取回复。带地点时服务端把「用户选定地点：名称/地址/坐标（GCJ-02）」拼到消息后 |
| POST `/api/sessions/:id/messages/abort` | `{turnId}` | 当前回合返回 202 `{accepted:true}`；已结束或其他回合返回 200 `{accepted:false}` |
| GET `/api/sessions/:id/events` | 无 | `text/event-stream` |
| GET `/api/sessions/:id/places` | `q` 必填，最多 50 字符；`city` 可选 | `{items:[{name,address,location:{lng,lat}}]}`，最多 6 项 |
| GET `/api/sessions/:id/stops/photo` | `name` 必填，最多 60 字符；`location` 为 `"经度,纬度"`；`city` 可选 | `{item:{name,address,photos}}`，`photos` 最多 8 张且仅来自高德图片域名；找不到地点返回 404 |

- `images` 每轮最多 4 张，单张解码后 ≤ 5MB，总量 ≤ 16MB；只接受 PNG、JPEG、WebP（按文件头判断）。服务端统一把长边缩到 1568px 并转成 JPEG 后交给模型。
- 当前模型未声明图片输入（`LLM_INPUT` 不含 `image`）时，带图请求返回 400 并说明怎么改 `.env`；不会把图片静默丢弃。`/api/config` 的 `imageInput` 给前端做同样的提示，沿用 Pi 登录模型、能力未知时为 `null`；`imageInputHint` 是可直接展示的中文文案。
## 地点搜索与定位

这两条不挂在会话下：同一份 `AmapClient` 的限流队列，没有 `AMAP_JS_KEY` 时浏览器也能用。

| 方法与路径 | 请求 | 成功响应 |
| --- | --- | --- |
| GET `/api/places/suggest` | `q` 必填 ≤50 字符；`city` ≤30；`location` 为 `"经度,纬度"`；`radius` 100–50000 且需配合 `location`；`limit` 1–15，默认 8 | `{items:[{name,address,location,adcode?,poiId?,category?,distanceMeters?}]}` |
| GET `/api/places/current` | `lng`、`lat` 必填；`coord` 为 `gcj02`（默认）或 `wgs84` | `{location,address}`，`location` 已统一为 GCJ-02；坐标附近无地址返回 404 |

- `coord=wgs84` 供 `navigator.geolocation` 使用，服务端转换成 GCJ-02 后才查逆地理，响应里的 `location` 也是 GCJ-02。
- 高德协议错误返回 502 `{error,infocode}`，参数错误返回 400。

## 工作区和行程

以下路径相对于 `/api/sessions/:id`。

| 方法与路径 | 请求 | 成功响应 |
| --- | --- | --- |
| GET `/workspace` | 无 | `TravelWorkspace` |
| PATCH `/workspace` | `{revision,requirements?,savedPlaces?}` | 更新后的 `TravelWorkspace` |
| POST `/plans/:planId/select` | 无 | `{ok:true}` |
| PATCH `/plans/:planId` | `{revision?,title?,summary?,budgetYuan?,days?}` | `{ok:true,plan}` |
| GET `/plans/:planId/legs` | 无 | 方案该版本的 `PlanLegsResponse` |
| GET `/plans/:planId/export` | 无 | `text/html` 附件：单文件、可离线打开的交互式行程页（内嵌底图、路线、时间轴，支持切天/点选/缩放） |

- `TravelWorkspace` 包含 `revision, requirements, plans, activePlanId, planProposal, savedPlaces, hotelCandidates, selectedHotel`。无选中方案或酒店时，对应字段为 `null`。
- `requirements` 接收 `destination,startDate,endDate,days,budgetYuan,travelers,interests,transportPreference,hotelPreference,mustVisit,notes`。日期为有效的 `YYYY-MM-DD`；需求按字段合并，收藏 `[{id,name,location:{lng,lat}}]` 整体替换，最多 30 项。
- `TripPlan` 包含 `id,title,summary?,budgetYuan?,days,revision,createdAt,updatedAt,city?,citycode?,transportMode?,routes?,hotel?`。每日数据为 `{label,date?,stops}`。
- 行程 PATCH 可带方案 `revision`。`summary` 和 `budgetYuan` 可传 `null` 清空。提交 `days` 时替换整个数组，1–7 天、每天 1–15 个地点。地点为 `{id?,time,name,location,address?,kind?,stayMinutes?,arriveBy?,note?,locked?}`，时间形如 `HH:mm`。坐标接受对象和旧客户端的 `"经度,纬度"`。`address` 最长 120 字符，用于展示和地点替换。更新已有固定活动需保留原 ID、日期、地点、时长和时间。

## 路线与地图

`PlanLegsResponse` 为 `{planId,revision,days,truncated,schedule}`，每日为 `{label,date?,legs,hotelAccess?}`。单段包括 `fromStopId,toStopId,mode,distanceMeters,durationSeconds,polyline,status` 及 `inferred,segments` 和可用的 `costYuan,note,error`。方式包括 `walking`、`driving`、`taxi`、`subway`、`bus`、`bicycling`、`railway`。分段可提供线路、上下车站和进出站口。折线格式为 `"lng,lat;lng,lat"`。

- `status:"verified"` 表示高德返回可用线路。`unknown` 表示无法核验耗时，铁路示意线可能仍有折线。最多计算 24 段，超过时 `truncated=true`。
- `schedule` 返回 `{status,issues,days}`。状态为 `valid`、`conflict` 或 `incomplete`；问题项为 `{type,dayIndex,stopId,message}`，天序号从 0 开始。每日 `arrivals` 包含 `{stopId,earliestMinute}`，从 00:00 起算，无法计算时为 `null`。
- 酒店接驳为 `hotelAccess.{departure?,return?}`，住宿端点 ID 形如 `hotel:<POI ID>`。已有酒店停留点的相关相邻路线在 `legs` 中。
- 路线计算后附到同版本的 `plan.routes`。短期复用相同地点、交通方式及城市的成功路段。地图导出共用这些折线；PNG 生成失败时，ZIP 仍可包含行程单与降级说明。
- `trip_render_map` 生成的文件，由 `GET /data/<文件名>` 读取。

## 酒店

以下路径相对于 `/api/sessions/:id`。

| 方法与路径 | 请求 | 成功响应 |
| --- | --- | --- |
| GET `/hotels` | 无 | `{revision,hotelCandidates,selectedHotel}` |
| POST `/hotels/search` | `{revision,query:{city?,area?,keyword?,citycode?,center?}}`，`center` 为坐标对象 | `{revision,hotels,areas,warnings}`，最多 3 家；`areas` 为 `[{district,candidateIds}]` |
| POST `/hotels/select` | `{revision,hotelId}` | 更新后的完整工作区 |

候选包括 `id,name,location,district,address,rating,nearestMetro,commutes,price,availability`。地铁字段为 `{name,distanceMeters}` 或 `null`，通勤样本为 `{destination,mode,durationSeconds}`，不可用指标为 `null`。房价及库存分别使用 `price:null` 和 `availability:"unknown"`。搜索分项失败通过 `warnings` 返回。选择更新当前方案，并保留已锁定的地点。

## SSE 事件

每条消息格式为 `data: <JSON>\n\n`，按负载中的 `type` 分派。连接后先收到当前状态，正在执行的一轮最多补发最近 400 条事件；服务每 25 秒发送注释心跳。重连时读取工作区快照可取得最终状态。

| type | 其他字段 |
| --- | --- |
| `ready` | `sessionId,busy,turnId,plans,selectedPlanId,planProposal,usage,pendingAsk` |
| `usage` | `usage:{input,output,total}` |
| `status` | `busy,turnId?,note?` |
| `ask` | `ask:{id,questions:[{question,options}]}`，等待用户点选的确认卡片 |
| `ask_clear` | 无；卡片作废（用户直接打字或新一轮开始） |
| `interrupted` | `turnId`，工具退出后发出，随后会话变为空闲 |
| `assistant_start`、`done` | 无 |
| `delta`、`thinking` | `text` |
| `tool_start` | `toolCallId,toolName,label,detail` |
| `tool_end` | `toolCallId,toolName,ok,durationMs` |
| `plan_saved` | `plan` |
| `plan_selected` | `planId` |
| `plan_proposal` | `proposal`，待确认建议或 `null` |
| `workspace_updated` | `revision,changed`。酒店状态变化时可包含 `hotelCandidates` 或 `selectedHotel` |
| `error` | `message` |

最后的 `status.busy=false` 表示本轮已结束；成功轮通常在此之前发出 `done`。

## 错误和配额

JSON 错误为 `{error:string}`。400 表示参数、JSON 或排程校验失败；404 表示会话、方案、候选或路由不存在；409 表示当前轮忙或版本冲突；429 表示服务器无法腾出会话；500 表示服务内错误。酒店主查询遇到高德协议错误时返回 502 并附 `infocode`。交通查询失败会保留其他可用路段。

每轮 Agent 的高德请求默认最多 48 次（含重试），可通过 `AMAP_TURN_REQUEST_LIMIT` 调整。触顶后工具获得 `LOCAL_TURN_LIMIT`，规划器对缺失路段返回 `unknown`。

停止请求只针对提供的回合。已完成的写入保留，正在等待的高德请求可能先返回，随后工具退出并更新空闲状态。客户端可以保留已流式收到的文本。

## 人工确认行程建议

网页 Agent 调整当前选中方案时发布 `PlanProposal`，包含建议 `plan`、当前方案版本 `baseRevision`、可用的 `reason`、调整前后相邻交通总秒数 `beforeSeconds/afterSeconds`（未知为 `null`，不含住宿接驳）以及 `scheduleStatus`。

`POST /api/sessions/:id/plan-proposals/:proposalId/decision` 接收 `{action:"apply"|"reject",patch?}`。`patch` 采用行程 PATCH 的可编辑字段，仅在应用时生效。应用会核对方案仍被选中且版本未变，重新计算路线并返回 `{ok,plan,schedule?}`。拒绝返回 `plan:null` 并保留原方案。失效标识返回 404，忙碌或方案已变返回 409。
