/**
 * 能力边界：本 Agent 只规划中国大陆和港澳地区的行程。
 *
 * 高德只覆盖中国大陆与港澳的 POI、路径和天气，边界因此先于提示词存在：
 * 提示词让模型自己守住，服务端与 CLI 的前置拦截保证「直接明确拒绝」，
 * 工具层的兜底拦住漏网的境外查询。三处的名单和话术都来自这个文件，改边界只改这里。
 */

/** 能力范围，提示词与拒绝话术共用 */
export const SUPPORTED_SCOPE = "中国大陆和港澳地区";

/** 越界时唯一的回复：不展开方案，也不给替代建议 */
export const OUT_OF_SCOPE_REPLY = `抱歉，这个问题我无法回答：我目前只支持${SUPPORTED_SCOPE}的出行规划，台湾及境外目的地不在能力范围内。`;

export type OutOfScopeKind = "taiwan" | "country" | "city";

export interface OutOfScopeHit {
  /** 命中的原文片段，如「东京」 */
  token: string;
  kind: OutOfScopeKind;
}

/** 台湾地区：不是境外，但同样没有高德数据覆盖 */
const TAIWAN_PLACES: readonly string[] = [
  "台湾", "台北", "新北", "桃园", "新竹", "基隆", "台中", "彰化", "南投", "云林",
  "嘉义", "台南", "高雄", "屏东", "宜兰", "花莲", "台东", "澎湖", "金门", "马祖", "垦丁",
];

const FOREIGN_COUNTRIES: readonly string[] = [
  "日本", "韩国", "朝鲜", "蒙古国", "越南", "老挝", "柬埔寨", "泰国", "缅甸", "马来西亚",
  "新加坡", "印度尼西亚", "印尼", "菲律宾", "文莱", "东帝汶", "印度", "巴基斯坦",
  "孟加拉国", "尼泊尔", "不丹", "斯里兰卡", "马尔代夫", "哈萨克斯坦", "乌兹别克斯坦",
  "吉尔吉斯斯坦", "塔吉克斯坦", "土库曼斯坦", "阿富汗", "伊朗", "伊拉克", "叙利亚",
  "黎巴嫩", "约旦", "以色列", "巴勒斯坦", "沙特阿拉伯", "沙特", "阿联酋", "卡塔尔",
  "科威特", "阿曼", "也门", "土耳其", "格鲁吉亚", "亚美尼亚", "阿塞拜疆", "塞浦路斯",
  "俄罗斯", "白俄罗斯", "乌克兰", "波兰", "捷克", "斯洛伐克", "匈牙利", "罗马尼亚",
  "保加利亚", "塞尔维亚", "克罗地亚", "斯洛文尼亚", "波黑", "黑山", "阿尔巴尼亚",
  "北马其顿", "希腊", "意大利", "西班牙", "葡萄牙", "法国", "德国", "奥地利", "瑞士",
  "荷兰", "比利时", "卢森堡", "英国", "爱尔兰", "冰岛", "挪威", "瑞典", "芬兰", "丹麦",
  "爱沙尼亚", "拉脱维亚", "立陶宛", "摩纳哥",
  "埃及", "摩洛哥", "阿尔及利亚", "突尼斯", "利比亚", "南非", "肯尼亚", "坦桑尼亚",
  "埃塞俄比亚", "尼日利亚", "加纳", "毛里求斯", "塞舌尔", "马达加斯加", "纳米比亚",
  "津巴布韦", "赞比亚", "乌干达", "卢旺达",
  "美国", "加拿大", "墨西哥", "古巴", "牙买加", "巴哈马", "哥斯达黎加", "巴拿马",
  "哥伦比亚", "委内瑞拉", "厄瓜多尔", "巴西", "阿根廷", "智利", "秘鲁", "玻利维亚",
  "乌拉圭", "巴拉圭",
  "澳大利亚", "新西兰", "斐济", "巴布亚新几内亚", "关岛", "塞班", "大溪地",
];

