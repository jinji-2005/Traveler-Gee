# 架构说明

## 1. 总体结构

```
┌──────────────────────────────────────────────┐
│ src/index.ts          CLI：REPL / 单次问答    │
└───────────────────┬──────────────────────────┘
                    │ createTravelSession()
┌───────────────────▼──────────────────────────┐
│ src/agent/session.ts   会话装配               │
│  ├── config.ts               环境变量与校验   │
│  ├── agent/model.ts          ModelRuntime     │
│  ├── agent/system-prompt.ts  行为约定         │
│  └── tools/index.ts          10 个工具         │
└───────────────────┬──────────────────────────┘
                    │ ToolDefinition.execute()
┌───────────────────▼──────────────────────────┐
│ src/tools/*.ts    参数校验 + 结果整形         │
└───────────────────┬──────────────────────────┘
                    │ 类型化方法调用
┌───────────────────▼──────────────────────────┐
│ src/amap/client.ts    限流 / 重试 / 错误码    │
│ src/amap/normalize.ts 高德脏数据 → 领域对象   │
│ src/amap/types.ts     LngLat / Poi / Route    │
└───────────────────┬──────────────────────────┘
                    │ HTTPS
              restapi.amap.com
```

依赖方向单一：上层可以依赖下层，下层不知道上层的存在。
换地图供应商时只需要重写 `src/amap/`。

路线图不由高德直接出，而是 `src/render/` 自绘：`projection.ts` 把经纬度换算成像素，`route-map.ts` 生成 SVG 叠加层（编号、折线、换乘标签），最后由 `sharp` 与高德底图合成 PNG。原因见第 3 节「路线图渲染」。

## 2. 一次用户请求的完整链路

```
用户: "帮我规划上海两日游"
  │
  ├─ session.prompt(text)
  │     └─ Pi 把消息 + 10 个工具 schema + 系统提示词发给模型
  │
  ├─ 模型决定调用 amap_geocode("外滩", "上海")
  │     └─ ToolDefinition.execute → AmapClient.geocode
  │           ├─ QPS 队列排队
  │           ├─ GET /v3/geocode/geo
  │           └─ normalizeGeocodes → [{ location, citycode, ... }]
  │
  ├─ 模型决定调用 amap_search_poi / amap_plan_route / amap_weather
  │     └─ 同上，逐次返回精简后的 JSON
  │
  ├─ 模型决定调用 trip_render_map
  │     ├─ 逐段查路径（步行/地铁），地铁段吸附最近站点并选出入口
  │     ├─ 拉高德底图 → SVG 叠加线路与标签 → sharp 合成
  │     └─ 写入 data/route-*.png → 返回文件路径与每段摘要
  │
  └─ 模型输出 Markdown 行程方案
```

工具结果通过 `session.subscribe` 实时打印，CLI 只负责渲染，不参与业务。

## 3. 关键设计决策

| 决策 | 选择 | 理由 |
|---|---|---|
| Pi 集成方式 | SDK 进程内嵌入 | 后续接 Web 服务时可直接复用会话；RPC 需要额外进程 |
| 工具注册方式 | `createAgentSession({ customTools })` | 比 extension 文件更轻，工具随代码走，类型安全 |
| 系统提示词 | `systemPromptOverride` 整体替换 | 运行时是旅行助手，不是编码助手，默认提示词会干扰行为 |
| 项目上下文 | `noContextFiles: true` | `AGENTS.md` 是给开发者看的，不应注入旅行 Agent 的上下文 |
| 会话存储 | 默认 `inMemory` | 一个进程一个会话；持久化通过 `--persist` 显式开启 |
| 高德接入 | REST 直连，不走 MCP | 需要自定义归一化、限流与结果裁剪；MCP 返回体积不可控 |
| 限流 | 客户端全局串行队列 | 免费 Key 3 QPS，并发请求必然触发 `10021` |
| 错误处理 | 抛 `AmapError`，由 Pi 转成工具错误 | 模型能看到错误原因并自我修正 |
| 路线图渲染 | 后端自绘 SVG + `sharp` 合成 | 高德静态地图只支持一条 `paths`、标注样式不可控；自绘才能同时画多段不同样式、编号和换乘文字 |

