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

## 2026-11-27 新增路线图渲染工具

**背景**

一图流要能直接看懂整条路线。原来的 `amap_static_map` 只能画一条 `paths`、标注样式不可控；实际输出还生成了大量按点拆分的细节图，噪音大于信息。

**变更**

- 新增 `src/render/projection.ts`：经纬度 → 像素（高德 zoom 等效 Web Mercator zoom+2，已用真实底图标定），并按画布自动选缩放。
- 新增 `src/render/route-map.ts`：生成 SVG 叠加层（编号、步行虚线、地铁实线、换乘标签、图例），用 `sharp` 与高德底图合成 PNG。
- 新增 `src/amap/metro.ts`：地铁站吸附、出入口枚举（POI 类型 `150501`）、最近出入口选择。
- 新增工具 `trip_render_map`：按 `planId + day` 或一组 `stops` 渲染一天的完整路线图；公交段先吸附两端地铁站再规划站到站，接驳步行单独用虚线绘制；只给地铁段标「几号口」。
- `normalizeTransit` 改为多方案择优（地铁段数量优先，其次耗时）。此前 `transits[0]` 常是夜宵公交，会出现「2 公里 50 分钟」。
- 修复静态地图 markers 语法：首字段是尺寸关键字 `small/mid/large`，不是序号，写数字会报 `20003`。
- 系统提示词：出图统一走 `trip_render_map`，明确不再为单个停留点出图。

**验证**

- `npm run demo:map` 输出 1400×1000 PNG：人民广场 → 豫园 → 外滩 → 南京东路。
  人民广场 20 号口进 → 豫园 7 号口出（地铁 8 号线 → 10 号线，3 元），接驳步行 1489 米与 1315 米标为虚线。
- `npm test` 17/17 通过（新增 3 个投影/布局用例，会话装配断言 10 个工具）。
- `npx tsc --noEmit` 通过。

**待办**

- 标签避让目前只是一维下移，点密集时仍可能重叠；下一步做矩形碰撞检测或引线。
- 每个公交段约 5–7 次高德请求，多日行程耗时明显，可加会话级缓存（站名 → 出入口、起终点组合 → 路线）。
- 需要产品侧确认：公交段是否也要显示票价与等车时间；跨城高铁段如何画。

## 2026-11-27 行程表单可编辑 + 总预算

**背景**

产品形态从「终端出文件」转向 Web 为主：用户要在网页上直接改行程，再通过对话继续优化。
只读时间轴不够用，必须能增删地点、调时间、改预算，并且改完 Agent 要知道。

**变更**

- 数据模型：`TripPlan` 增加 `budgetYuan` 与 `revision`；草稿支持带回 `stop.id`，编辑时保留 id，前端勾选状态不丢。
- 存储：新增 `TripPlanStore.update()`，写入事件带 `source: "agent" | "user"`；`null` 可清空预算/摘要。
- 接口：新增 `PATCH /api/sessions/:id/plans/:planId` 与 `GET /api/sessions/:id/places`；
  参数校验集中在 `src/server/plan-patch.ts`（时间、坐标、长度、天数与地点数上限）。
- Agent 同步：用户编辑成功后，服务层把方案快照作为 `trip_plan_updated` 自定义消息注入会话
  （`deliverAs: "nextTurn"`，不触发推理）；Agent 运行期间拒绝编辑（409），避免写入互相覆盖。
- 前端：方案区改为可编辑表单——时间/名称/停留/备注、上下移动、删除、按天添加地点（带 POI 搜索）、总预算；
  停止输入 700ms 后自动 PATCH，标题旁显示「保存中 / 已同步 / 保存失败」。
- 配置：`.env` 增加 `AMAP_JS_KEY`；网页启动时显示「浏览器地图：高德 JS API」。

**验证**

- `npm run typecheck` 通过；`npm test` 20/20 通过（新增存储编辑、预算清空、PATCH 成功/非法参数/未知方案用例）。
- `node --check public/app.js` 通过。
- 真实链路：让 Agent 生成一套「编辑测试」方案，再通过 PATCH 把预算改成 800 元，返回 200；
  非法时间 `25:00` 返回 400 并给出具体字段。

**待办**

- 时间冲突检测（同一地点离开时间晚于下一个到达时间）与一键顺延。
- 拖拽排序、按天批量改时间、预算分类。
- `AMAP_JS_SECURITY_CODE` 尚未配置，JS API 的服务类调用可能报 `INVALID_USER_SCODE`，需要补安全密钥。
- 方案仍只存内存；刷新页面能恢复，但服务重启即丢。

## 2026-11-27 地图交互与 Web UI 优化

**背景**

Web 端要成为主入口：地图不能只是示意图，需要能拖拽、缩放、点选，并与行程表单联动；
移动端也要能用。

**变更**

