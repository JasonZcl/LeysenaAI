import test from "node:test";
import assert from "node:assert/strict";
import {
  invalidateModelCatalog,
  peekModelCatalog,
  readModelCatalog,
} from "../src/model-catalog-cache.ts";

const profile = (id, extra = {}) => ({
  id,
  url: "https://example.invalid/v1",
  protocol: "responses",
  remember: 0,
  ...extra,
});
const choice = (model) => ({
  model,
  displayName: model,
  supportedReasoningEfforts: [],
  serviceTiers: [],
});
const catalog = (extra = {}) => ({
  models: [choice("a"), choice("b")],
  ...extra,
});
const deferred = () => {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

test("model preload and opening share one in-flight read, and warm chats reuse it", async () => {
  const p = profile("dedupe");
  const pending = deferred();
  let calls = 0;
  const fetcher = () => {
    calls++;
    return pending.promise;
  };
  const background = readModelCatalog(p, "a", fetcher);
  const opening = readModelCatalog(p, "a", fetcher);
  assert.equal(background, opening);
  await Promise.resolve();
  assert.equal(calls, 1);
  pending.resolve(catalog());
  const value = await background;
  assert.equal(await readModelCatalog(p, "a", fetcher), value);
  assert.equal(await readModelCatalog(p, "b", fetcher), value);
  assert.equal(calls, 1);
  assert.equal(peekModelCatalog(p, "b").fresh, true);
});

test("ACP capability catalogs stay scoped to the requested model", async () => {
  const p = profile("acp", { protocol: "acp", access: "kimi" });
  let calls = 0;
  const fetcher = async () => {
    calls++;
    return catalog({ refreshOnModelChange: true });
  };
  await readModelCatalog(p, "a", fetcher);
  assert.equal(peekModelCatalog(p, "b"), undefined);
  await readModelCatalog(p, "b", fetcher);
  assert.equal(calls, 2);
  assert.ok(peekModelCatalog(p, "a"));
});

test("manual refresh preserves the visible snapshot and coalesces concurrent refreshes", async () => {
  const p = profile("refresh");
  const original = catalog();
  await readModelCatalog(p, "a", async () => original);
  const pending = deferred();
  const refreshing = readModelCatalog(p, "a", () => pending.promise, true);
  assert.equal(peekModelCatalog(p, "a").value, original);
  assert.equal(peekModelCatalog(p, "a").updating, true);
  assert.equal(
    readModelCatalog(p, "a", () => {
      throw Error("duplicate");
    }),
    refreshing,
  );
  const updated = catalog({ notice: "updated" });
  pending.resolve(updated);
  await refreshing;
  assert.equal(peekModelCatalog(p, "a").value, updated);
});

test("refreshing one model updates the effort list for other cached models", async () => {
  const p = profile("shared-levels");
  const original = catalog();
  const withUltra = catalog();
  withUltra.models[0].supportedReasoningEfforts = [{ reasoningEffort: "ultra" }];
  await readModelCatalog(p, "a", async () => original);
  await readModelCatalog(p, "b", async () => withUltra, true);
  assert.equal(peekModelCatalog(p, "a").value, withUltra);
  const withoutUltra = catalog();
  const pending = deferred();
  const refreshing = readModelCatalog(p, "a", () => pending.promise, true);
  assert.equal(peekModelCatalog(p, "a").value, withUltra);
  assert.equal(peekModelCatalog(p, "a").updating, true);
  pending.resolve(withoutUltra);
  await refreshing;
  assert.equal(peekModelCatalog(p, "b").value, withoutUltra);
  assert.equal(
    await readModelCatalog(p, "a", () => assert.fail("unexpected fetch")),
    withoutUltra,
  );
});

test("an older concurrent read cannot restore stale effort choices", async () => {
  const p = profile("racing-catalogs");
  const pending = deferred();
  const earlyRead = readModelCatalog(p, "a", () => pending.promise);
  const fresh = catalog();
  await readModelCatalog(p, "b", async () => fresh, true);
  pending.resolve(catalog({ notice: "stale catalog" }));
  assert.equal(await earlyRead, fresh);
  assert.equal(peekModelCatalog(p, "a").value, fresh);
  assert.equal(peekModelCatalog(p, "b").value, fresh);
});

test("switching models mid-refresh joins the read unless the new catalog omits that model", async () => {
  const p = profile("shared-refresh");
  await readModelCatalog(p, "b", async () => catalog());
  for (const includeA of [true, false]) {
    const pending = deferred();
    const refresh = readModelCatalog(p, "b", () => pending.promise, true);
    const manual = catalog({ models: [choice("a")] });
    const switchToA = readModelCatalog(p, "a", async () => manual);
    const next = includeA ? catalog() : catalog({ models: [choice("b")] });
    pending.resolve(next);
    await refresh;
    assert.equal(await switchToA, includeA ? next : manual);
  }
});

test("rebound connections discard old results without overwriting the new account catalog", async () => {
  const p = profile("rebound");
  const old = deferred();
  const oldRead = readModelCatalog(p, "a", () => old.promise);
  await Promise.resolve();
  invalidateModelCatalog(p.id);
  assert.equal(peekModelCatalog(p, "a"), undefined);
  const current = catalog({ notice: "new account" });
  await readModelCatalog(p, "a", async () => current);
  old.resolve(catalog({ notice: "old account" }));
  await assert.rejects(oldRead, /连接配置已变化/);
  assert.equal(peekModelCatalog(p, "a").value, current);
});

test("different connections and changed endpoints never reuse each other's catalog", async () => {
  const p = profile("identity");
  await readModelCatalog(p, "a", async () => catalog());
  assert.equal(peekModelCatalog(profile("identity-2"), "a"), undefined);
  assert.equal(
    peekModelCatalog({ ...p, url: "https://other.invalid/v1" }, "a"),
    undefined,
  );
  invalidateModelCatalog();
  assert.equal(peekModelCatalog(p, "a"), undefined);
});

test("failed cold reads back off while explicit refresh can retry immediately", async () => {
  const p = profile("backoff");
  let calls = 0;
  const failing = async () => {
    calls++;
    throw Error("offline");
  };
  await assert.rejects(readModelCatalog(p, "a", failing), /offline/);
  await assert.rejects(readModelCatalog(p, "a", failing), /offline/);
  assert.equal(calls, 1);
  await readModelCatalog(
    p,
    "a",
    async () => {
      calls++;
      return catalog();
    },
    true,
  );
  assert.equal(calls, 2);
});
