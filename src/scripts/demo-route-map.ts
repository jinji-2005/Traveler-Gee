/**
 * 本地调试：用固定的黄浦区样例跑一遍路线渲染，不经过模型。
 * 用法：npm run demo:map
 */
import { AmapClient } from "../amap/client.js";
import { loadAppConfig } from "../config.js";
import { createRouteMapTool } from "../tools/route-map.js";
import { TripPlanStore } from "../trip/store.js";

const stops = [
  { name: "人民广场", location: "121.475000,31.233000", time: "13:30" },
  { name: "豫园 · 城隍庙", location: "121.492497,31.227714", time: "14:10" },
  { name: "外滩（陈毅广场）", location: "121.490405,31.239137", time: "15:40" },
  { name: "南京东路步行街", location: "121.479494,31.235983", time: "17:00" },
];

const config = loadAppConfig();
const amap = new AmapClient({
  key: config.amap.key,
  baseUrl: config.amap.baseUrl,
  qps: config.amap.qps,
  timeoutMs: config.amap.timeoutMs,
});

const tool = createRouteMapTool({
  amap,
  dataDir: config.dataDir,
  projectRoot: config.projectRoot,
  tripStore: new TripPlanStore(),
});

const result = await tool.execute(
  "demo",
  { stops, city: "021", title: "黄浦区半日 · 外滩豫园线", width: 1400, height: 1000 },
  undefined,
  undefined,
  {} as never,
);

console.log(JSON.stringify(result.details, null, 2));