const FOREIGN_CITIES: readonly string[] = [
  "东京", "大阪", "京都", "北海道", "札幌", "冲绳", "那霸", "名古屋", "福冈", "横滨",
  "神户", "奈良", "镰仓", "箱根",
  "首尔", "釜山", "济州", "仁川", "大邱", "庆州",
  "曼谷", "清迈", "普吉", "芭提雅", "苏梅", "甲米",
  "吉隆坡", "马六甲", "槟城", "沙巴", "亚庇", "兰卡威",
  "雅加达", "巴厘岛", "巴厘", "日惹",
  "河内", "胡志明", "岘港", "芽庄", "会安",
  "金边", "暹粒", "万象", "琅勃拉邦", "仰光", "曼德勒", "蒲甘",
  "新德里", "孟买", "班加罗尔", "加尔各答", "加德满都", "科伦坡", "马累",
  "迪拜", "阿布扎比", "多哈", "麦加", "麦地那", "利雅得", "伊斯坦布尔", "安卡拉",
  "特拉维夫", "耶路撒冷", "德黑兰", "巴格达",
  "开罗", "亚历山大", "卡萨布兰卡", "马拉喀什", "开普敦", "约翰内斯堡", "内罗毕",
  "纽约", "洛杉矶", "旧金山", "西雅图", "波士顿", "芝加哥", "华盛顿", "拉斯维加斯",
  "迈阿密", "奥兰多", "夏威夷", "檀香山", "温哥华", "多伦多", "蒙特利尔", "墨西哥城",
  "坎昆", "里约热内卢", "圣保罗", "布宜诺斯艾利斯", "利马", "圣地亚哥",
  "伦敦", "爱丁堡", "曼彻斯特", "巴黎", "尼斯", "马赛", "罗马", "米兰", "威尼斯",
  "佛罗伦萨", "那不勒斯", "巴塞罗那", "马德里", "塞维利亚", "里斯本", "波尔图",
  "阿姆斯特丹", "鹿特丹", "布鲁塞尔", "苏黎世", "日内瓦", "因特拉肯", "维也纳",
  "萨尔茨堡", "布拉格", "布达佩斯", "华沙", "克拉科夫", "雅典", "圣托里尼",
  "雷克雅未克", "奥斯陆", "斯德哥尔摩", "赫尔辛基", "哥本哈根", "都柏林",
  "莫斯科", "圣彼得堡", "基辅",
  "悉尼", "墨尔本", "布里斯班", "珀斯", "黄金海岸", "奥克兰", "皇后镇", "惠灵顿",
];

const ENGLISH_PLACES: readonly string[] = [
  "tokyo", "osaka", "kyoto", "hokkaido", "sapporo", "okinawa", "nagoya", "fukuoka",
  "yokohama", "seoul", "busan", "jeju", "incheon",
  "bangkok", "chiang mai", "phuket", "pattaya", "singapore", "kuala lumpur", "penang",
  "bali", "jakarta", "hanoi", "ho chi minh", "da nang", "siem reap", "phnom penh",
  "yangon", "kathmandu", "new delhi", "mumbai", "colombo", "dubai", "abu dhabi", "doha",
  "istanbul", "cairo", "casablanca", "cape town", "johannesburg", "nairobi",
  "new york", "los angeles", "san francisco", "seattle", "boston", "chicago",
  "washington", "las vegas", "miami", "orlando", "hawaii", "honolulu", "vancouver",
  "toronto", "mexico city", "cancun", "rio de janeiro", "sao paulo", "buenos aires",
  "lima", "santiago", "london", "edinburgh", "paris", "rome", "milan", "venice",
  "florence", "barcelona", "madrid", "lisbon", "amsterdam", "brussels", "zurich",
  "geneva", "vienna", "prague", "budapest", "warsaw", "athens", "santorini",
  "reykjavik", "oslo", "stockholm", "helsinki", "copenhagen", "dublin", "moscow",
  "st petersburg", "sydney", "melbourne", "brisbane", "perth", "auckland", "queenstown",
  "taipei", "kaohsiung",
];

/**
 * 含国名但其实是餐饮、品牌或机构的词，先抹掉再做判定，
 * 否则「上海哪里有好吃的日本料理」会被误判成境外行程。
 */
