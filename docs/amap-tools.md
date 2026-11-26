# 高德工具文档

工具层是模型与高德 API 之间的唯一通道。所有工具定义在 `src/tools/`，注册表在 `src/tools/index.ts`。
**增删改工具后，必须同步更新本文件。**

## 1. 工具总览

| 工具名 | 用途 | 主要参数 | 典型场景 |
|---|---|---|---|
| `amap_geocode` | 地址 → 坐标 | `address`, `city?` | 把「外滩」变成坐标，顺带拿 `citycode` |
| `amap_regeocode` | 坐标 → 地址 | `location` | 「我现在这个位置是哪儿」 |
| `amap_search_poi` | 城市内搜 POI | `keywords`, `city?`, `category?`, `limit?` | 找酒店、餐厅、景点 |
| `amap_search_nearby` | 周边搜 POI | `location`, `keywords?`, `category?`, `radiusMeters?`, `limit?` | 「酒店附近有什么吃的」 |
| `amap_poi_detail` | POI 详情 | `id` | 补电话、营业时间、评分 |
| `amap_plan_route` | 路径规划 | `origin`, `destination`, `mode`, `city?`, `cityd?` | 算距离、耗时、换乘 |
| `amap_weather` | 天气预报 | `city` | 排行程前看天气 |
| `amap_static_map` | 生成地图 PNG | `center?`, `markers?`, `path?`, `zoom?`, `width?`, `height?` | 给方案配一张行程图 |

`category` 取值：`any` `hotel` `restaurant` `attraction` `subway` `shopping`
（映射到高德分类码，见 `src/tools/poi-categories.ts`）

## 2. 通用约定

- 坐标：`"经度,纬度"`，GCJ-02，最多 6 位小数。
- 距离单位：米。时间单位：秒。金额单位：元。
- 所有工具返回 JSON 文本，字段名为 camelCase；原始高德字段已在 `normalize.ts` 中转换。
- 工具失败时抛出异常，Pi 会把它作为错误结果交给模型；错误信息包含修复建议。
- 单次返回条数上限 25（高德单页上限），规划步骤最多返回 30 步。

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

限流实现：`AmapClient` 内部维护全局串行队列，请求间隔不小于 `1000 / AMAP_QPS` 毫秒。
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