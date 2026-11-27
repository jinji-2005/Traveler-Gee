# 行迹 · 出行规划智能体

基于 [Pi Agent](https://pi.dev) 与高德地图 API 的旅行 / 出行规划智能体。
用户用自然语言描述需求，Agent 调用地点搜索、路径规划、天气等工具，产出可执行的行程方案。

> CS2106《大模型与智能体工程实践》大作业 · 当前阶段：CLI 与 Web 端（流式对话 + 地图 + 行程方案）均已可用。

## 当前能力

- 地点解析：地址 ↔ 坐标（GCJ-02）
- POI 搜索：按城市 / 按周边，支持酒店、餐厅、景点、地铁站等类别
- 路径规划：驾车、步行、骑行、公交地铁（含换乘与票价）
- 天气：未来 4 天预报
- 静态地图：把行程点和真实路线画成 PNG
- Web 端：流式对话、可交互地图（拖拽/缩放/点选定位，无 Key 时 SVG 降级）、行程时间轴、多方案对比与采纳；点击地图上的地点可查看多张高德 POI 图片，支持缩略图切换与全屏放大
- 行程编辑：网页上直接改时间/地点/停留/备注、增删与排序、设置总预算，改完自动同步给 Agent 继续优化；自动检测时间冲突并支持一键顺延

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

# 5. 启动网页版（默认 http://127.0.0.1:3000）
npm run web
```

网页里的可交互地图需要**单独申请**一个高德「Web端(JS API)」Key，填入 `.env` 的
`AMAP_JS_KEY` 与配套的 `AMAP_JS_SECURITY_CODE`。不填也能用：地图会降级为带编号点的
SVG 坐标示意图，行程时间轴、多方案对比等其余功能不受影响。

模型有两种接法：

- **OpenAI 兼容网关**：在 `.env` 填 `LLM_BASE_URL` / `LLM_API_KEY` / `LLM_MODEL`（课程网关、vLLM、Ollama 均可）
- **Pi 已登录的模型**：不填上面三项，先在终端执行 `pi` 并 `/login`

## 常用命令

| 命令 | 作用 |
|---|---|
| `npm run chat` | 交互式对话（支持 `/help`、`/new`、`/exit`） |
| `npm run ask -- "问题"` | 单次问答 |
| `npm run web` | 启动网页版（Express + SSE），默认 `127.0.0.1:3000` |
| `npm run check:amap` | 检查高德 Key 与各接口连通性 |
| `npm run typecheck` | 类型检查 |
| `npm test` | 单元测试 + 会话装配 + HTTP 接口测试 |
| `npm run build` | 编译到 `dist/` |

## 目录结构

```
src/
├── index.ts        CLI 入口
├── server/         Web 服务（REST + SSE 事件流）
├── config.ts       环境变量读取与校验
├── amap/           高德协议适配（请求、限流、重试、数据清洗）
├── trip/           行程方案类型与内存存储（TripPlanStore）
├── tools/          Pi 工具定义（10 个）
├── agent/          会话工厂、模型选择、系统提示词
├── utils/          纯函数
└── scripts/        连通性检查等脚本
public/             前端单页（原生 HTML/CSS/JS，无构建）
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