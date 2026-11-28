# 高德工具文档

工具层是模型与高德 API 之间的唯一通道。工具定义在 `src/tools/` 与 `src/skills/<domain>/`，注册表在 `src/skills/index.ts`（`src/tools/index.ts` 仅保留兼容导出）。
**增删改工具后，必须同步更新本文件。**

## 1. 工具总览

| 工具名 | 用途 | 主要参数 | 典型场景 |
|---|---|---|---|
| `amap_geocode` | 地址 → 坐标 | `address`, `city?` | 把「外滩」变成坐标，顺带拿 `citycode` |
| `amap_regeocode` | 坐标 → 地址 | `location` | 「我现在这个位置是哪儿」 |
| `amap_search_place` | 地点联想（输入提示） | `keywords`, `city?`, `location?`, `radiusMeters?`, `limit?` | 用户只说模糊地点名时挑候选 |
| `amap_search_poi` | 城市内搜 POI | `keywords`, `city?`, `category?`, `limit?` | 找酒店、餐厅、景点 |
| `amap_search_nearby` | 周边搜 POI | `location`, `keywords?`, `category?`, `radiusMeters?`, `limit?` | 「酒店附近有什么吃的」 |
| `amap_search_food` | 按菜系/人均区间/饭点找餐厅 | `location`, `city?`, `cuisine?`, `mealTime?`, `budgetMin?`, `budgetPerPerson?`, `radiusMeters?`, `limit?` | 「附近人均一百多的午饭吃什么」 |
| `amap_poi_detail` | POI 详情 | `id` | 补电话、营业时间、评分 |
| `amap_plan_route` | 路径规划 | `origin`, `destination`, `mode`, `city?`, `cityd?` | 算距离、耗时、换乘 |
| `amap_weather` | 天气预报 | `city` | 排行程前看天气 |
| `amap_static_map` | 生成地图 PNG | `center?`, `markers?`, `path?`, `zoom?`, `width?`, `height?` | 给方案配一张行程图 |
| `trip_save_plan` | 保存结构化行程并核验交通 | `operation`, `target?`, `title`, `summary?`, `days[]` | 写入网页，返回排程核验结果 |
| `trip_render_map` | 渲染一天的完整路线图（本地工具，底层调用高德） | `target?`/`stops`, `day?`, `city?`, `mode?`, `width?` | 方案定稿后出一张主图，标注线路、站点与出入口 |
| `ask_user` | 向用户确认关键信息（本地工具，仅网页端） | `questions[]`: `{ question, options[] }` | 人数、预算、交通偏好缺失时，做成网页选项卡 |

`category` 取值：`any` `hotel` `restaurant` `attraction` `subway` `shopping`
（映射到高德分类码，见 `src/tools/poi-categories.ts`）

## 2. 通用约定

- 坐标：`"经度,纬度"`，GCJ-02，最多 6 位小数。
- 距离单位：米。时间单位：秒。金额单位：元。
- 所有工具返回 JSON 文本，字段名为 camelCase；原始高德字段已在 `normalize.ts` 中转换。
- 工具失败时抛出异常，Pi 会把它作为错误结果交给模型；错误信息包含修复建议。
- 单次返回条数上限 25（高德单页上限），规划步骤最多返回 30 步。
- 数据只覆盖中国大陆与港澳。`amap_geocode`、`amap_search_poi`、`amap_weather` 遇到境外地名会抛边界错误（名单与话术见 `src/utils/scope.ts`），模型应直接回复边界话术，不要重试。

## 3. 工具明细

### 3.1 `amap_geocode`

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `address` | string | 是 | 结构化地址或地点名 |
| `city` | string | 否 | 限定城市，地址已含城市时可省略 |

返回：

```json
{
  "query": "外滩",
  "count": 1,
  "results": [
    {
      "formattedAddress": "上海市黄浦区中山东一路",
      "location": { "lng": 121.489968, "lat": 31.238949 },
      "province": "上海市",
      "city": "上海市",
      "district": "黄浦区",
      "adcode": "310101",
      "citycode": "021",
      "level": "兴趣点"
    }
  ]
}
```

> `citycode` 是公交/地铁规划的必填参数，规划前先记下来。`count=0` 时换更完整的地址或指定城市。

### 3.2 `amap_regeocode`

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `location` | string | 是 | `"经度,纬度"` |

返回 `address` 对象：`formattedAddress`、`location`、`province`、`city`、`district`、`township`、`street`、`adcode`。