- 地图标号改为自建 DOM（按天配色），点击标号 ↔ 点击表单行双向选中，选中行与标号同时高亮。
- 修复地图性能问题：去掉 `ResizeObserver` 触发的 `map.resize()` 循环（曾导致一次加载 277 次瓦片请求被取消）；
  只在窗口 resize 时调整。
- 编辑文字（时间/名称/备注）不再重绘地图，只有增删或排序地点才重绘，避免视角被重置。
- SVG 降级模式支持滚轮缩放、拖拽平移、双击复位、点击选中。
- UI：地图高度与操作提示浮层、选中态、停留时长单位「分」、标签吸顶；
  移动端会话区改为 58dvh，新增「看行程 ↓」锚点，窄屏表单自动换行。
- 工具：`trip_render_map` 不再返回绝对路径；提示词禁止在回答里粘贴本地文件路径。
- 开发依赖新增 `puppeteer-core`，用于无头 Chrome 截图与交互回归。

**验证**

- `npm run typecheck` 通过；`npm test` 20/20 通过；`node --check public/app.js` 通过。
- Puppeteer 实测：点击标注后 `selectedRows=1`、`activePins=1`；点击表单行后标注高亮；
  SVG 模式下滚轮缩放把 `transform` 从 none 改为 `scale(1.12)`。
- 1440×900 与 390×844 两种宽度截图检查布局。

**待办**

- 需要补 `AMAP_JS_SECURITY_CODE`，否则 JS API 的服务类调用会报 `INVALID_USER_SCODE`（瓦片显示不受影响）。
- 移动端目前是上下滚动，后续可做「对话 / 行程」分栏切换。
- 地图连线仍是顺序示意，接入真实路线 polyline 需要前端按需调用路径规划接口。
## 2026-11-27 Web 端原型：SSE 对话 + 行程方案页

**背景**

CLI 只能看文本，答辩演示需要地图、时间轴和多方案对比。目标是最小可用原型：复用现有 Agent 与工具层，不重写业务链路。

**变更**

- 新增 `src/trip/`：`TripPlan / TripDay / TripStop` 与内存版 `TripPlanStore`；每会话最多 8 套，首套自动选中，支持按 `planId` 覆盖更新。
- 新增工具 `trip_save_plan`（本地工具）：把定稿行程写成结构化数据；已同步 `docs/amap-tools.md` 与 `EXPECTED_TOOLS`。系统提示词第 8 步要求定稿后必须保存，多套备选分别保存。
- 新增 `src/server/`：Express 5 + SSE。每个浏览器会话一个 Agent，路由见 `architecture.md` 5.1；`GET /api/sessions/:id` 支持刷新后恢复对话与方案。
- 新增 `public/`：原生 HTML/CSS/JS 单页。左侧流式对话与工具状态（中文标签 + 耗时），右侧地图 + 方案标签页；支持勾选地点、采纳方案、按选择发起调整。
- 地图两级方案：配置 `AMAP_JS_KEY` + `AMAP_JS_SECURITY_CODE` 时用高德 JS API；未配置时降级为带编号的 SVG 坐标示意图，不影响演示。
- 配置新增 `web` 段与 `WEB_HOST / WEB_PORT / AMAP_JS_*`；新增依赖 `express`（零配置静态托管 + 路由 + SSE，比手写 `node:http` 省样板）。
- 新增 `tests/trip.test.ts`（存储与工具参数校验）、`tests/web.test.ts`（HTTP 接口）。

**验证**

- `npm run typecheck` 通过；`npm test` 17/17 通过。
- `npm run web` → http://127.0.0.1:3000，DeepSeek 真实对话：
  - 请求「两套上海一日游方案」，50 秒内完成 25 次工具调用、2 次 `trip_save_plan`，页面出现两个方案标签页。
  - 1840 个文本 delta 流式到达，工具状态与耗时正常显示。
- Chrome headless 截图确认：对话 Markdown（含表格）、SVG 地图 7 个编号点、时间轴卡片、方案切换均正常。
- 刷新页面可接回原会话（localStorage + `GET /api/sessions/:id`，历史对话为纯文本重放）。

**待办**

- 申请高德「Web端(JS API)」Key，实测可交互地图（目前只有 SVG 降级路径经过实测）。
- 方案持久化：现在内存态，服务重启即丢失。
- 多方案同屏 diff（距离/耗时/花费并列）与采纳结果回传 Agent。
- SSE 中途刷新只补发「正在进行的一轮」，更早的历史靠会话接口恢复，后续可合并成统一快照接口。

## 2026-11-27 前端改版：真实地图路线 + 只读方案卡片

**背景**

页面第一版能跑，但地图是坐标示意/POI 满屏，方案区像一整块表单，演示效果不理想。目标：地图看起来像真实出行地图，只保留与行程有关的点；方案区默认干净展示，需要时再进入编辑。

