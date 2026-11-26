# 行迹 · 出行规划智能体

基于 [Pi Agent](https://pi.dev) 与高德地图 API 的旅行 / 出行规划智能体。
用户用自然语言描述需求，Agent 调用地点搜索、路径规划、天气等工具，产出可执行的行程方案。

> CS2106《大模型与智能体工程实践》大作业 · 当前阶段：后端 Agent 链路已打通，前端界面待开发。

## 当前能力

- 地点解析：地址 ↔ 坐标（GCJ-02）
- POI 搜索：按城市 / 按周边，支持酒店、餐厅、景点、地铁站等类别
- 路径规划：驾车、步行、骑行、公交地铁（含换乘与票价）
- 天气：未来 4 天预报
- 静态地图：把行程点和真实路线画成 PNG

## 快速开始

环境要求：Node.js ≥ 22.19。

```bash
# 1. 安装依赖
npm install

# 2. 配置密钥
cp .env.example .env
# 编辑 .env：填入 AMAP_KEY（高德控制台 → 应用管理 → Web服务 类型的 Key）
# 如需使用自定义模型网关，再填 LLM_BASE_URL / LLM_API_KEY / LLM_MODEL

# 3. 验证高德链路（6 项接口）
npm run check:amap

# 4. 开始对话
npm run chat

# 或者单次问答
npm run ask -- "帮我规划上海两日游，住外滩附近，预算 2000"
```

模型有两种接法：

- **OpenAI 兼容网关**：在 `.env` 填 `LLM_BASE_URL` / `LLM_API_KEY` / `LLM_MODEL`（课程网关、vLLM、Ollama 均可）
- **Pi 已登录的模型**：不填上面三项，先在终端执行 `pi` 并 `/login`

## 常用命令

| 命令 | 作用 |
|---|---|
| `npm run chat` | 交互式对话（支持 `/help`、`/new`、`/exit`） |
| `npm run ask -- "问题"` | 单次问答 |
| `npm run check:amap` | 检查高德 Key 与各接口连通性 |
| `npm run typecheck` | 类型检查 |
| `npm test` | 单元测试 + 会话装配测试 |
| `npm run build` | 编译到 `dist/` |

## 目录结构

```
src/
├── index.ts        CLI 入口
├── config.ts       环境变量读取与校验
├── amap/           高德协议适配（请求、限流、重试、数据清洗）
├── tools/          Pi 工具定义（8 个）
├── agent/          会话工厂、模型选择、系统提示词
├── utils/          纯函数
└── scripts/        连通性检查等脚本
docs/               架构、工具文档、开发日志、ADR
tests/              测试
```

## 文档

- [工程契约 AGENTS.md](AGENTS.md)：代码规范、提交规范、文档规范（**开发前必读**）
- [架构说明](docs/architecture.md)
- [高德工具文档](docs/amap-tools.md)
- [开发日志](docs/dev-log.md)
- [技术决策记录](docs/adr/)

## 注意事项

- 高德免费 Key 默认 3 QPS，客户端已内置串行限流与重试，不要绕过 `AmapClient` 直接发请求。
- 所有坐标均为 GCJ-02，和 GPS/WGS84 混用会偏移 300–500 米。
- 静态地图底图版权归高德所有，请保留水印，不要对外分发。
- `.env` 含密钥，已被 `.gitignore` 忽略，**永远不要提交**。