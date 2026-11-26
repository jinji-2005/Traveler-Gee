import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { AmapClient } from "../amap/client.js";
import { formatLngLat, type LngLat } from "../amap/types.js";
import { ConfigError, loadAppConfig } from "../config.js";

async function step(name: string, task: () => Promise<string>): Promise<boolean> {
  const startedAt = Date.now();
  try {
    const summary = await task();
    console.log(`[通过] ${name}（${Date.now() - startedAt} ms）：${summary}`);
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[失败] ${name}：${message}`);
    return false;
  }
}

async function main(): Promise<void> {
  const config = loadAppConfig();
  const amap = new AmapClient({
    key: config.amap.key,
    baseUrl: config.amap.baseUrl,
    qps: config.amap.qps,
    timeoutMs: config.amap.timeoutMs,
  });

  console.log(`高德连通性检查，Key 尾号 ${config.amap.key.slice(-4)}\n`);
  const results: boolean[] = [];
  let origin: LngLat | undefined;
  let citycode: string | undefined;

  results.push(
    await step("地理编码 geocode", async () => {
      const geocodes = await amap.geocode("上海市黄浦区中山东一路", "上海");
      const first = geocodes[0];
      if (!first) throw new Error("没有返回任何结果");
      origin = first.location;
      citycode = first.citycode;
      return `${first.formattedAddress} ${formatLngLat(first.location)} citycode=${first.citycode ?? "-"}`;
    }),
  );

  results.push(
    await step("POI 搜索 place/text", async () => {
      const pois = await amap.searchText({ keywords: "外滩", city: "上海", limit: 3 });
      if (pois.length === 0) throw new Error("没有返回任何 POI");
      return `${pois.length} 条，首条：${pois[0]?.name}`;
    }),
  );

  results.push(
    await step("路径规划 driving", async () => {
      if (!origin) throw new Error("缺少起点坐标");
      const destination = await amap.geocode("上海虹桥站", "上海");
      const target = destination[0]?.location;
      if (!target) throw new Error("未找到终点");
      const route = await amap.planRoute({ origin, destination: target, mode: "driving" });
      if (!route) throw new Error("未返回路线");
      return `${route.distanceMeters} 米 / ${Math.round(route.durationSeconds / 60)} 分钟 / ${route.steps?.length ?? 0} 步`;
    }),
  );

  results.push(
    await step("公交地铁 transit", async () => {
      if (!origin) throw new Error("缺少起点坐标");
      if (!citycode) throw new Error("未拿到 citycode，跳过");
      const destination = await amap.geocode("上海虹桥站", "上海");
      const target = destination[0]?.location;
      if (!target) throw new Error("未找到终点");
      const route = await amap.planRoute({
        origin,
        destination: target,
        mode: "transit",
        city: citycode,
        cityd: destination[0]?.citycode ?? citycode,
      });
      if (!route) throw new Error("未返回路线");
      return `${route.distanceMeters} 米 / ${Math.round(route.durationSeconds / 60)} 分钟 / 换乘 ${route.transfers ?? 0} 次`;
    }),
  );

  results.push(
    await step("天气 weatherInfo", async () => {
      const report = await amap.weather("上海");
      if (!report) throw new Error("未返回天气");
      const today = report.days[0];
      return `${report.city ?? "上海"} ${today?.date ?? "今天"} ${today?.dayWeather ?? "-"} ${today?.dayTempC ?? "-"}°C`;
    }),
  );

  results.push(
    await step("静态地图 staticmap", async () => {
      if (!origin) throw new Error("缺少中心点");
      const buffer = await amap.staticMap({ center: origin, zoom: 12, width: 512, height: 512 });
      await mkdir(config.dataDir, { recursive: true });
      const filePath = join(config.dataDir, `check-${Date.now()}.png`);
      await writeFile(filePath, buffer);
      return `${buffer.byteLength} 字节，已保存 ${filePath}`;
    }),
  );

  const passed = results.filter(Boolean).length;
  console.log(`\n${passed}/${results.length} 项通过`);
  if (passed !== results.length) process.exitCode = 1;
}

main().catch((error: unknown) => {
  if (error instanceof ConfigError) {
    console.error(`配置错误：${error.message}`);
  } else {
    console.error(error);
  }
  process.exitCode = 1;
});