### 3.3 `amap_search_poi`

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `keywords` | string | 是 | — | 搜索词，如「全季酒店」「本帮菜」 |
| `city` | string | 否 | — | 限定城市，传入后开启 citylimit |
| `category` | string | 否 | `any` | POI 类别 |
| `limit` | integer | 否 | 10 | 1–25 |

返回 `pois` 数组，字段：`id`、`name`、`location`、`type`、`typecode`、`address`、`tel`、`city`、`district`、`distanceMeters`、`rating`、`costYuan`、`openTime`、`photoUrl`、`tag`。

> `rating` / `costYuan` / `openTime` 仅部分 POI 有，缺失时不返回该字段。

### 3.4 `amap_search_nearby`

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `location` | string | 是 | — | 中心点坐标 |
| `keywords` | string | 否 | — | 关键词；只按类别筛选时可省略 |
| `category` | string | 否 | `any` | POI 类别 |
| `radiusMeters` | integer | 否 | 2000 | 10–50000 |
| `limit` | integer | 否 | 10 | 1–25 |

返回结构同 `amap_search_poi`，其中 `distanceMeters` 表示距中心点的距离。

### 3.5 `amap_poi_detail`

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `id` | string | 是 | 搜索结果里的 POI ID |

返回 `poi` 对象。用于补全搜索结果里没有的电话、营业时间、图片。

### 3.6 `amap_plan_route`

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `origin` | string | 是 | 起点坐标 |
| `destination` | string | 是 | 终点坐标 |
| `mode` | string | 是 | `driving` / `walking` / `bicycling` / `transit` |
| `city` | string | transit 必填 | 起点城市 `citycode`，如上海 `021` |
| `cityd` | string | 否 | 终点城市 `citycode`，默认同 `city` |

返回：

```json
{
  "mode": "transit",
  "distanceMeters": 21157,
  "distanceText": "21.2 公里",
  "durationSeconds": 3120,
  "durationText": "52 分钟",
  "transfers": 0,
  "costYuan": 5,
  "walkingDistanceMeters": 800,
  "legs": [
    { "mode": "walk", "description": "步行 300 米", "distanceMeters": 300 },
    { "mode": "subway", "description": "地铁2号线：南京东路 → 虹桥火车站", "lineName": "地铁2号线", "fromStop": "南京东路", "toStop": "虹桥火车站", "stopCount": 10 }
  ],
  "steps": [],
  "stepsTruncated": false,
  "polyline": "121.48,31.23;..."
}
```

- `steps` 只对 driving / walking / bicycling 有值，最多 30 步。
- `legs` 只对 transit 有值，按顺序描述步行与乘车段。
- `polyline` 可直接传给 `amap_static_map` 的 `path`。

### 3.7 `amap_weather`

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `city` | string | 是 | 城市名或 adcode |

返回 `report`：`city`、`province`、`reportTime`、`days[]`（未来 4 天，含白天/夜间天气、气温、风向风力）、`live`（实况，可能为空）。

### 3.8 `amap_static_map`

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `center` | string | 否 | — | 地图中心；与 `markers`/`path` 至少提供一个 |
| `zoom` | integer | 否 | 12 | 3–18 |
| `width` / `height` | integer | 否 | 512 | 64–1024，超出会被裁剪 |
| `markers` | array | 否 | — | 最多 10 个 `{ location, label?, color? }` |
| `path` | string[] | 否 | — | 按顺序连成一条路线 |

返回：

```json
{
  "filePath": "data/map-1764140000000.png",
  "absolutePath": "/…/data/map-1764140000000.png",
  "bytes": 310132,
  "markerCount": 3,
  "pathPointCount": 120,
  "notice": "地图底图版权归高德所有，请保留水印，不要用于对外分发。"
}
```

限制（来自高德静态地图接口）：

- 每边最大 1024，`scale` 固定为 2（高清）。
- 只支持一条 `paths`，第二条会被静默忽略。
- 不给 `center` 时按标注点自动取景；给了 `center` 则严格按 `zoom` 渲染。
- 底图左下角带高德水印，不要裁剪。

### 3.9 `trip_save_plan`（本地工具，核验交通时调用高德）

