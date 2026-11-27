import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeAskQuestions } from "../src/tools/ask-user.js";

test("ask_user：正常参数原样保留", () => {
  const questions = normalizeAskQuestions({
    questions: [
      { question: "几个人出行？", options: ["1 人", "2 人"] },
      { question: "有没有车？", options: ["自驾", "没有车"] },
    ],
  });
  assert.equal(questions.length, 2);
  assert.deepEqual(questions[0], { question: "几个人出行？", options: ["1 人", "2 人"] });
});

test("ask_user：丢掉空题干、空选项，最多保留 4 题", () => {
  const questions = normalizeAskQuestions({
    questions: [
      { question: "  ", options: ["a", "b"] },
      { question: "预算？", options: [] },
      { question: "天数？", options: ["1 天", " ", "2 天"] },
      { question: "Q4", options: ["a"] },
      { question: "Q5", options: ["a"] },
      { question: "Q6", options: ["a"] },
      { question: "Q7", options: ["a"] },
    ],
  });
  assert.deepEqual(
    questions.map((item) => item.question),
    ["天数？", "Q4", "Q5", "Q6"],
  );
  assert.deepEqual(questions[0]?.options, ["1 天", "2 天"]);
});

test("ask_user：每题最多保留 4 个选项", () => {
  const [question] = normalizeAskQuestions({
    questions: [{ question: "Q", options: ["a", "b", "c", "d", "e"] }],
  });
  assert.deepEqual(question?.options, ["a", "b", "c", "d"]);
});

test("ask_user：参数形态不对时返回空数组", () => {
  assert.deepEqual(normalizeAskQuestions(undefined), []);
  assert.deepEqual(normalizeAskQuestions({ questions: "x" }), []);
  assert.deepEqual(normalizeAskQuestions({ questions: [null, 1] }), []);
});