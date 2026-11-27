import type { TravelProviders } from "../providers/types.js";
import type { WeatherDay, WeatherLive } from "../amap/types.js";
import type { TripPlan } from "./types.js";

type WeatherLookup = Pick<TravelProviders, "weather" | "regeocode">;

/** 地图左上角卡片要用到的一天天气；预报只覆盖未来 4 天，超出范围时 day 为空 */
export interface PlanDayWeather {
  planId: string;
  revision: number;
  /** 查询的日期，YYYY-MM-DD */
  date: string;
  /** 高德返回的城市名 */
  city?: string;
  /** 实际用于查询的城市 adcode */
  queryCity: string;
  /** 命中该日期的预报；日期不在未来 4 天内时为空 */
  day?: WeatherDay;
  /** 实况天气，只有查询日期是今天时才有 */
  live?: WeatherLive;
}

const ADCODE_PATTERN = /^\d{6}$/;

/** 高德天气接口按 adcode 查询，方案里只存了 citycode，所以先用第一个停靠点反查城市 */
export async function planDayWeather(
  amap: WeatherLookup,
  plan: TripPlan,
  date?: string,
): Promise<PlanDayWeather> {
  const target = date || todayInShanghai();
  const queryCity = await resolveWeatherCity(amap, plan);
  const report = await amap.weather(queryCity);
  return {
    planId: plan.id,
    revision: plan.revision,
    date: target,
    city: report?.city,
    queryCity,
    day: report?.days.find((item) => item.date === target),
    live: target === todayInShanghai() ? report?.live : undefined,
  };
}

async function resolveWeatherCity(amap: WeatherLookup, plan: TripPlan): Promise<string> {
  const stop = plan.days.flatMap((day) => day.stops)[0];
  if (stop) {
    const address = await amap.regeocode(stop.location);
    if (address?.adcode) return address.adcode;
    if (address?.city) return address.city;
  }
  // 反查失败时退回 citycode 是没用的（天气接口不认 021 这类区号），
  // 只有方案里本来就是 adcode 才能直接用
  if (plan.city && ADCODE_PATTERN.test(plan.city)) return plan.city;
  throw new Error("方案里没有可定位的停靠点，无法确定行程城市，暂时查不到天气");
}

/** 服务端按北京时间算「今天」，避免部署时区不同导致实况挂错日期 */
function todayInShanghai(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}
