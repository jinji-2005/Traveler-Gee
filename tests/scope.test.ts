import assert from "node:assert/strict";
import { test } from "node:test";
import {
  detectOutOfScope,
  detectOutOfScopePlace,
  OUT_OF_SCOPE_REPLY,
  scopeErrorMessage,
  SUPPORTED_SCOPE,
} from "../src/utils/scope.js";

test("能力边界：明确问境外行程时判定越界", () => {
  const cases: Array<[string, string, string]> = [
    ["帮我规划东京五日游", "东京", "city"],
    ["去巴黎玩", "巴黎", "city"],
    ["日本签证怎么办", "日本", "country"],
    ["大阪的酒店推荐", "大阪", "city"],
    ["从北京去首尔", "首尔", "city"],
    ["上海到东京的机票", "东京", "city"],
    ["台北三日游", "台北", "taiwan"],
    ["去 New York 玩", "new york", "city"],
    ["计划 New York 七日游", "new york", "city"],
  ];

  for (const [text, token, kind] of cases) {
    const hit = detectOutOfScope(text);
    assert.ok(hit, `应判定为越界：${text}`);
    assert.equal(hit.token, token, `命中词不符：${text}`);
    assert.equal(hit.kind, kind, `命中类型不符：${text}`);
  }
});

test("能力边界：境内提问与随口提到境外都不拦截", () => {
  const cases = [
    "上海有什么日本料理店",
    "帮我找巴黎贝甜",
    "我去过东京，这次想去上海",
    "我朋友在美国读书",
    "推荐一部日本电影",
    "上海两日游怎么排",
    "香港三日游怎么安排",
    "澳门有什么好吃的",
    "上海日本领事馆怎么走",
    "从上海飞乌鲁木齐",
    "去东京路吃面",
  ];

  for (const text of cases) {
    assert.equal(detectOutOfScope(text), null, `不应判定为越界：${text}`);
  }
});

test("能力边界：地名参数只拦明确以境外地名开头的值", () => {
  for (const value of ["东京", "东京都", "日本", "大阪市", "Tokyo", "台北"]) {
    assert.ok(detectOutOfScopePlace(value), `应判定为越界地名：${value}`);
  }
  for (const value of ["香港", "澳门", "上海", "新加坡菜", "日本料理", "东京路", "上海日本领事馆"]) {
    assert.equal(detectOutOfScopePlace(value), null, `不应判定为越界地名：${value}`);
  }
});

test("能力边界：拒绝话术写明支持范围，且不泄露境外方案", () => {
  assert.ok(OUT_OF_SCOPE_REPLY.includes(SUPPORTED_SCOPE));
  assert.ok(OUT_OF_SCOPE_REPLY.includes("台湾及境外目的地"));
  assert.ok(OUT_OF_SCOPE_REPLY.startsWith("抱歉，这个问题我无法回答"));

  const message = scopeErrorMessage({ token: "东京", kind: "city" });
  assert.ok(message.includes("「东京」"));
  assert.ok(message.includes(OUT_OF_SCOPE_REPLY));
  assert.ok(message.includes("不要重试"));
});