**变更**

- 新增 `GET /api/sessions/:id/plans/:planId/legs`：按相邻停靠点调用高德路径规划，≤1.5 km 步行、更远驾车，返回真实 polyline、距离与耗时；按 `planId + revision` 缓存，同一版本并发请求合并，单次最多 24 段。
- 地图改版：`features: ["bg","road"]` 隐藏 POI 与楼宇名，只留道路/水域/轨道；停靠点改为「编号 + 名称」标记；路线按真实折线绘制（步行虚线、驾车实线），并在路段中点标「步行 1.3 公里 · 18 分钟」。高德底图渲染改为矢量模式后 features 才生效，headless 截图需带 GPU。
- 方案区改版：默认只读时间轴（时间、地点、备注、停留、纳入勾选），右上角「编辑」进入编辑态；标题、简介、预算、停靠点、添加地点都在编辑态完成，点「保存方案」一次性 PATCH，保存后 revision 递增并同步给 Agent。
- 去掉顶栏「看行程 ↓」跳转等干扰元素；地图标记名称超过 8 字截断，完整名称放 hover。

**验证**

- `npm run typecheck` 通过；`npm test` 21/21 通过（新增未知方案 legs 404 用例）。
- 真实会话：4 个停靠点生成 3 段路线（驾车 2.3 km / 步行 1.1 km / 步行 377 m），接口耗时 1.1 s。
- Chrome（GPU 矢量渲染）截图确认：底图无无关商家、路线贴道路、路段标签正常；编辑预算 300 元保存后回到只读态并显示「预算 ¥300」。

**待办**

- 远距离路段目前用驾车线，未画地铁/公交；后续可复用 `trip_render_map` 的公交段逻辑，按 polyline 画地铁并标线路名。
- legs 缓存只在进程内，重启后首次打开方案会重新规划（约 1–2 s）。
- 高德安全密钥为空，JS API 目前只用到底图；若后续使用驾车/步行插件，需要在 `.env` 补 `AMAP_JS_SECURITY_CODE`。

## 2026-11-27 地图为主界面：按交通方式分段着色并标注线路、进出站口与耗时

**背景**

用户反馈：行程图上地点名与路段标签互相重叠；地图只区分「步行 / 驾车」，看不出每段是地铁、公交还是打车，也看不到几号口进出。
同时希望地图成为界面重心，聊天窗口不再贴完整行程。

**变更**

- 数据：`TripStop.arriveBy`（7 种交通方式）与 `TripPlan.city`（citycode）；`trip_save_plan` 与网页 PATCH 同步支持。
- 规划：新增 `src/trip/legs.ts`，按 `arriveBy` 调用步行/骑行/驾车/公交接口，结果拆成分段；地铁段补齐两端接驳与最近出入口；
  打车带高德预估费用；铁路无方案时画示意直线并说明。缺省 `arriveBy` 时按距离推断并标记 `inferred`。服务层旧的步行/驾车二选一逻辑删除。
- 高德归一化：busline 按 `type` 判断地铁（原先按名称，会把「85路(…--陆家嘴地铁站)」误判为地铁）；
  每个 segment 只取第一条备选线路（原先会画出平行重复线）；保留每段 polyline、站点坐标、`entrance/exit`；
  `pickBestTransit` 改为「有地铁优先 + 耗时短」，不再按地铁段数打分（会偏向换乘更多的方案）；指定公交时传 `strategy=5` 不乘地铁。
- 前端：布局改为「窄对话 + 大地图 + 方案侧栏」；分段着色、摘要标签、进出站标签、标签避让、路段详情卡片；
  方案面板每站上方显示交通行，点击定位到地图；编辑模式可改交通方式。
- 提示词：新增 `WEB_SURFACE_PROMPT`（仅网页会话追加）——聊天 ≤200 字、不贴时间表；`trip_save_plan` 必须传 `city` 和每站 `arriveBy`；不再调用 `trip_render_map`。
  预期行为变化：网页端聊天回复变短，方案数据带交通方式；CLI 行为不变。
- 导出：zip 里的静态图与 Markdown 行程单同步使用分段数据，写出线路与进出站口。

**验证**

- `npm run typecheck` 通过；`npm test` 30/30 通过（新增 `tests/legs.test.ts` 6 例、`trip.test.ts` 1 例）。
- `npm run check:amap` 6/6 通过。
- 真实高德：上海 6 段样例（步行/地铁/打车/公交）全部算出，地铁段给出「豫园 7号口进 → 南京东路换2号线 → 陆家嘴 5号口出」，耗时约 5 s。
- 无头 Chrome 截图：6 个路段标签全部可见、无重叠，控制台无报错；点击路段后详情卡片与高亮正常。
- 真实模型对话（上海一日游）：回复 344 字无时间表，`trip_save_plan` 带 `city=021`，6 站全部写了 `arriveBy`。

