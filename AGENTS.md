# AGENTS.md

这份文件是本仓库的**工程契约**：既给人看，也给 AI 编码助手看。
任何改动（人或 Agent）都必须先读完本文件，再动代码。

> Pi / OpenClaw 会在会话启动时自动加载项目根目录的 `AGENTS.md`，所以这里的规则同样约束 AI 的产出。

---

## 1. 项目定位

- 课程：上海交通大学 CS2106《大模型与智能体工程实践》大作业
- 题目：基于 Pi Agent 的**出行 / 旅行规划智能体**
- 数据源：高德开放平台 Web 服务 API（地点、酒店、餐厅、地铁、路线、天气、静态地图）
- 当前阶段：**后端 Agent 链路 + 工具层**。前端可视化界面尚未开始，接口预留在 `docs/architecture.md`。

设计目标不是「能跑」，而是「一句话能说清楚每个模块为什么存在」。

---

## 2. 技术栈与目录

| 层 | 选型 | 说明 |
|---|---|---|
| 运行时 | Node.js ≥ 22.19 | Pi 的硬性要求 |
| 语言 | TypeScript（strict） | 不用 `any` 糊弄类型 |
| Agent 运行时 | `@earendil-works/pi-coding-agent`（SDK 模式） | 进程内嵌入，不用 CLI 子进程 |
| 地图数据 | 高德 Web 服务 REST API | 不用 MCP，理由见 `docs/adr/0001-*.md` |
| 测试 | `node:test` + `tsx` | 不引入 jest/vitest |

```
CS2106/
├── AGENTS.md              # 本文件：工程契约
├── README.md              # 快速开始
├── src/
│   ├── index.ts           # CLI 入口（REPL / 单次问答）
│   ├── config.ts          # 环境变量读取与校验
│   ├── amap/              # 高德协议适配层（只关心 HTTP 与数据形态）
│   │   ├── client.ts      # 请求、QPS 限流、重试、错误码
│   │   ├── normalize.ts   # 高德脏数据 → 干净的领域对象
│   │   └── types.ts       # 领域类型（GCJ-02 坐标等）
│   ├── tools/             # Pi 工具层（只做参数校验 + 调用 + 结果整形）
│   ├── agent/             # 编排层（会话、模型、系统提示词）
│   ├── utils/             # 无业务含义的纯函数
│   └── scripts/           # 一次性脚本（连通性检查等）
├── tests/                 # 单元测试与装配测试
├── docs/                  # 架构、工具文档、开发日志、ADR
└── data/                  # 运行期产物（已 gitignore）
```

**依赖方向只能自上而下**：
`tools` → `amap` → `types`；`agent` → `tools`；`amap` 不得反向依赖 `tools` 或 `agent`。

---

## 3. 模块边界（最容易写乱的地方）

| 目录 | 该做 | 不该做 |
|---|---|---|
| `amap/` | 拼 URL、限流、重试、把高德字段转成领域对象 | 判断「用户想住哪」、拼提示词 |
| `tools/` | 定义参数 schema、校验、错误提示、裁剪返回体积 | 直接 `fetch`、处理高德错误码 |
| `agent/` | 模型选择、系统提示词、会话生命周期 | 写具体业务查询逻辑 |
| `utils/` | 纯函数，无副作用，无外部依赖 | 发请求、读文件 |

判断标准：**如果换一个地图供应商，哪些文件要改？** 只有 `amap/` 要改，其余不动。

---

## 4. 代码规范

### 4.1 类型

- `tsconfig` 已开启 `strict` + `noUncheckedIndexedAccess`，不要用 `!` 非空断言绕过。
- **禁止 `any`**。外部不可信数据一律 `unknown`，在 `normalize.ts` 里用 `asObject` / `asText` / `asNumber` 收窄。
- 高德返回的空字段可能是 `""`、`[]`、`null`，一律先过归一化函数，不要在业务代码里写 `value === "" || Array.isArray(value)`。

### 4.2 命名

- 文件：`kebab-case.ts`（如 `search-nearby.ts`）
- 类型 / 类：`PascalCase`
- 函数 / 变量：`camelCase`
- 工具名：`amap_<动词>_<名词>`，全部小写下划线，如 `amap_search_poi`
- 常量：`SCREAMING_SNAKE_CASE`

### 4.3 错误处理

- 高德相关错误统一抛 `AmapError`，必须带 `infocode`，便于排查配额 / 限流问题。
- 工具内部**不要 try-catch 后返回「出错了」文本**。直接让异常抛出，Pi 会把它转成模型的错误结果，模型才能自我纠正。
- 错误信息用中文，写清楚「怎么修」，例如：`公交/地铁规划需要提供起点城市的 citycode，例如上海为 021`。
- 不要吞异常，不要 `catch {}`。

### 4.4 注释

