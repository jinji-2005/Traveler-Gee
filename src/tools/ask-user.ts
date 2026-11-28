import { randomUUID } from "node:crypto";
import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { jsonResult } from "./result.js";

/** 一个问题：题干 + 2–4 个推荐选项；用户也可以在网页上自己输入 */
export interface AskQuestion {
  question: string;
  options: string[];
}

/** 一次向用户确认的一组问题，网页渲染成选项卡后等用户点选 */
export interface PendingAsk {
  id: string;
  questions: AskQuestion[];
  createdAt: number;
}

/**
 * 把模型给的参数整形成前端能直接渲染的问题：去掉空题干、空选项和多余的问题。
 * 模型偶尔会少给选项或给超，这里统一兜住，Web 服务层只负责展示。
 */
export function normalizeAskQuestions(raw: unknown): AskQuestion[] {
  const list = (raw as { questions?: unknown } | undefined)?.questions;
  if (!Array.isArray(list)) return [];
  return list
    .map((item) => {
      const source = (typeof item === "object" && item !== null ? item : {}) as {
        question?: unknown;
        options?: unknown;
      };
      const question = typeof source.question === "string" ? source.question.trim() : "";
      const options = Array.isArray(source.options)
        ? source.options
            .filter((option): option is string => typeof option === "string" && option.trim() !== "")
            .map((option) => option.trim())
            .slice(0, 4)
        : [];
      return { question, options };
    })
    .filter((item) => item.question !== "" && item.options.length > 0)
    .slice(0, 4);
}

/**
 * 网页端专用的「向用户确认」工具：把出发前必须问清的信息（人数、预算、交通、同行人）
 * 做成可点选的选项卡，用户点选或自己填空后作为下一条消息发回来。
 *
 * 工具本身只做参数整形；具体怎么展示由 Web 服务层监听 tool_execution_start 决定，
 * 由 Web 服务层通过 extraTools 挂载，没有选项卡界面的调用方不挂。
 */
export function createAskUserTool() {
  return defineTool({
    name: "ask_user",
    label: "向用户确认",
    description:
      "当出发前有关键信息缺失（人数、预算、有没有车、同行老人小孩、想去/不想去的地方等），用它把问题做成网页上的选项卡。每题给 2–4 个推荐选项，用户也可以自己填写。一次最多 4 个问题；调用后本轮就停下，等用户回答，不要同时继续规划或再用文字重复提问。",
    parameters: Type.Object({
      questions: Type.Array(
        Type.Object({
          question: Type.String({ maxLength: 60, description: "一句话问题，如「几个人出行？」" }),
          options: Type.Array(
            Type.String({ maxLength: 20, description: "一个推荐选项，如「2 人」" }),
            { minItems: 2, maxItems: 4, description: "2–4 个推荐选项，用户也可以自己输入" },
          ),
        }),
        { minItems: 1, maxItems: 4, description: "一次最多 4 个问题" },
      ),
    }),
    async execute(_toolCallId, params) {
      return jsonResult({
        ok: true,
        questions: params.questions,
        note: "问题已显示在用户网页上。本轮到此为止：不要继续规划，也不要用文字重复这些提问，等用户回答后再继续。",
      });
    },
  });
}