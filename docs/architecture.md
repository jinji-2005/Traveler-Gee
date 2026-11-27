# 行迹后端架构

行迹在一个 Node.js 进程中运行。Express 与 CLI 共用 Pi SDK 旅行会话，Web 会话各有自己的对话和旅行工作区，整个 Web 应用共用高德客户端及其限流队列。

| 模块 | 职责 | 入口 |
| --- | --- | --- |
| Agent Harness | 模型、回合、工具装配及最新工作区上下文 | `src/agent/session.ts`、`context.ts`、`model.ts` |
| Domain Skills | 定义旅行任务的操作说明、TypeBox 工具及领域逻辑 | `src/skills/index.ts` 和各领域的 `SKILL.md` |
| Travel Workspace | 维护需求、收藏、候选、住宿选择和多个带版本的行程 | `src/trip/store.ts`、`types.ts`、`routes.ts` |
| Planning Engine | 查询相邻交通、核验停留和通勤时间、建议更短的景点顺序 | `src/planning/` |
| Extensible Providers | 定义地点、路线、天气、地图接口，并装配共享的数据实现 | `src/providers/`、`src/amap/` |

## 目录结构

```text
src/
├── index.ts           CLI
├── config.ts          环境变量与运行配置
├── agent/             Pi 会话、模型、提示词与每轮上下文
├── skills/            行程、景点、交通、住宿、餐饮、天气
├── tools/             复用既有地点、导航、天气、行程与制图工具
├── trip/              会话工作区、版本、行程与交通数据结构
├── planning/         route / schedule / validate / optimize
├── providers/        外部数据契约与装配入口
├── amap/             高德 REST、重试、限流、数据清洗
├── render/           折线投影、SVG 和 Sharp PNG
├── server/           Express、SSE、酒店路由、编辑校验与导出
└── utils/            纯函数
```

## 从一次对话到可编辑方案

1. Express 接收消息并返回 202。Harness 读取最新工作区，使用隐藏的 Pi 自定义消息传入当前方案、需求和住宿，其余方案带标识和版本。
2. 模型调用地点、餐饮或酒店等技能，确定每日主题和停留点。已知旅行需求由 `trip_record_requirements` 增量写入。模型负责说明推荐理由、备选方案和缺失数据。
3. `trip_save_plan` 验证时间重叠和锁定活动，保存后规划相邻交通。Planning Engine 计算最早到达时间、标出交通冲突和未知路段。最近邻排序仅提供建议，首末、固定活动和非景点保持锚定。
4. 同方案版本的路线请求合并，结果附到方案。修改坐标或交通方式会使对应路段重新查询，未变的成功路线在会话内短期复用。晚返回的旧版本结果无法覆盖新方案。
5. 路线 JSON、已保存方案的 PNG 和 ZIP 导出共用折线。后端用 SVG 叠加路线、站点和停留点标注，通过 Sharp 与高德底图合成。原临时行程制图仍可查询地铁出入口。
6. 浏览器可用当前回合标识请求停止。Harness 取消模型和工具执行，会话等当前工具退出后再接收下一轮。
7. 网页 Agent 提交对已选方案的修改时，将草稿和核验结果放入工作区的待确认建议。用户可应用、编辑后应用或拒绝；应用时核对选中方案与基线版本，再计算最终交通。
8. 浏览器可读取新快照。工作区、酒店写入检查工作区版本，行程 PATCH 可携带方案版本；编辑与选中通过状态事件传给界面。

## 技能与住宿

技能文件静态注册。地点搜索与周边搜索由景点、住宿、餐饮共用，工具和 API 返回统一的领域对象。酒店先用城市、片区或周边 POI 检索，再对最多三家酒店比较地铁直线距离、实际样本通勤和可用评分。行政区和候选证据供 Agent 说明推荐理由。住宿选择保存在工作区，并将当前方案的可编辑酒店停留点及首末接驳更新为对应位置。

## 运行与边界

- 会话和工作区默认在进程内，行程每会话保留最多 8 份；服务重启后需重新建立工作区。
- AmapClient 统一限流、超时、重试及数据归一化。Web 跨会话共享 QPS，回合预算默认 48 次、含重试，单次方案计算最多 24 个路段。
- 高德路线为查询时的路网估算。未知交通标为 `unknown`，模型应说明待确认。天气仅覆盖高德支持区域和预报期限。
- 酒店 POI 无实时可订状态与报价，结构化字段为 `availability:"unknown"` 和 `price:null`。工作区选择只记录计划住宿。
- 短期复用发生在会话内。高德底图保留版权标识，地图和外部数据的保存、导出及分发应遵循账户授权和对应服务协议。[开放平台服务协议](https://lbs.amap.com/pages/terms) · [静态地图指南](https://lbs.amap.com/api/webservice/guide/api/staticmaps)
- Pi 进程内嵌及高德 REST 的设计理由见 [ADR-0001](adr/0001-agent-runtime-and-amap-access.md)。HTTP 与流式事件见 [API 文档](api.md)，模型工具见 [工具文档](amap-tools.md)。