- 注释解释**为什么**，不解释**是什么**。
- 对外导出的函数 / 类型必须有 JSDoc 一句话说明用途。
- 中文注释，技术名词保留英文。

### 4.5 安全

- 密钥只从环境变量读取，**不得出现在任何被 git 跟踪的文件里**（包括注释、示例、测试）。
- 日志里不得打印完整 Key；需要确认时只打印后 4 位。
- `.env` 已在 `.gitignore` 中，`.env.example` 只放占位符。

### 4.6 新增一个高德工具的完整清单

1. `src/amap/client.ts` 增加对应接口方法（如果还没有），返回归一化后的领域对象。
2. `src/tools/<name>.ts` 新建工具，用 `defineTool`，写清楚 `description`（给模型看）。
3. `src/tools/index.ts` 注册。
4. `docs/amap-tools.md` 补一行参数与返回说明。
5. `tests/session.test.ts` 的 `EXPECTED_TOOLS` 增加工具名。
6. 跑 `npm run typecheck && npm test && npm run check:amap`。

---

## 5. 提交规范

采用 [Conventional Commits](https://www.conventionalcommits.org/)，**描述用中文**。

```
<type>(<scope>): <简述>

<可选正文：为什么这么改，而不是改了什么>

<可选脚注：BREAKING CHANGE / 关联 issue>
```

**type**：`feat` `fix` `docs` `refactor` `test` `chore` `perf` `build`

**scope**：`agent` `amap` `tools` `cli` `config` `docs` `deps` `test`

示例：

```
feat(tools): 新增 amap_static_map 静态地图工具
fix(amap): 修复 QPS 超限时未重试的问题
docs(adr): 记录选择 Pi SDK 而非 RPC 的理由
refactor(amap): 把高德脏数据清洗集中到 normalize 层
test(tools): 覆盖公交规划缺少 citycode 的报错分支
```

硬性要求：

- 一个提交只做一件事。格式化、重命名、功能混在一起会被打回。
- 提交前必须通过 `npm run typecheck && npm test`。
- 禁止 `git commit -m "update"`、`"fix"`、`"temp"` 这类无信息量提交。
- 禁止把 `.env`、`node_modules/`、`data/` 提交进去。

---

## 6. 分支与 PR

- `main` 保持可运行。
- 开发分支：`feat/<主题>`、`fix/<主题>`、`docs/<主题>`，例如 `feat/agent-web-api`。
- PR 描述必须包含三块：
  1. **变更**：改了什么，为什么
  2. **验证**：跑了哪些命令，结果如何（贴 `check:amap` 输出更佳）
  3. **影响**：是否影响工具 schema / 提示词 / 文档
- 合并前至少一名组员 review。课程作业不追求形式，但**不要直接 push main**。

---

## 7. 文档规范

`docs/` 是项目的「长期记忆」，代码能表达的东西不要重复写。

| 文件 | 什么时候改 |
|---|---|
| `docs/architecture.md` | 分层、数据流、扩展点发生变化时 |
| `docs/amap-tools.md` | 工具增删改时**必须**同步 |
| `docs/dev-log.md` | 每次有意义的开发结束都追加一条（日期 + 背景 + 变更 + 验证） |
| `docs/adr/NNNN-*.md` | 做了「以后很难改」的技术决策时 |

`docs/dev-log.md` 条目格式：

```md
## 2026-11-26 初始化仓库

- 背景：需要把 Agent 链路先跑通
- 变更：搭建 Pi SDK + 高德工具层，8 个工具
- 验证：npm test 6/6；check:amap 6/6
- 待办：接入课程网关模型、做前端
```

**Agent 协作规则**：完成一次改动后，除了改代码，还要更新对应文档和 dev-log。只改代码不改文档的提交视为未完成。

---

## 8. 验收标准（Definition of Done）

任何功能合并前必须满足：

- [ ] `npm run typecheck` 通过
- [ ] `npm test` 通过
- [ ] 涉及高德接口的改动，`npm run check:amap` 6 项全通过
- [ ] 新增工具已注册、已写文档、已加测试
- [ ] 没有硬编码密钥
- [ ] `docs/dev-log.md` 有对应记录
- [ ] 提交信息符合第 5 节

---

## 9. 给 AI 助手的额外约束

- 动手前先读 `docs/architecture.md` 和相关 ADR，不要凭猜测改结构。
- 不要修改与本任务无关的文件；不要顺手「优化」格式化。
- 新增依赖必须说明理由，并写进 PR 描述。
- 不确定高德接口字段时，先跑 `npm run check:amap` 或查 `docs/amap-tools.md`，不要编造字段名。
- 改动涉及提示词时，必须说明预期行为变化，并在 dev-log 记录。
- 不要为了让测试通过而修改测试断言，除非断言本身就是错的——这种情况下要在提交信息里写清楚。