把模型定稿的行程写成结构化数据，存进当前会话的 `TripPlanStore`；网页据此渲染时间轴、地图和方案标签页。

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `operation` | string | 是 | `create` 新建，`update` 修改 |
| `target` | `"current"` 或 `{ title: string }` | 更新必填 | 当前选中或完整标题唯一匹配的方案 |
| `title` | string | 是 | 方案标题，≤ 60 字 |
| `summary` | string | 否 | 一句话概括，≤ 240 字 |
| `city` | string | 否 | 行程主城市 citycode（如上海 `021`），网页地图规划地铁/公交时使用；传城市名会报错 |
| `days` | array | 是 | 1–7 天，每天 `{ label, date?, stops[] }` |
| `days[].stops` | array | 是 | 每天 1–15 个，`{ time, name, location, kind?, stayMinutes?, arriveBy?, note? }` |

`kind` 取值：`start` `sight` `food` `hotel` `transport` `other`（默认 `sight`）。

`arriveBy`（从上一站到本站的交通方式）取值：`walking` `bicycling` `subway` `bus` `taxi` `driving` `railway`。
第一站传了也会被忽略；缺省时网页按直线距离推断（≤1.5 km 步行，否则有 `city` 走地铁、没有则打车），图上用虚线边框标签提示「推断」。

返回：

```json
{
  "title": "外滩豫园经典一日游",
  "dayCount": 1,
  "stopCount": 4,
  "message": "行程已保存并同步到网页…"
}
```

约定：

- 多套备选方案分别以 `create` 保存。修正其中一套时用 `update`，通过当前选中方案或唯一完整标题定位。目标缺失或同名时报错。
- 核验阶段取消或抛错时，草稿未写入。核验完毕后保存方案，交通冲突或待查路段会附在排程摘要里。
- `time` 必须是 `HH:mm`；`location` 必须是 GCJ-02 的「经度,纬度」，取自前面的高德工具结果。
- 只存行程骨架，交通耗时写进 `note`，不要在停留点里塞大段路线说明。

### 3.10 `trip_render_map`（本地工具，底层调用高德）

把一天的行程渲染成一张 PNG 路线图：编号站点、步行虚线、地铁实线，以及每段的线路名、上下车站和最近出入口。

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `target` | `"current"` 或 `{ title: string }` | 否 | 当前选中方案 | 与 `stops` 二选一 |
| `stops` | array | 否 | — | `{ name, location, time? }[]`，2–12 个 |
| `day` | string | 否 | 第一天 | 方案中的标签或从 1 开始的序号 |
| `city` | string | 公交段必填 | — | citycode，如上海 `021` |
| `mode` | string | 否 | `auto` | `auto` / `walking` / `transit` |
| `title` | string | 否 | 方案标题 | 图上标题 |
| `width` / `height` | int | 否 | 1200 / 900 | 输出像素，宽 600–2048 |
| `showLegLabels` | boolean | 否 | true | 是否画路段标签 |

行为：

- `auto`：直线距离 ≤ 1.5 公里步行，超出走公共交通。
- 公共交通段会先吸附两端最近的地铁站，规划站到站路线，再把接驳步行拼进来；所以图上呈现的是「步行 → 地铁 → 步行」的完整链路。
- 出入口只在**地铁**段标注，取离起终点最近的编号口；公交段不标。
- 一段有换乘时，线路名用 `→` 连接，例如「地铁8号线 → 地铁10号线」。

返回示例：

```json
{
  "imageWidth": 1400,
  "imageHeight": 1000,
  "legs": [
    {
      "from": "人民广场",
      "to": "豫园 · 城隍庙",
      "mode": "transit",
      "line": "地铁8号线 → 地铁10号线",
      "board": { "station": "人民广场", "exit": "20号口" },
      "alight": { "station": "豫园", "exit": "7号口" },
      "distanceMeters": 2244,
      "durationSeconds": 1819,
      "fareYuan": 3
    }
  ],
  "warnings": []
}
```

约定：

- 一张图只放一天；不要为每个停留点单独出图，细节由前端按需放大。
- 编号、折线和文字由 `src/render/` 自绘，底图水印保留。
- `warnings` 非空时要在回答里转述（常见：缺 citycode 导致降级为步行）。

### 3.11 `ask_user`（本地工具，仅网页端）

把出发前必须问清的信息（人数、预算、交通、同行老人小孩）做成网页上的选项卡：
每题给 2–4 个推荐选项，用户可以点选，也可以自己填一行。

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `questions` | array | 是 | — | 1–4 题 |
| `questions[].question` | string | 是 | — | 一句话问题，≤60 字 |
| `questions[].options` | string[] | 是 | — | 2–4 个推荐选项，每个 ≤20 字 |

行为：