- 底图：保留信息最少的灰白 `whitesmoke`，在 canvas 与标记层之间插一层 `mix-blend-mode: multiply` 的浅青绿底色（`.map-tint`）。
  试过 `macaron` / `normal` / `fresh`，道路与高德自带地铁线色彩太多，干扰路线；`createDefaultLayer({ opacity })` 在 2.0 下对同一 canvas 无效。

**待办**

- SVG 降级地图（未配置 `AMAP_JS_KEY`）仍是按天直线连点，未区分交通方式。
- 地铁站查询按停靠点缓存，但每段仍需 3–5 次高德请求；多日长行程首次加载偏慢，可考虑分天懒加载。

## 2026-11-27 网页按天切换 + 地铁分段标注

**变更**

- 结果区顶部新增「第一天 / 第二天」切换，地图与方案区同时只展示当前一天；切换时地图按当天停靠点重新取景。
- 方案区每天顶部新增「当天路线」概览：每段显示线路徽标、上/下车站与出入口、站数、耗时、票价，点击可在地图上高亮并缩放到该段。
- 地图地铁折线按线路真实配色绘制（8 号线蓝、10 号线紫、12 号线绿等），保留「X号口进/出」「换X号线」标注。
- 路段数据复用 `src/trip/legs.ts` 已有的 subway/bus/railway 分段，本次只改前端消费方式。

**验证**

- 两天方案（6 站，含 8/10/12 号线与 71 路）实测：第一天 3 个点、第二天 4 个点切换正常；路线接口约 11.7 秒。
- 截图确认：地图只画当天路线，方案区只列当天时间轴，路线概览与地图标签一致。

**待办**

- 高德 transit 只返回站到站坐标，地铁折线目前是站间直线；要贴轨道形状需要另接线路几何数据。

## 2026-11-27 方案时间线：交通说明放到两站之间

**变更**

- `public/app.js`：只读方案里，每段交通说明不再贴在下一站名称上方，而是作为单独一行（`renderLegRow`）插在两个停靠点之间，
  圆点用该段交通方式的颜色，视觉上属于「上一站 → 下一站」；点击仍会在地图上高亮并缩放到该段。编辑模式不显示。
- `public/style.css`：新增 `.leg-row` / `.leg-dot`，与停靠点共用时间线网格。

**验证**

- 打包 PR 前在暂存快照里跑无头 Chrome：方案面板每两站之间各一行交通说明，点击联动地图正常，控制台无报错。

## 2026-11-27 时间冲突检测与一键顺延

**背景**

网页方案只校验 `HH:mm` 格式，不校验时间前后矛盾：「13:00 停留 120 分钟」和「下一站 14:00」
可以同时保存成功、页面没有任何提示。用户在编辑态调时间或停留时长时最容易撞到，此前已记在 dev-log 待办。

**变更**

- 新增 `public/schedule.js`：无 DOM 依赖的纯函数——`parseClock / formatClock / leaveMinutes`、
  `detectDayConflicts`、`detectPlanConflicts`、`shiftStopsFrom`、`describeConflict`；前端与 node:test 共用。
- 前端（适配当前「只读时间轴 + 编辑草稿态」）：
  - 只读态：方案头显示「⚠ N 处时间冲突」，冲突行时间标红并显示说明与「顺延 N 分钟」；
    点按钮直接进入编辑草稿、把后续停留点整体后移，不写服务端。
  - 编辑态：冲突行高亮并显示同一提示；点按钮只改草稿，用户点「保存方案」后才 PATCH。
  - 到达时间/停留时长的 `change` 事件会重新计算冲突提示。
- 工程：`tsconfig.test.json` 打开 `allowJs`；新增 `tests/schedule.test.ts` 8 个用例。
- 文档：README 能力列表、`docs/architecture.md` 5.2 补充说明。

**验证**

- `npm run typecheck` 通过；`npm test` 38/38 通过（新增 8 个）。
- 新 UI 浏览器端到端（种子服务 + headless Chrome，真实 config 但方案不经过模型）：
  构造「13:00 停留 120 分钟 → 14:00 南京路」，只读态显示 1 处冲突、文案「相差 60 分钟」；
  点「顺延 60 分钟」→ 进入编辑态、时间变为 15:00 / 16:00、出现「保存方案」；
  点保存 → PATCH 成功（revision 1→2）、回到只读态、冲突清零、无 console/page 错误。

**待办**

- 交通耗时冲突（到达间隔小于 `src/trip/legs.ts` 算出的真实耗时）可复用已有 legs 数据做「赶不上」提示。
- 顺延跨过 23:59 时按 24 小时取模，多日行程需要跨天策略。
- 服务端 `PATCH` 目前只校验格式、不拒绝冲突；是否保存时阻塞需要和 `feat/plan-validation` 分支对齐。
