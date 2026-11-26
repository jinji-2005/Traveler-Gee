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
│  └── tools/index.ts          8 个工具         │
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

## 2. 一次用户请求的完整链路

```
用户: "帮我规划上海两日游"
  │
  ├─ session.prompt(text)
  │     └─ Pi 把消息 + 8 个工具 schema + 系统提示词发给模型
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
  ├─ 模型决定调用 amap_static_map
  │     └─ 二进制 PNG → 写入 data/map-*.png → 返回文件路径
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

更完整的取舍记录见 [`docs/adr/0001-agent-runtime-and-amap-access.md`](adr/0001-agent-runtime-and-amap-access.md)。

## 4. 数据约定

- 坐标系一律 **GCJ-02**，字符串格式 `"经度,纬度"`，保留 6 位小数。
- 距离单位米，时间单位秒；展示层再用 `utils/format.ts` 转成「公里 / 分钟」。
- 价格单位元，来自高德时是估算值，输出时必须标注「仅供参考」。
- `polyline` 是 `"lng,lat;lng,lat"` 串，可直接作为静态地图 `paths` 参数。

## 5. 扩展点（下一步）

### 5.1 Web 服务 + 前端可视化

推荐在 `src/server/` 增加一层薄 HTTP 服务，复用 `createTravelSession`：

```
POST /api/sessions            创建会话，返回 sessionId
POST /api/sessions/:id/message  发送消息，SSE 流式返回
GET  /api/sessions/:id/events  工具调用事件流
GET  /api/maps/:file         返回 data/ 下的静态地图
```

前端只需要消费 SSE 事件和地图图片，不需要理解 Pi。

### 5.2 行程状态

当前行程只存在于对话上下文里。下一步可以把「已确认的地点、日期、预算」抽成显式的行程对象（`TripPlan`），
由 Agent 通过工具读写，这样前端可以展示可编辑的行程卡片。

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