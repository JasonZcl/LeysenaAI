import test from "node:test";
import assert from "node:assert/strict";
import { parseUsage } from "../src/quota.ts";
const now = +new Date(2026, 11, 16, 8, 30),
  read = (s) => parseUsage(s, now);
const after = (m) => now + m * 60000;
test("Only explicit reset credits, including zero", () => {
  assert.equal(read("每周限额\n剩余 92%\n可重置次数\n2 次").resetCredits, 2);
  assert.equal(
    read("Weekly limit 92% remaining\nAvailable reset credits: 0").resetCredits,
    0,
  );
  assert.equal(
    read("每周限额\n剩余 92%\n重置时间 10:53\n额度 5").resetCredits,
    undefined,
  );
});
test("Plan limits use local dates and ignore app limits", () => {
  const x = read(
    "Plan usage\n5-hour usage limit\n87.5% remaining\nResets in 2h 10m\nWeekly usage limit\n6% used\nResets Dec 22, 2026 at 8:24 AM\nApp limits\nWeekly usage limit 55% used\n10%\n20%",
  );
  assert.deepEqual(x, {
    plan: "ChatGPT",
    at: now,
    price: "",
    windows: [
      { minutes: 300, used: 12.5, reset: after(130) },
      { minutes: 10080, used: 6, reset: +new Date(2026, 11, 22, 8, 24) },
    ],
  });
  assert.deepEqual(
    read(
      "7 天额度\n剩余\n94％\n重置时间：\n2026/12/22 08:24:41（本地时间）\n5小时用量上限 已使用 3% · 2 小时 12 分钟后重置",
    ).windows,
    [
      { minutes: 300, used: 3, reset: after(132) },
      { minutes: 10080, used: 6, reset: +new Date(2026, 11, 22, 8, 24, 41) },
    ],
  );
});
test("Current-plan sections in both languages", () => {
  const x = read(
    "使用情况和计费\n概览\n当前套餐\n你的订阅通过你的 Apple 账户管理。\nChatGPT Pro 100\n每月 $100\n查看套餐\n套餐限额\nChatGPT 和 Codex 共用此额度。\n每周限额\n5天22小时后重置\n剩余 92%\n最近的套餐用量\n每周限额 10% 已用",
  );
  assert.equal(x.plan, "ChatGPT Pro 100");
  assert.equal(x.price, "每月 $100");
  assert.deepEqual(x.windows, [
    { minutes: 10080, used: 8, reset: after(142 * 60) },
  ]);
  const y = read(
    "Usage and billing\nCurrent plan\nChatGPT Plus\n$20 / month\nPlan limits\n5-hour limit\nResets in 2h 20m\n40% remaining\nWeekly limit\nResets in 5d 22h · 92% remaining\nCredits: 0",
  );
  assert.equal(y.price, "$20 / month");
  assert.equal(y.plan, "ChatGPT Plus");
  assert.equal(y.balance, "0");
  assert.deepEqual(y.windows, [
    { minutes: 300, used: 60, reset: after(140) },
    { minutes: 10080, used: 8, reset: after(142 * 60) },
  ]);
});
test("Zero balances, wrapped text, and reset-first readings", () => {
  for (const s of [
    "额度来源：你的 Pro 套餐\n每周限额 · 剩余 92%\n额度\n额度：0\n管理用量",
    "Usage source: Your Pro plan\nWeekly limit · 92% remaining\nCredits: 0",
  ]) {
    const x = read(s);
    assert.equal(x.balance, "0");
    assert.equal(x.plan, "Pro");
    assert.equal(x.windows[0].used, 8);
  }
  assert.equal(
    read("每周限额\n5天\n22小时\n后重置\n剩余\n92\n%\n积分\n0").balance,
    "0",
  );
  assert.equal(
    read("每周限额 5天22小时后重置 剩余 92%").windows[0].reset,
    after(142 * 60),
  );
});
test("Exclude other sections and unverified tiers", () => {
  for (const s of [
    "ChatGPT Pro 100\n每月 $100\n每周限额 剩余 92%\n应用限额\n额度：12",
    "当前套餐\nSomebody's Secret\n每月 $100\n套餐限额\n每周限额 剩余 92%\n积分：20%",
    "每周限额 剩余 92%\n积分\n20\n%",
  ]) {
    const x = read(s);
    assert.equal(x.plan, "ChatGPT");
    assert.equal(x.price, "");
    assert.equal(x.balance, undefined);
  }
});
test("No invented dates, percentages stay bounded", () => {
  for (const [s, p] of [
    ["5 hours\n100% left\nResets at 8:30 AM", 0],
    ["每周使用量上限\n剩余 94%", 6],
    ["每周用量限制：已用 100%", 100],
    ["7-day limit: used 1.3%", 1.3],
    ["7 days 20% used\nResets at 0001-01-01 00:00", 20],
    ["7 days 20% used\nResets at 2026-02-30 00:01", 20],
    ["5 hours 85% left\nResets in 2d", 15],
  ]) {
    const w = read(s).windows[0];
    assert.equal(w.used, p);
    assert.equal(w.reset, undefined);
  }
});
test("Reject conflicting or incomplete readings and oversized pages", () => {
  for (const s of [
    "",
    "Weekly usage limit\n70%",
    "5-hour usage limit\n100%\n10%\n20%",
    "Credits\n7 days 80% left",
    "应用限制\n每周额度 已用 10%",
    "App limits\nExample\nWeekly limit\nUsed 40%",
    "应用每周限制\n7 天用量上限\n剩余 90%",
    "App weekly limits\nWeekly usage limit\n70% left",
    "最近的套餐用量\n每周限额\n5天22小时后重置\n剩余 92%",
    "Recent plan usage\nWeekly limit\n92% remaining",
    "Weekly usage limit\n60% used\nResets 20% left",
    "Weekly usage limit for other apps 50% used",
    "7天 60% 已用，45% 剩余",
    "5小时额度 剩余101%",
    "5 hours -1% used",
    "Weekly limit\nUsed: NaN%",
    "5h 45% used\n5h 35% used",
    "5h 45% used\n40% left",
    "7 天额度 80% 用于应用",
    "输入 5000 tokens",
    "x".repeat(65537) + "\n5h 45% used",
    "x\n".repeat(1024) + "5h 45% used",
  ]) {
    assert.equal(read(s), null, s.slice(0, 80));
  }
});
test("Refuse mismatched account and discard raw text", () => {
  assert.throws(
    () => parseUsage("x@example.com\n5h 45% used", now, "y@example.com"),
    /不符/,
  );
  assert.doesNotMatch(
    JSON.stringify(
      parseUsage("x@example.com\n5h 45% used", now, "X@example.com"),
    ),
    /example/,
  );
});
