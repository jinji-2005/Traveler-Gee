/** 高德坐标系：GCJ-02，格式为 "经度,纬度" */
export interface LngLat {
  lng: number;
  lat: number;
}

export function formatLngLat(point: LngLat): string {
  return `${point.lng.toFixed(6)},${point.lat.toFixed(6)}`;
}

export type RouteMode = "driving" | "walking" | "bicycling" | "transit";

export interface GeocodeResult {
  formattedAddress: string;
  location: LngLat;
  province?: string;
  city?: string;
  district?: string;
  adcode?: string;
  /** 城市电话区号，公交/地铁规划接口需要它作为 city 参数 */
  citycode?: string;
  level?: string;
}

export interface AddressComponent {
  formattedAddress: string;
  location: LngLat;
  province?: string;
  city?: string;
  district?: string;
  township?: string;
  street?: string;
  adcode?: string;
  /** 公交/地铁规划需要的城市编码，如上海 021 */
  citycode?: string;
}

export interface PoiSummary {
  id: string;
  name: string;
  location: LngLat;
  type?: string;
  typecode?: string;
  address?: string;
  tel?: string;
  city?: string;
  district?: string;
  distanceMeters?: number;
  rating?: number;
  costYuan?: number;
  openTime?: string;
  photoUrl?: string;
  /** 高德 photos 数组里的全部图片，顺序与接口一致；photoUrl 是其中第一张 */
  photoUrls?: string[];
  tag?: string;
}

/**
 * 地点候选：输入提示与关键词搜索共用的裁剪结果。
 * 前端搜索面板、amap_search_place 工具和消息附件都只认这一种形状，
 * 避免把 POI 明细（照片、评分等）散落到不需要的层。
 */
export interface PlaceCandidate {
  name: string;
  /** 高德没给地址时用行政区补，仍可能为空字符串 */
  address: string;
  location: LngLat;
  adcode?: string;
  /** 高德 POI ID，选中后可直接查详情 */
  poiId?: string;
  /** POI 类型文本，如「风景名胜;公园」；输入提示只有 typecode 时退回数字码 */
  category?: string;
  city?: string;
  citycode?: string;
  /** 传入参考点后计算出的直线距离（米） */
  distanceMeters?: number;
}

export interface RouteStep {
  instruction: string;
  distanceMeters: number;
  durationSeconds?: number;
  polyline?: string;
}

export type TransitLegMode = "walk" | "bus" | "subway" | "railway" | "taxi" | "other";

export interface TransitLeg {
  mode: TransitLegMode;
  description: string;
  distanceMeters?: number;
  durationSeconds?: number;
  lineName?: string;
  fromStop?: string;
  toStop?: string;
  stopCount?: number;
  /** 本段自己的折线，前端按段着色 */
  polyline?: string;
  fromLocation?: LngLat;
  toLocation?: LngLat;
  /** 地铁段高德给出的进站口 / 出站口，如「3号口」 */
  entrance?: StationGate;
  exit?: StationGate;
  /** 火车车次，如 G7311 */
  trip?: string;
}

/** 地铁站出入口 */
export interface StationGate {
  name: string;
  location?: LngLat;
}

export interface RoutePlan {
  mode: RouteMode;
  distanceMeters: number;
  durationSeconds: number;
  /** 完整路线坐标串，可直接用于静态地图的 paths 参数 */
  polyline: string;
  steps?: RouteStep[];
  legs?: TransitLeg[];
  transfers?: number;
  costYuan?: number;
  walkingDistanceMeters?: number;
  /** taxi 段的费用与时长（公交方案内的高德预估） */
  taxi?: { costYuan?: number; durationSeconds?: number };
}

export interface WeatherDay {
  date: string;
  week?: string;
  dayWeather?: string;
  nightWeather?: string;
  dayTempC?: number;
  nightTempC?: number;
  dayWind?: string;
  nightWind?: string;
  dayPower?: string;
  nightPower?: string;
}

export interface WeatherLive {
  weather?: string;
  temperatureC?: number;
  windDirection?: string;
  windPower?: string;
  humidity?: number;
  reportTime?: string;
}

export interface WeatherReport {
  city?: string;
  province?: string;
  reportTime?: string;
  days: WeatherDay[];
  live?: WeatherLive;
}

export interface StaticMapOptions {
  center?: LngLat;
  zoom?: number;
  width?: number;
  height?: number;
  /** 1 或 2，2 表示高清（像素翻倍） */
  scale?: 1 | 2;
  markers?: StaticMapMarker[];
  /** 按顺序连成一条线，静态地图只支持一条 path */
  path?: LngLat[];
}

export interface StaticMapMarker {
  location: LngLat;
  label?: string;
  /** 形如 "0xFF0000" 或 "FF0000" */
  color?: string;
  /** 高德标注尺寸关键字，默认 mid */
  size?: "small" | "mid" | "large";
}