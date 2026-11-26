# 开发日志

> 规则：每次有实际产出的开发结束都追加一条。倒序不一定，按时间正序排列，最新在最下面。
> 没写进这里的改动，等于没发生。

## 2026-11-26 仓库初始化与 Agent 链路打通

**背景**

大作业启动，需要先有一个能跑的最小闭环：用户提问 → 模型决定调用工具 → 高德返回真实数据 → 模型输出行程。
前端暂时不做，先把后端和工具层做扎实。

**变更**

- 工程骨架：TypeScript + Node 22 + `tsx`，`strict` + `noUncheckedIndexedAccess`。
- 接入 Pi SDK（`@earendil-works/pi-coding-agent@1.6.1`），用 `createAgentSession` 进程内嵌入，不走 RPC。
- 高德协议层 `src/amap/`：
  - 全局串行 QPS 队列（默认 3 QPS），指数退避重试，`AmapError` 携带 `infocode`。
  - `normalize.ts` 统一处理高德返回的 `""` / `[]` / 缺失字段。
  - 覆盖 geocode、regeo、place text、place around、place detail、driving、walking、bicycling、transit、weather、staticmap。
- 工具层 `src/tools/`：8 个工具（geocode、regeo、search_poi、search_nearby、poi_detail、plan_route、weather、static_map），统一用 `defineTool` 定义参数 schema。
- 会话层 `src/agent/`：模型运行时注册 OpenAI 兼容供应商、旅行专用系统提示词、会话工厂。
- CLI：交互模式、单次问答、工具调用实时打印。
- 文档：`AGENTS.md`（工程契约）、`README.md`、`docs/architecture.md`、`docs/amap-tools.md`、本日志、ADR-0001。
- 测试：6 个用例，其中 1 个是会话装配测试（断言 8 个工具全部激活、系统提示词生效）。

**验证**

- `npm run typecheck`：通过。
- `npm test`：6/6 通过。
- `npm run check:amap`：6/6 通过（geocode / place text / driving / transit / weather / staticmap），
  上海中山东一路 → 虹桥站，驾车 22.4 km / 75 分钟，地铁 21.2 km / 52 分钟。
- 静态地图实际出图 1024×1024，水印正常。
- 端到端联调：用本地 mock 的 OpenAI 兼容服务模拟模型发起 `amap_geocode` 调用，
  链路「模型 → 工具 → 高德 → 工具结果 → 模型」完整跑通，工具实际执行耗时 76 ms，
  模型最终基于真实坐标作答。

**待办**

- 接入课程网关模型（`LLM_BASE_URL` / `LLM_API_KEY` / `LLM_MODEL`），跑一轮真实多轮对话，
  观察多工具串联（搜索 → 路线 → 天气 → 出图）的表现。
- Web 服务层 + SSE 事件流。
- 前端可视化（地图轨迹、行程卡片）。
- 行程状态对象 `TripPlan` 的读写工具。

**备注**

- 高德 Key 是本机已有的 Web 服务 Key，只在本地 `.env` 中使用，未提交。
- 静态地图实测 512×512 约 310 KB，注意 `data/` 的磁盘占用。

## 2026-11-26 细化提交与 PR 规范

**背景**

组内协作需要一个统一标准，否则容易出现「一个 PR 里塞三件事」、review 无从下手的情况。

**变更**

- 重写 `AGENTS.md` 第 6 节：分支命名、**一个 PR 只实现一个基本功能**（≤ 400 行有效改动）、标准流程、PR 描述六要素、review 关注点、squash merge 规则。
- 新增 `.github/PULL_REQUEST_TEMPLATE.md`，包含变更、原因、验证、影响面、风险回滚、文档测试和 reviewer 清单。

**验证**

- 纯文档改动，`npm run typecheck` 与 `npm test` 不受影响。
- 模板字段与 `AGENTS.md` 第 8 节验收标准保持一致。

**待办**

- 第一次真实 PR 时验证模板是否够用，不够再补字段。