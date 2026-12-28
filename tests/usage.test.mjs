import test from "node:test";
import assert from "node:assert/strict";
import { usageRange, usageTrend, usageDetail } from "../src/usage.ts";

const now = +new Date(2026, 11, 23, 12);
const row = (day, attrs = {}) => ({
  day,
  provider: "api.example.com",
  profile: "p",
  model: "model",
  tool: "chat",
  calls: 1,
  input: 10,
  output: 20,
  cached: 3,
  tokens: 30,
  reported: 1,
  cost: 0.02,
  priced: 1,
  ...attrs,
});
const trend = (
  rows,
  month = "2026-12",
  period = "day",
  metric = "calls",
  scale = 1,
) => usageTrend(rows, month, period, metric, scale, now);

test("Usage calendar fills silent days, leap days and clips current/future dates", () => {
  const data = trend([
    row("2026-12-01"),
    row("2026-12-23"),
    row("2026-12-24"),
    row("2026-11-30"),
  ]);
  assert.equal(data.chart.length, 23);
  assert.equal(data.calls, 2);
  assert.equal(data.chart[1].value, 0);
  assert.equal(data.chart.at(-1).end, "2026-12-23");
  assert.equal(trend([], "2024-02").chart.length, 29);
  assert.equal(trend([], "2025-02").chart.length, 28);
  assert.equal(trend([], "2027-01").chart.length, 0);
  assert.equal(trend([], "invalid").chart.length, 0);
  assert.deepEqual(usageRange("2026-13"), { from: 0, to: 0 });
});

test("Usage weeks begin Monday and stay inside selected month and today", () => {
  const data = trend(
    [
      row("2026-12-01"),
      row("2026-12-06"),
      row("2026-12-07"),
      row("2026-12-23"),
    ],
    "2026-12",
    "week",
  );
  assert.deepEqual(
    data.chart.map((p) => [p.start, p.end, p.value]),
    [
      ["2026-12-01", "2026-12-06", 2],
      ["2026-12-07", "2026-12-13", 1],
      ["2026-12-14", "2026-12-20", 0],
      ["2026-12-21", "2026-12-23", 1],
    ],
  );
  const august = trend([], "2026-08", "week");
  assert.equal(august.chart[0].label, "1–2 日");
  assert.equal(august.chart.at(-1).end, "2026-08-31");
  assert.equal(august.chart.at(-1).start, "2026-08-31");
});

test("Usage annual trend has twelve continuous months across years", () => {
  const data = trend(
    [
      row("2025-11-30"),
      row("2025-12-01"),
      row("2026-11-30"),
      row("2026-12-01"),
    ],
    "2026-11",
    "month",
  );
  assert.equal(data.chart.length, 12);
  assert.equal(data.chart[0].start, "2025-12-01");
  assert.equal(data.chart.at(-1).end, "2026-11-30");
  assert.equal(data.chart[6].value, 0);
  assert.equal(data.calls, 2);
  assert.equal(usageRange("2026-11", true).from, +new Date(2025, 11, 1));
});

test("Usage distinguishes missing and partial reports from genuine zero usage", () => {
  const rows = [
    row("2026-12-01", {
      input: null,
      output: null,
      tokens: null,
      reported: 0,
      cost: null,
      priced: 0,
    }),
    row("2026-12-02", { input: 0, output: 0, tokens: 0, cost: 0 }),
    row("2026-12-03", { calls: 2, reported: 1, priced: 1 }),
  ];
  const tokens = trend(rows, "2026-12", "day", "tokens");
  assert.deepEqual(
    tokens.chart.slice(0, 4).map((p) => [p.value, p.incomplete]),
    [
      [null, true],
      [0, false],
      [30, true],
      [0, false],
    ],
  );
  assert.equal(tokens.tokens, 30);
  assert.equal(tokens.unreported, 2);
  const cost = trend(rows, "2026-12", "day", "cost", 7);
  assert.deepEqual(
    cost.chart.slice(0, 3).map((p) => p.value),
    [null, 0, 0.14],
  );
  assert.equal(cost.unknown, 2);
  assert.match(usageDetail(cost.chart[0], "¥", 7), /Token 未返回/);
  assert.match(usageDetail(cost.chart[1], "¥", 7), /API 预估费用 ¥0.00000/);
  assert.match(usageDetail(cost.chart[2], "¥", 7), /1 次未估价/);
});

test("Membership is counted separately and never treated as unpriced API usage", () => {
  const member = row("2026-12-01", { tool: "member", cost: null, priced: 0 });
  const data = trend([member], "2026-12", "day", "cost");
  assert.equal(data.calls, 1);
  assert.equal(data.members, 1);
  assert.equal(data.unknown, 0);
  assert.equal(data.chart[0].value, null);
  assert.equal(data.chart[0].incomplete, false);
  assert.match(usageDetail(data.chart[0], "$", 1), /会员调用不计入 API 费用/);
  const mixed = trend([member, row("2026-12-01")], "2026-12", "day", "cost");
  assert.equal(mixed.chart[0].value, 0.02);
  assert.equal(mixed.unknown, 0);
  assert.equal(mixed.chart[0].tokens, 60);
});

test("Partial token reports and fee-only estimates remain visible without double counting", () => {
  const partial = row("2026-12-02", {
    reported: 0,
    partial: 1,
    tokens: null,
    partialTokens: 55,
    priced: 0,
    cost: 0.04,
    feeOnly: 1,
    toolCost: 0.04,
  });
  const incomplete = trend([partial], "2026-12", "day", "cost");
  const point = incomplete.chart[1];
  assert.equal(point.value, 0.04);
  assert.ok(point.incomplete);
  assert.equal(point.unknown, 1);
  assert.match(usageDetail(point, "$", 1), /1 次仅计工具费/);
  const tokens = trend([partial], "2026-12", "day", "tokens").chart[1];
  assert.equal(tokens.value, 55);
  assert.ok(tokens.incomplete);
  const mixed = trend(
    [partial, row("2026-12-02", { cost: 1.03, toolCost: 0.03 })],
    "2026-12",
    "day",
    "cost",
  );
  assert.equal(mixed.cost, 1.07);
  assert.equal(mixed.toolCost, 0.07);
  assert.equal(mixed.tokens, 85);
  assert.equal(mixed.feeOnly, 1);
});

test("Local calendar iteration covers DST and model names are literal keys", () => {
  const before = process.env.TZ;
  try {
    process.env.TZ = "America/New_York";
    const march = trend(
      [row("2026-03-08", { model: "__proto__" }), row("2026-03-09")],
      "2026-03",
    );
    assert.equal(march.chart.length, 31);
    assert.equal(march.chart[7].value, 1);
    assert.equal(march.chart[8].value, 1);
    assert.equal(new Set(march.chart.map((p) => p.start)).size, 31);
    assert.equal(march.models.__proto__, 1);
    assert.equal(trend([], "2026-11").chart.length, 30);
  } finally {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  }
});
