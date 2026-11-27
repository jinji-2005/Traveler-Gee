import type { AgentToolResult } from "@earendil-works/pi-coding-agent";

/**
 * 工具统一返回格式：content 给模型看，details 给上层 UI / 日志看。
 * 可为模型单独提供业务字段，内部数据留在 details。
 */
export function jsonResult<T extends Record<string, unknown>>(
  payload: T,
  modelPayload: Record<string, unknown> = payload,
): AgentToolResult<T> {
  return {
    content: [{ type: "text", text: JSON.stringify(modelPayload, null, 2) }],
    details: payload,
  };
}