const FALSE_FRIEND_PHRASES: readonly string[] = [
  "日本料理", "日式料理", "日本菜", "日式", "韩国料理", "韩国菜", "韩式", "韩国烤肉", "韩料",
  "泰国菜", "泰式", "泰餐", "越南菜", "越南粉", "印度菜", "印度飞饼", "墨西哥卷", "墨西哥菜",
  "意大利面", "意大利菜", "意式", "法餐", "法式", "法棍", "美式", "英式", "俄式",
  "土耳其烤肉", "巴黎贝甜", "巴黎欧莱雅", "巴黎世家", "莫斯科餐厅",
];

/** 地名后面跟这些词时说明是境内机构或道路，不是境外目的地 */
const NON_PLACE_SUFFIXES: readonly string[] = [
  "领事馆", "大使馆", "公司", "企业", "餐厅", "料理", "菜", "超市", "商店", "品牌",
  "路", "街", "巷", "弄",
];

/** 中国大陆主要城市：出现这些词时把判断交回提示词，避免误拒不相关的提问 */
const MAINLAND_CITIES: readonly string[] = [
  "北京", "上海", "广州", "深圳", "杭州", "南京", "苏州", "成都", "重庆", "武汉",
  "西安", "长沙", "青岛", "厦门", "天津", "大连", "昆明", "丽江", "三亚", "桂林",
  "哈尔滨", "长春", "沈阳", "济南", "郑州", "合肥", "福州", "南昌", "南宁", "贵阳",
  "太原", "石家庄", "呼和浩特", "乌鲁木齐", "兰州", "西宁", "银川", "拉萨", "海口",
  "宁波", "无锡", "温州", "佛山", "东莞", "珠海", "泉州", "烟台", "洛阳", "开封",
  "敦煌", "张家界", "黄山", "婺源", "秦皇岛", "承德", "大同", "平遥", "香港", "澳门",
];

/** 这些词出现在地名前面时，说明是回忆或别人的行程，不是这次要规划的 */
const PAST_MARKERS: readonly string[] = [
  "上次", "上回", "之前", "以前", "曾经", "去年", "前年", "当年", "那时", "小时候",
  "去过", "到过", "住过", "待过", "留过", "刚从", "离开", "来自", "回国",
];

/** 地名前一个字是这些，说明在表达「去某地」 */
const BEFORE_CUES = /[去到往飞赴游玩至]/;

/** 地名后紧跟这些结构，说明在要行程而不是随口提到 */
const AFTER_CUES: readonly RegExp[] = [
  /^(\d+|[一二三四五六七八九十两]+)[日天](游|行程|旅行|旅游|自由行)?/,
  /^(游|旅游|旅行|自由行|行程|签证|机票|酒店|住宿|民宿|攻略|玩法|出发)/,
  /^的(酒店|住宿|民宿|机票|签证|攻略|景点|行程|路线|玩法)/,
];

const PLACE_GROUPS: ReadonlyArray<{ kind: OutOfScopeKind; tokens: readonly string[] }> = [
  { kind: "taiwan", tokens: TAIWAN_PLACES },
  { kind: "country", tokens: FOREIGN_COUNTRIES },
  { kind: "city", tokens: FOREIGN_CITIES },
];

/**
 * 判断一句话是不是在问境外（含台湾）行程。
 *
 * 追求高精度而不是高召回：明确带「去 / N日游 / 签证 / 的酒店」等目的地意图才命中，
 * 随口提到境外（「我去过东京」「朋友在日本」）放行，交给提示词处理。
 */
export function detectOutOfScope(text: string): OutOfScopeHit | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const scrubbed = scrubFalseFriends(trimmed);

  const englishHit = findEnglishDestination(scrubbed);
  if (englishHit) return englishHit;

  for (const group of PLACE_GROUPS) {
    for (const token of group.tokens) {
      for (const index of occurrences(scrubbed, token)) {
        if (isPastReference(scrubbed, index)) continue;
        if (!hasDestinationCue(scrubbed, index, token)) continue;
        // 境外地名之后又出现境内城市，说明真正的诉求在境内
        // （「朋友去东京，帮我规划上海」），把判断交回提示词
        if (hasMainlandAfter(scrubbed, index + token.length)) continue;
        return { token, kind: group.kind };
      }
    }
  }
  return null;
}

