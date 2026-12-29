import assert from "node:assert/strict";
import test from "node:test";
import { feedback } from "../src/native-feedback.ts";
import { english } from "../src/english.ts";
import {
  language,
  setLanguage,
  uiText,
  tr,
  watchLanguage,
} from "../src/language.ts";
import { approvalChoices, fullAccessWarning } from "../src/approval.ts";
import { providers } from "../src/providers.ts";
import { updateDue, updateMode } from "../src/update-policy.ts";
import { scheduleDraft } from "../src/timing.ts";
import { allConnections, compatibility } from "../src/compatibility.ts";

test("switching languages updates live settings, warnings and provider names without changing routing", () => {
  const original = language();
  const calls = [];
  const unsubscribe = watchLanguage(() => calls.push(language()));
  try {
    setLanguage("zh-CN");
    const before = allConnections().map(({ profile }) =>
      compatibility(profile),
    );
    assert.equal(tr("中文", "English"), "中文");
    assert.equal(approvalChoices[0].label, "请求批准");
    assert.equal(fullAccessWarning().includes("项目外"), true);
    const data = "a{0} & $& <script>原数据</script>";
    assert.equal(uiText("图片 {0}", data), "图片 " + data);
    setLanguage("en");
    assert.equal(approvalChoices[0].label, "Ask before acting");
    assert.match(fullAccessWarning(), /outside your project/);
    assert.match(fullAccessWarning(), /cannot be undone/);
    assert.equal(
      providers.find((p) => p.id === "siliconflow").name,
      "SiliconFlow",
    );
    assert.equal(uiText("设置"), "Settings");
    assert.equal(uiText("图片 {0}", data), "Image " + data);
    assert.deepEqual(
      allConnections().map(({ profile }) => compatibility(profile)),
      before,
    );
    assert.equal(uiText("__proto__"), "__proto__");
    assert.equal(uiText("自定义输入"), "自定义输入");
    assert.equal(uiText("toString"), "toString");
    assert.deepEqual(calls, ["zh-CN", "en"]);
  } finally {
    unsubscribe();
    setLanguage(original);
  }
  assert.equal(calls.length, 2);
});
test("translate known native notices only and keep third-party messages intact", () => {
  const original = language();
  const notice = "备份格式或校验值不匹配，未更改当前工作区";
  try {
    setLanguage("zh-CN");
    assert.equal(feedback(notice), notice);
    setLanguage("en");
    assert.equal(
      feedback(notice),
      "Invalid backup format or checksum. The active workspace is unchanged.",
    );
    assert.equal(feedback("请检查模型 ID"), "Check the model ID");
    assert.equal(feedback("60 分钟限额"), "60 minute limit");
    for (const input of [
      "数据集名称：请检查模型 ID",
      "Provider: 自定义回复",
      "toString",
      "__proto__",
      "",
      "HTTP 429: quota",
    ])
      assert.equal(feedback(input), input);
  } finally {
    setLanguage(original);
  }
});
test("all translated template parameters have exactly one counterpart", () => {
  const args = (text) => (text.match(/\{\d+\}/g) || []).sort();
  for (const [source, translation] of Object.entries(english)) {
    assert.deepEqual(args(translation), args(source), source);
    assert.ok(translation.trim() && translation !== "~", source);
    if (/[\u4e00-\u9fa5]/.test(translation))
      assert.match(translation, /离线源码\.zip/);
  }
});
test("update checks are opt-in, daily and robust to invalid clocks", () => {
  const day = 86400000,
    now = day * 1000;
  for (const invalid of [
    undefined,
    "",
    "off",
    true,
    "auto",
    "install",
    "__proto__",
  ]) {
    assert.equal(updateMode(invalid), "off");
    assert.equal(updateDue(updateMode(invalid), null, now), false);
  }
  for (const choice of ["check", "download"]) {
    assert.equal(updateMode(choice), choice);
    assert.equal(updateDue(choice, String(now - day + 1), now), false);
    assert.equal(updateDue(choice, String(now - day), now), true);
    for (const invalid of [null, "NaN", "", String(now + day), "-1"])
      assert.equal(updateDue(choice, invalid, now), true);
  }
});

test("English and Chinese schedule fields parse equivalent local times without submitting or rewriting the source", () => {
  const now = new Date(2026, 11, 25, 14, 0); // Friday
  const parse = (body) => {
    const input = { body, files: [{ id: "sample" }], workflow: 2 };
    const result = scheduleDraft(input, "mock", "chat", now);
    assert.equal(input.body, body);
    assert.equal(result.profile, "mock");
    assert.equal(result.docs, '["sample"]');
    assert.equal(result.workflow, 2);
    return result;
  };
  for (const [phrase, type, day, hour, minute] of [
    ["tomorrow at 8 pm", "once", 26, 20, 0],
    ["明晚八点", "once", 26, 20, 0],
    ["Every Monday at 9 AM", "weekly", 28, 9, 0],
    ["每周一上午九点", "weekly", 28, 9, 0],
    ["every weekday at 11:30", "weekdays", 28, 11, 30],
    ["工作日上午十一点半", "weekdays", 28, 11, 30],
    ["Daily at 12 am", "daily", 26, 0, 0],
    ["tomorrow at 12:02PM", "once", 26, 12, 2],
    ["every 5 minutes", "interval", 25, 14, 5],
    ["每隔五分钟", "interval", 25, 14, 5],
    ["Every 2 hours", "interval", 25, 16, 0],
    ["the day after tomorrow at 21:15", "once", 27, 21, 15],
  ]) {
    const result = parse(phrase + ", Draft memo");
    assert.equal(result.repeat, type, phrase);
    assert.equal(result.at, +new Date(2026, 11, day, hour, minute), phrase);
    assert.equal(result.prompt, "Draft memo", phrase);
  }
  for (const value of [
    "tomorrow at 1:5 pm",
    "tomorrow at 13 pm",
    "today at 1 am",
    "tomorrow at 25:00",
    "tomorrow at 0 pm",
    "tomorrow at 2:62 pm",
    "every 0 hours",
    "Every 999999 minutes",
    "every Monday",
    "2027-02-29 at 3 pm",
  ])
    assert.equal(parse(value).at, 0, value);
});
