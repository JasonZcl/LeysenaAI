import test from "node:test";
import assert from "node:assert/strict";
import {
  remainingPercent,
  ringSnapshot,
  localSummary,
} from "../src/usage-summary.ts";

const now = +new Date(2026, 11, 23, 12);
const window = (attrs = {}) => ({
  label: "每周",
  kind: "quota",
  usedPercent: 20,
  observedAt: now,
  resetAt: now + 60_000,
  ...attrs,
});
const value = (windows, attrs = {}) => ({
  kind: "api",
  sourceLabel: "API",
  status: "ready",
  observedAt: now,
  windows,
  balances: [],
  ...attrs,
});
test("Quick usage preserves zero and rejects missing, invalid, expired and stale percentages", () => {
  assert.equal(remainingPercent(window({ usedPercent: 100 }), now), 0);
  assert.equal(remainingPercent(window({ usedPercent: 0 }), now), 100);
  for (const usedPercent of [undefined, NaN, Infinity, -1, 101])
    assert.equal(remainingPercent(window({ usedPercent }), now), null);
  assert.equal(remainingPercent(window({ resetAt: now }), now), null);
  assert.equal(remainingPercent(window({ stale: true }), now), null);
  assert.equal(
    remainingPercent(
      window({ resetAt: undefined, observedAt: now - 900_001 }),
      now,
    ),
    null,
  );
  assert.equal(
    remainingPercent(window({ observedAt: now + 60_001 }), now),
    null,
  );
});
test("Ring separates subscription quotas from API rate limits and never invents a quota", () => {
  assert.equal(ringSnapshot(undefined, now), null);
  assert.equal(ringSnapshot(value([]), now), null);
  assert.equal(
    ringSnapshot(value([window()], { status: "unavailable" }), now),
    null,
  );
  assert.deepEqual(
    ringSnapshot(value([window({ usedPercent: 100, kind: "rate" })]), now),
    { percent: 0, kind: "rate" },
  );
  assert.deepEqual(
    ringSnapshot(
      value([
        window({ usedPercent: 10 }),
        window({ usedPercent: 100, kind: "rate" }),
        window({ usedPercent: 40 }),
      ]),
      now,
    ),
    { percent: 60, kind: "quota" },
  );
});
const row = (attrs = {}) => ({
  day: "2026-12-23",
  provider: "example",
  profile: "p",
  model: "m",
  tool: "chat",
  calls: 1,
  input: 0,
  output: 0,
  cached: 0,
  tokens: 0,
  reported: 1,
  cost: 0,
  priced: 1,
  ...attrs,
});
test("Quick local totals keep connections isolated and distinguish unknown usage from zero", () => {
  const zero = localSummary(
    [row(), row({ profile: "other", calls: 50 })],
    "p",
    "2026-12",
    now,
  );
  assert.equal(zero.calls, 1);
  assert.equal(zero.tokens, 0);
  assert.equal(zero.cost, 0);
  const missing = localSummary(
    [row({ tokens: null, reported: 0, cost: null, priced: 0 })],
    "p",
    "2026-12",
    now,
  );
  assert.equal(missing.tokens, null);
  assert.equal(missing.cost, null);
  assert.equal(missing.unreported, 1);
  assert.equal(missing.unpriced, 1);
  const member = localSummary(
    [row({ tool: "member", cost: null, priced: 0 })],
    "p",
    "2026-12",
    now,
  );
  assert.equal(member.members, 1);
  assert.equal(member.apiCalls, 0);
  assert.equal(member.unpriced, 0);
  assert.equal(member.cost, null);
  const fees = localSummary(
    [
      row({
        reported: 0,
        partial: 1,
        partialTokens: 12,
        tokens: null,
        cost: 0.04,
        toolCost: 0.04,
        priced: 0,
        feeOnly: 1,
      }),
    ],
    "p",
    "2026-12",
    now,
  );
  assert.equal(fees.tokens, 12);
  assert.equal(fees.cost, 0.04);
  assert.equal(fees.feeOnly, 1);
  assert.equal(fees.unpriced, 0);
});