- 由 Web 服务层通过 `createTravelSession({ extraTools })` 挂载，不在默认工具集里。
- 工具只做参数整形并返回一句 ack；Web 服务层监听 `tool_execution_start`，把参数整形成 `ask` 事件推给浏览器。
- 调用后模型应停止本轮，等用户点选；用户提交后前端把答案拼成一条普通用户消息发回来。
- 用户不点卡片、直接打字回复时，服务端在 `prompt()` 里清掉 `pendingAsk` 并推 `ask_clear`，前端把卡片标记为已关闭。
- 空题干、空选项会被丢掉；最多保留 4 题 × 4 个选项。

### 3.12 `amap_search_food`（餐饮推荐，底层调用高德）

按当前位置、菜系、人均区间和用餐时段找附近餐厅。找吃的优先用它，不要再用 `amap_search_nearby` 泛搜「美食」。

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `location` | string | 是 | — | 当前停留点坐标「经度,纬度」，结果按到这里直线距离排序 |
| `city` | string | 否 | — | 城市名（如「上海」），用于城市内关键词搜索和默认菜系推断 |
| `cuisine` | string | 否 | 按城市推断 | 菜系/品类，如「本帮菜」「小吃」「面馆」「火锅」「咖啡」 |
| `mealTime` | string | 否 | `any` | `lunch`（11:30–13:30）/ `dinner`（17:30–19:30）/ `any` |
| `budgetMin` | integer | 否 | — | 人均下限（元），用于「一百多」「150 以上」这类说法 |
| `budgetPerPerson` | integer | 否 | — | 人均上限（元），只过滤有报价的店 |
| `radiusMeters` | integer | 否 | 1500 | 200–5000 |
| `limit` | integer | 否 | 5 | 3–8 |

行为：

- 周边搜索 + 城市关键词搜索（用菜系词，不用「美食」）合并去重；
- 过滤：距离超过半径、人均高于上限或低于下限、营业时间不覆盖用餐窗口、评分过低（默认 4.0；高分店不足 3 家时放宽到 3.5）；设置下限时只保留有报价的店；
- 前 3 家缺评分 / 人均 / 营业时间 / 招牌菜时，补一次 `amap_poi_detail`；
- 排序：评分 → 饭点覆盖 → 距离；无评分的店只用于补足数量，并在结果里标注；
- 菜系没有结果时自动放宽为「餐厅」，并在 `warnings` 里说明。
- 区间内没有结果时返回空数组，并在 `warnings` 里提示放宽预算 / 半径 / 菜系。
- 预算为纯数字；「100 左右」「一百多」「一百大几十」由提示词换算成区间（如 min=100/max=199），工具本身不做中文解析。

返回示例：

```json
{
  "query": { "location": "121.475213,31.228827", "city": "上海", "cuisine": "本帮菜", "mealTime": "lunch", "budgetPerPerson": 100, "radiusMeters": 1500 },
  "count": 2,
  "candidates": [
    {
      "id": "B0FF…",
      "name": "光明邨大酒家(淮海中路总店)",
      "rating": 4.7,
      "costYuan": 69,
      "openTime": "07:30-14:00 17:00-20:30",
      "distanceMeters": 1187,
      "address": "淮海中路588号",
      "signatureDishes": ["蟹粉小笼", "生煎", "鲜肉月饼"],
      "mealTimeCovered": true,
      "note": "评分 4.7 · 人均约 ¥69 · 营业 07:30-14:00 17:00-20:30 · 距此约 1187 米"
    }
  ],
  "warnings": ["已过滤 1 家评分/预算/饭点不合适的结果"],
  "notice": "评分、人均和营业时间来自高德 POI，可能过期；距离是直线距离…"
}
```

约定：`distanceMeters` 是直线距离，真实步行/车程仍需 `amap_plan_route`；菜单、排队、预约信息不在此接口内。
### 3.13 `amap_search_place`

地点联想：把用户口中的模糊地点名（「那个武康大楼」「外滩附近」）变成可用的候选。

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `keywords` | string | 是 | — | 地点关键词 |
| `city` | string | 否 | — | 限定城市；同名地点多时建议传 |
| `location` | string | 否 | — | 参考点 `"经度,纬度"`；传了会按直线距离排序并返回 `distanceMeters` |
| `radiusMeters` | integer | 否 | — | 100–50000，配合 `location` 使用，超出半径的候选会被过滤 |
| `limit` | integer | 否 | 8 | 1–15 |

返回：

