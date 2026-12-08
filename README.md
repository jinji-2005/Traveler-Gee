<div align="center">

<img src="public/brand/icon.svg" width="96" alt="奇迹行者" />

# 奇迹行者

**一句话说出想去哪儿，拿到一份能直接出发的行程。**

基于 [Pi Agent](https://pi.dev) 与高德开放平台的出行规划智能体

![Node](https://img.shields.io/badge/Node.js-%E2%89%A522.19-3c873a)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6)
![Pi SDK](https://img.shields.io/badge/Pi_SDK-1.6.1-23201c)
![Data](https://img.shields.io/badge/数据-高德开放平台-1677ff)

<img src="docs/assets/demo.webp" width="900" alt="奇迹行者演示：输入需求 → 出发前确认 → 生成行程 → 在地图上查看站点与逐段路线" />

<sub>真实录屏：等待模型的部分已快进 · <a href="docs/assets/demo.mp4">1600×1000 高清视频</a></sub>

</div>

## 功能

- **对话式规划**：进度栏实时显示最新思考和工具调用，点击可展开查看。信息不全时弹出「出发前确认」选项卡
- **真实数据**：地点、酒店、餐厅、驾车 / 步行 / 骑行 / 地铁路线和天气全部来自高德实时接口
- **餐饮推荐**：按菜系、人均区间和饭点找附近餐厅，返回评分、人均、营业时间、招牌菜和距离
- **地图 + 时间轴**：按天画出真实路线；点站点看实景图，点任一段交通，地图聚焦并给出线路、出入口、耗时和票价
- **可编辑的方案**：直接改时间、地点、停留时长，自动检测时间冲突并一键顺延；改完同步给 Agent 继续优化
- **多方案对比**：「给我两套方案」会生成多个标签页，比较后采纳其中一套
- **导出**：单文件 HTML，内嵌底图、路线、地点实景图和时间轴，离线也能切天、点地点定位、拖拽缩放、点图看全屏大图；手机端支持单指拖动、双指捏合与图片全屏查看

| 出发前确认 | 地图与行程方案 |
|---|---|
| <img src="docs/assets/02b-ask.jpg" alt="出发前确认选项卡" /> | <img src="docs/assets/03-plan.jpg" alt="地图与行程方案" /> |

## 快速开始

需要 Node.js ≥ 22.19，先用 `node -v` 确认（版本不够可用 `nvm install 22`）。

**1. 装依赖并准备配置文件**

```bash
npm install
cp .env.example .env
```

**2. 申请高德 Key —— 要两个，用途不同**

在 [高德开放平台控制台](https://console.amap.com/dev/key/app) 创建应用后添加 Key：

- 类型选 **Web 服务** → 填 `AMAP_KEY`。地点、路线、天气都走它，没有它服务起不来。
- 类型选 **Web 端（JS API）** → 填 `AMAP_JS_KEY`，再把同一个 Key 的「安全密钥」填进 `AMAP_JS_SECURITY_CODE`。它只负责网页里的可交互地图；不填也能跑，地图会降级成 SVG 示意图。

**3. 配置模型**

在 `.env` 里填任意 OpenAI 兼容网关的三项，例如：

```bash
LLM_BASE_URL=https://api.deepseek.com/v1
LLM_API_KEY=<你的密钥>
LLM_MODEL=deepseek-chat
```

三项都留空时，会沿用 Pi 已登录的模型（先运行 `pi`，用 `/login` 登录一个提供商）。

网页支持在消息里带图片（选图、粘贴或拖入）。要启用它，把 `LLM_MODEL` 换成视觉模型并设置
`LLM_INPUT=text,image`；视觉模型在另一套端点时，再补 `LLM_VISION_BASE_URL / LLM_VISION_API_KEY /
LLM_VISION_MODEL`。不配置时带图请求会收到明确的中文提示，不会悄悄丢图。

**4. 验证高德链路**

```bash
npm run check:amap
```

依次检查地理编码、POI 搜索、驾车、公交地铁、天气、静态地图，全部正常时输出 `6/6 项通过`。某项失败会打印高德的错误码与原因，按提示换 Key 类型或确认配额。

**5. 启动**

```bash
npm run web            # 打开 http://127.0.0.1:3000
```

第一次用直接在输入框写一句需求，例如「周六去苏州一天，两个人，想逛园林和吃面，晚上回上海」。信息不全时 Agent 会先弹出「出发前确认」选项卡，选完才开始规划。方案出现在右侧时间轴，地图按天画出真实路线；时间、地点、停留时长都能直接改，改完自动重算交通并检测冲突，也可以一键导出可交互行程页。

## 桌面版

不想开终端的话，可以直接打包成桌面应用（Electron）：

```bash
npm run app:build:mac    # macOS → release/*.dmg
npm run app:build:win    # Windows → release/*.exe
```

安装后双击即可使用，窗口里就是完整的 Web 端；本地服务由主进程拉起，端口自动分配。构建细节、签名与分发限制见 [桌面版说明](docs/desktop.md)。

## 配置

| 变量 | 必填 | 说明 |
|---|---|---|
| `AMAP_KEY` | 是 | 高德「Web 服务」Key，在 [高德开放平台控制台](https://console.amap.com/dev/key/app) 申请 |
| `LLM_BASE_URL` / `LLM_API_KEY` / `LLM_MODEL` | 否 | 任意 OpenAI 兼容网关；不填则使用 `pi` 中 `/login` 过的模型 |
| `LLM_INPUT` / `LLM_VISION_*` | 否 | 图片输入：`LLM_INPUT=text,image` 声明主模型支持视觉；视觉模型在另一套端点时再填 `LLM_VISION_BASE_URL` / `LLM_VISION_API_KEY` / `LLM_VISION_MODEL` |
| `AMAP_JS_KEY` / `AMAP_JS_SECURITY_CODE` | 否 | 高德「Web 端（JS API）」Key 与安全密钥，用于可交互地图，在 [高德开放平台控制台](https://console.amap.com/dev/key/app) 申请；不填时降级为 SVG 示意图 |
| `WEB_HOST` / `WEB_PORT` | 否 | 默认 `127.0.0.1:3000` |

完整列表见 [`.env.example`](.env.example)。

## 工作原理

<img src="docs/assets/architecture.svg" alt="奇迹行者架构：浏览器 → Express → Agent Harness → Domain Skills → Providers / amap → 高德与大模型" />

模型负责理解需求和编排，工具层只做参数校验和结果裁剪，高德协议细节全部收在 `src/amap/`，
换地图供应商只需改这一层。详见 [架构说明](docs/architecture.md)。

## 开发

```bash
npm run typecheck && npm test
```

动手前先读 [AGENTS.md](AGENTS.md)（工程契约：目录边界、提交与 PR 规范）。
其他文档：[HTTP 与 SSE 接口](docs/api.md) · [工具说明](docs/amap-tools.md) · [开发日志](docs/dev-log.md) · [ADR](docs/adr/)

## 注意

**能力边界**（提问前先看这里，能省一轮来回）：

- **只规划中国大陆和港澳**。台湾及境外目的地没有可用的高德数据，问到时会直接说明无法回答，不会拿模型记忆凑一份行程；一句话里境内境外都有时，只回答境内部分。
- **单套方案最多 7 天、每天最多 15 个停留点**（每天 3–5 个主要目的地体验最好）。要求更长或排得更密时，Agent 会先说明上限，再给一份可执行的缩减版，并建议把剩下的部分拆成第二套方案，不会悄悄删掉你的需求。
- **一个回合最多 48 次高德请求，地图一次最多规划 24 段路线**。额度用完或路段被截断时会明确告诉你，不会假装查过。
- **不代订、不保价**：酒店没有实时房态与报价，门票、班次、营业时间以官方为准；路线耗时是高德查询时的路网估算。

其他约定：

- 坐标统一为 GCJ-02，与 GPS（WGS84）混用会偏移 300–500 米。
- 高德免费 Key 默认 3 QPS，请求都要走 `AmapClient` 的限流队列。
- 地图底图版权归高德所有，请保留水印。
