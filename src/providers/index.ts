import { AmapClient } from "../amap/client.js";
import type { AppConfig } from "../config.js";
import type { TravelProviders } from "./types.js";

/** 创建应用级数据源，所有 Web 会话共用其请求队列。 */
export function createTravelProviders(config: AppConfig): TravelProviders {
  return new AmapClient(config.amap);
}
