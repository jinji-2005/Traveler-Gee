import type { AmapClient } from "../amap/client.js";

/** 地点查询与坐标解析。 */
export type PlaceProvider = Pick<
  AmapClient,
  "geocode" | "regeocode" | "searchText" | "searchAround" | "searchPlace" | "poiDetail"
>;

/** 归一化路线查询。 */
export type RouteProvider = Pick<AmapClient, "planRoute">;

/** 天气查询。 */
export type WeatherProvider = Pick<AmapClient, "weather">;

/** 静态地图与底图。 */
export type MapProvider = Pick<AmapClient, "staticMapBase" | "staticMap">;

/** 应用依赖的地图数据能力。 */
export type TravelProviders = PlaceProvider & RouteProvider & WeatherProvider & MapProvider;