更完整的取舍记录见 [`docs/adr/0001-agent-runtime-and-amap-access.md`](adr/0001-agent-runtime-and-amap-access.md)。

## 4. 数据约定

- 坐标系一律 **GCJ-02**，字符串格式 `"经度,纬度"`，保留 6 位小数。
- 距离单位米，时间单位秒；展示层再用 `utils/format.ts` 转成「公里 / 分钟」。
- 价格单位元，来自高德时是估算值，输出时必须标注「仅供参考」。
- `polyline` 是 `"lng,lat;lng,lat"` 串，可直接作为静态地图 `paths` 参数。

## 5. 终端形态与扩展点

### 5.1 Web 服务 + 前端可视化（已实现）

`src/server/` 是一层薄 HTTP 服务，直接复用 `createTravelSession`：每个浏览器会话拥有独立的
Agent、对话上下文和 `TripPlanStore`，刷新页面只重连 SSE，不会丢上下文。
最多同时保留 8 个会话（超出按最久未活跃回收），闲置 2 小时后清理，进程重启即全部丢失。
新建会话不会删掉旧会话，顶栏「会话」下拉可以随时切回去。

| 路由 | 作用 |
|---|---|
| `GET /api/sessions` | 列出内存里最近的会话：标题取首条用户消息、对话轮次、方案数、最近活跃时间；顶栏「会话」下拉据此切回 |
| `POST /api/sessions` | 新建会话，返回 `sessionId` |
| `GET /api/sessions/:id` | 恢复会话：方案、当前选中项与纯文本对话历史 |
| `GET /api/sessions/:id/events` | SSE 事件流：`ready` / `delta` / `tool_start` / `tool_end` / `plan_saved` / `usage` / `done` |
| `POST /api/sessions/:id/messages` | 发送消息，立即返回 202，回复通过 SSE 流式推送 |
| `POST /api/sessions/:id/plans/:planId/select` | 标记当前采纳的方案 |
| `PATCH /api/sessions/:id/plans/:planId` | 用户在网页上编辑方案（预算/停靠点），并把新版本同步给 Agent |
| `GET /api/sessions/:id/plans/:planId/legs` | 按每站 `arriveBy` 规划相邻停靠点的真实路线，拆成分段（步行接驳 / 地铁线 / 公交 / 打车 / 铁路），带线路名、上下车站、进出站口、耗时与费用；按 revision 缓存 |
| `GET /api/sessions/:id/plans/:planId/weather?date=YYYY-MM-DD` | 行程地图标题栏、天数页签右侧的天气：用方案第一个停靠点反查城市 adcode，按日期取高德预报（当天附实况）；按 revision + 日期缓存半小时 |
| `GET /api/sessions/:id/plans/:planId/export` | 一键下载 zip：每天一张路线图 PNG + 行程方案 Markdown/JSON |
| `PATCH /api/sessions/:id/plans/:planId` | 编辑方案：标题 / 摘要 / 总预算 / 停靠点，校验后写回并同步给 Agent |
| `GET /api/sessions/:id/places?q=&city=` | 「添加地点」时搜索候选 POI（只返回名称、地址、坐标） |
| `GET /api/sessions/:id/stops/photo?name=&location=&city=` | 点选地点时现查高德 POI 实景图：周边 + 关键词搜索合并候选，按「封面图 → 同名 → 距离」排序，返回最多 8 张（主 POI 不足 3 张时从同名 POI 补图） |
| `DELETE /api/sessions/:id` | 显式删除会话并释放 Agent；新建会话不再自动删旧会话 |
| `GET /api/config` | 下发浏览器地图所需的 JS API Key（不含模型 Key 与 Web 服务 Key） |
| `GET /data/*` | 托管 `data/` 下的静态地图等运行期产物 |

