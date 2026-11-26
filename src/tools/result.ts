import type { AgentToolResult } from "@earendil-works/pi-coding-agent";

/**
 * 工具统一返回格式：content 给模型看，details 给上层 UI / 日志看。
 * 结构化数据一律走 JSON 文本，避免模型对表格格式产生歧义。
 */
export function jsonResult<T extends Record<string, unknown>>(payload: T): AgentToolResult<T> {
  return {
    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
    details: payload,
  };
}