```json
{
  "query": { "keywords": "外滩", "city": "上海", "location": "121.48,31.23" },
  "count": 2,
  "places": [
    {
      "name": "外滩",
      "address": "中山东一路",
      "location": { "lng": 121.490317, "lat": 31.236305 },
      "adcode": "310101",
      "poiId": "B000A7BD6C",
      "category": "风景名胜;公园",
      "distanceMeters": 960
    }
  ]
}
```

- 先走高德「输入提示」，没有结果再用关键词搜索兜底一次。
- 只返回选地点需要的字段；评分、照片、营业时间用 `amap_poi_detail` 补。
- 与 `amap_geocode` 的分工：已知完整地址要坐标用 geocode；判断「是不是这个地方」、从重名里挑一个用 search_place。
- 台湾（adcode `71` 开头）与境外地名会抛边界错误，直接回复边界话术，不要重试。
- 网页的 `GET /api/places/suggest` 复用同一个客户端方法与限流队列。

## 4. 高德错误码与重试

| infocode | 含义 | 客户端行为 |
|---|---|---|
| `10000` | 请求成功 | — |
| `10001` | Key 无效 | 直接失败 |
| `10003` | 日访问量超限 | 直接失败 |
| `10004` | 单位时间内访问过于频繁 | 指数退避重试，最多 4 次 |
| `10021` | QPS 超限 | 指数退避重试，最多 4 次 |
| `10044` | 账号日调用量超限 | 直接失败 |
| 网络错误 / 超时 | — | 指数退避重试，最多 4 次 |

限流实现：`AmapClient` 内部维护全局串行队列。相邻请求的发出时间间隔至少为 `1000 / AMAP_QPS` 毫秒，上一请求已耗费的时间计入间隔。
**不要绕过 `AmapClient` 直接发请求**，否则会触发 `10021`。

## 5. 给模型的调用建议

系统提示词里已经写明的规则，这里再强调三条：

1. 任何路线距离/耗时都必须来自 `amap_plan_route`，不要用地理坐标手算直线距离。
2. 公交/地铁必须传 `citycode`，从 `amap_geocode` 的 `citycode` 字段取。
3. 搜索结果为空时按「换关键词 → 换类别 → 扩大半径 → 换城市」的顺序调整，不要重复相同参数。

## 6. 维护清单

新增工具时：

- [ ] `src/tools/<name>.ts` 实现，`description` 写清楚「什么时候用」
- [ ] `src/tools/index.ts` 注册
- [ ] 本文件第 1 节、第 3 节补条目
- [ ] `tests/session.test.ts` 的 `EXPECTED_TOOLS` 更新
- [ ] `npm run typecheck && npm test && npm run check:amap`
### 行程时间与固定活动

`trip_save_plan` 拒绝活动时间重叠或停留跨午夜的草稿。用户明确指定固定活动时可设置 `stops[].locked=true`。更新时保留固定活动的日期、时间、名称、坐标和时长，由后端匹配原活动。

`trip_save_plan` 支持可选 `citycode` 和 `transportMode`。city 和 citycode 表示同一城市编码。每站的 arriveBy 优先于方案级 transportMode。两者均省略时，1.5 公里内步行，长距离有城市编码优先地铁，否则打车。返回结构化交通摘要，完整折线由工作区及路线 API 提供。

`trip_render_map` 渲染已存方案时沿用方案路段与交通方式。传 `stops` 的临时制图可用 `city` 和 `mode`。地图文件路径保存在程序侧工具详情中。

| 工具 | 参数 | 返回 |
| --- | --- | --- |
| `trip_inspect_plan` | 可选 `target`，默认选中方案 | 行程详情、交通排程检查和顺序建议 |

`hotel_search` 接收可选 `city`、`area`、`keyword`、`citycode` 或 `center:{lng,lat}`。缺省时尝试使用选中行程或需求。返回最多 3 家酒店及候选覆盖的区域，按可用路线耗时、附近地铁和评分比较。未取得的指标为 `null`，房价和空房状态始终未知。

`hotel_select({hotelId})` 保存用户确认的酒店，替换当前方案中未锁定的住宿停留点，计算受影响的相邻路线及首末接驳。

`trip_record_requirements` 接收用户已明确提供的 `TripRequirements` 字段，按字段增量更新工作区。模型收到更新后的需求，程序侧工具详情包含版本号。

`trip_save_plan` 接收可选 `changeReason`。网页会话修改当前选中方案时，模型收到 `pendingApproval:true`，用户在行程栏确认后写入。方案 ID、版本和提案 ID 由后端与网页管理。