前端在 `public/`：原生 HTML/CSS/JS 单页，无构建、无框架。左侧对话消费 SSE；
顶部栏的 `已连接` 旁边显示本次会话累计 token（取自 Pi 的会话统计，整轮结束后随 `usage` 事件刷新）。
右侧地图优先使用高德 JS API（`AMAP_JS_KEY`），未配置或加载失败时自动降级为 SVG 坐标示意图，
因此没有第二个 Key 也能完整演示。行程卡片来自 `trip_save_plan` 写入的结构化数据，
并支持直接编辑：时间、名称、备注、增删与排序、总预算；
停止输入 700ms 后 PATCH 保存，标题旁显示「保存中 / 已同步 / 保存失败」。

**布局以地图为主**：左侧窄栏是对话输入，中间大面积是地图，右侧是方案列表。
网页会话会追加 `WEB_SURFACE_PROMPT`，要求模型聊天只写简短说明、完整行程放进方案（CLI 不追加）。

**路段绘制**（`src/trip/legs.ts` 规划，`public/app.js` 绘制）：每段路按分段着色——
步行灰色虚线、骑行橙色虚线、地铁蓝色、公交绿色、打车/自驾深灰、铁路紫色虚线，图例只列出现的方式。
每段一个摘要标签（如「🚇 10号线→2号线 · 31分」），地铁首段标「X号口进」、末段标「X号口出」、换乘站标「换2号线」。
地铁段先用 `findMetroHubNear` 找两端最近的站和离停靠点最近的出入口，再规划站到站，两端接驳步行单独规划。
所有标签（地点名、路段摘要、进出站口）统一做屏幕坐标避让：按优先级挑候选位置，放不下就隐藏，缩放后重排；
点击线条、标签或方案里的交通行会高亮该段、其余变淡，并在地图右上角展开分步详情卡片。

地图与表单是联动的：点击地图标号会高亮并滚动到对应表单行，点击表单行会把地图移到该点；
标号颜色按天区分。SVG 降级模式下支持滚轮缩放、拖拽平移、双击复位。
只有在增删或排序地点时才重绘地图，修改文字不会重置视野。

### 5.2 行程状态（已实现）

`src/trip/` 定义 `TripPlan / TripDay / TripStop` 与内存版 `TripPlanStore`。
模型通过 `trip_save_plan` 写入结构化行程（可带 `planId` 覆盖更新），
存储变更推给 SSE，前端渲染时间轴、地图和多方案标签页。
每个会话最多保留 8 套方案，进程重启即清空；持久化留到后续版本。

**网页编辑与 Agent 同步**：用户编辑走 `PATCH`，先经 `server/plan-patch.ts` 校验，
再写回存储；每次写入 `revision` 递增，事件带上 `source`（`agent` / `user`）。
服务层只对 `source="user"` 且版本未同步的变更，把方案快照作为
`trip_plan_updated` 自定义消息注入会话（`deliverAs: "nextTurn"`，不触发推理），
下一轮对话模型看到的就是最新版，不需要用户重复描述。
Agent 运行期间拒绝编辑（409），避免和模型的写入互相覆盖。

**时间冲突提示**：前端用 `public/schedule.js` 的纯函数逐天检查「本站离开时间（到达 + 停留）晚于下一站到达」。
只读态在方案头显示「⚠ N 处时间冲突」并标红冲突行；点「顺延 N 分钟」会按当前方案进入编辑草稿、
把后续停留点整体后移，用户确认后走「保存方案」的 PATCH 与 Agent 同步。
纯函数无 DOM 依赖，由 `tests/schedule.test.ts` 覆盖。

### 5.3 Pi Skills

若需要「签证提醒」「行李清单」这类知识型能力，可在 `.pi/skills/` 下增加 skill，
并在 `agent/session.ts` 把 `noSkills` 改为 `false`，同时加回 `noContextFiles` 的取舍评估。

### 5.4 多模型 / 成本控制

`agent/model.ts` 已支持任意 OpenAI 兼容端点。多模型路由可作为后续实验：
简单查询走小模型，复杂排程走大模型。

## 6. 已知限制

- 天气接口只覆盖中国城市。
- 公交规划需要 `citycode`，跨城方案需要分别提供起点与终点城市。
- 静态地图只支持一条路线，多点行程需要分批出图。
- 免费 Key 的日配额有限，批量测试前请确认配额。
- 目前没有重试后的降级策略：工具失败会直接反馈给模型，由模型决定换查询方式。