/**
 * 判断单个地名参数（工具入参、方案城市）是不是明确在境外。
 *
 * 只认「以境外地名开头」的值，所以「上海日本领事馆」「东京路」不会被拦。
 */
export function detectOutOfScopePlace(value: string): OutOfScopeHit | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const scrubbed = scrubFalseFriends(trimmed).trim();
  if (!scrubbed) return null;

  for (const group of PLACE_GROUPS) {
    for (const token of group.tokens) {
      if (!scrubbed.startsWith(token)) continue;
      const rest = scrubbed.slice(token.length);
      if (NON_PLACE_SUFFIXES.some((suffix) => rest.startsWith(suffix))) continue;
      return { token, kind: group.kind };
    }
  }
  for (const token of ENGLISH_PLACES) {
    if (scrubbed.toLowerCase().startsWith(token)) return { token, kind: "city" };
  }
  return null;
}

/** 工具层抛出的错误文案：明确要求模型停止重试并转述边界话术 */
export function scopeErrorMessage(hit: OutOfScopeHit): string {
  return (
    `「${hit.token}」不在本 Agent 的能力范围内：目前只支持${SUPPORTED_SCOPE}的出行规划。` +
    `不要重试，也不要换其他工具或参数绕开；直接按边界话术告诉用户：${OUT_OF_SCOPE_REPLY}`
  );
}

function scrubFalseFriends(text: string): string {
  let result = text;
  for (const phrase of FALSE_FRIEND_PHRASES) {
    if (result.includes(phrase)) result = result.split(phrase).join("·".repeat(phrase.length));
  }
  return result;
}

function occurrences(text: string, token: string): number[] {
  const found: number[] = [];
  let from = 0;
  for (;;) {
    const index = text.indexOf(token, from);
    if (index < 0) break;
    found.push(index);
    from = index + token.length;
  }
  return found;
}

function isPastReference(text: string, index: number): boolean {
  const window = text.slice(Math.max(0, index - 8), index);
  return PAST_MARKERS.some((marker) => window.includes(marker));
}

function hasMainlandAfter(text: string, from: number): boolean {
  const rest = text.slice(from);
  return MAINLAND_CITIES.some((city) => rest.includes(city));
}

function hasDestinationCue(text: string, index: number, token: string): boolean {
  const before = text.slice(Math.max(0, index - 1), index);
  const after = text.slice(index + token.length);
  // 「去东京路吃面」说的是境内某条路，不是目的地
  if (/^[路街巷弄]/.test(after)) return false;
  if (BEFORE_CUES.test(before)) return true;
  return AFTER_CUES.some((cue) => cue.test(after));
}

function findEnglishDestination(text: string): OutOfScopeHit | null {
  for (const token of ENGLISH_PLACES) {
    const pattern = new RegExp(`(?<![a-z])${escapeRegExp(token)}(?![a-z])`, "gi");
    for (const match of text.matchAll(pattern)) {
      const index = match.index ?? 0;
      const before = text.slice(Math.max(0, index - 16), index);
      const after = text.slice(index + match[0].length);
      const leadIn = /(?:^|\s)(?:to|in|visit|visiting|trip\s+to|travel\s+to|going\s+to)\s+$/i.test(
        before,
      );
      const trail = /^\s*(?:trip|travel|vacation|holiday|itinerary|tour)\b/i.test(after);
      const chineseCue = BEFORE_CUES.test(before.trimEnd().slice(-1));
      const chineseTrail = AFTER_CUES.some((cue) => cue.test(after.trimStart()));
      if (!leadIn && !trail && !chineseCue && !chineseTrail) continue;
      if (hasMainlandAfter(text, index + match[0].length)) continue;
      return { token, kind: "city" };
    }
  }
  return null;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}