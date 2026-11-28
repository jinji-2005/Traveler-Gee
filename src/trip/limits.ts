/**
 * 行程规模上限：工具校验、提示词与配置默认值共用同一份数值。
 *
 * 这里刻意不 import 其他模块，避免 config / trip / agent 之间出现环。
 */

/** 一套方案最多支持的天数 */
export const MAX_TRIP_DAYS = 7;

/** 单日停留点硬上限，超过时 trip_save_plan 拒绝保存 */
export const MAX_STOPS_PER_DAY = 15;

/** 单日建议的主要目的地数量，超过后体验明显变差 */
export const RECOMMENDED_STOPS_PER_DAY = "3-5";

/** 一个 Agent 回合的高德请求默认额度，可被 AMAP_TURN_REQUEST_LIMIT 覆盖 */
export const DEFAULT_TURN_REQUEST_LIMIT = 48;

/** 一次最多规划的相邻路段数，超出部分不画线 */
export const MAX_ROUTE_LEGS = 24;

/**
 * 追加在系统提示词末尾的规模约束。
 * 上限命中时先告知用户，再给可执行的缩减版，不静默删减。
 */
export const TRIP_SCALE_INSTRUCTIONS = `# 行程规模上限（硬约束）

- 一套方案最多 ${MAX_TRIP_DAYS} 天、每天最多 ${MAX_STOPS_PER_DAY} 个停留点，trip_save_plan 会强制校验，超出的部分存不进去。
- 用户要的天数或站点超过上限时，先明确说明上限，再给一份可执行的版本：按上限排满核心天，并告诉用户剩下的部分建议拆成第二套方案或分段规划。不要静默删减，也不要把更长的行程压短了却不说。
- 每天 ${RECOMMENDED_STOPS_PER_DAY} 个主要目的地体验最好；用户要求一天排满十来个点时，说明只能走马观花、行程会变浅，请他取舍。
- 一个回合最多 ${DEFAULT_TURN_REQUEST_LIMIT} 次高德请求（含重试）。多日行程先把核心天的路线和核验做完；工具报「本轮高德请求达到上限」时，如实说本轮额度用完、建议下一轮继续，不要假装查过。
- 地图一次最多规划 ${MAX_ROUTE_LEGS} 段相邻路线；路段超出时网页会提示只画了前 ${MAX_ROUTE_LEGS} 段，回复里也要提醒。`;