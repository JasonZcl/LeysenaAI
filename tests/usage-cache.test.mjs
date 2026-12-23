import test from "node:test";
import assert from "node:assert/strict";
import { createUsageCache } from "../src/usage-cache.ts";

const profile = (id) => ({
  id,
  url: "https://example.invalid/v1",
  protocol: "chat",
});
const defer = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};
const flush = () => new Promise((resolve) => setImmediate(resolve));

test("Usage cache coalesces reads and keeps warm snapshots through ordinary local updates", async () => {
  const pending = defer();
  let reads = 0,
    locals = 0,
    now = 1000;
  const cache = createUsageCache({
    remote: () => {
      reads++;
      return pending.promise;
    },
    local: async () => ({ calls: ++locals }),
    now: () => now,
  });
  const entry = cache.get(profile("a"));
  assert.equal(cache.get(profile("a")), entry);
  const first = cache.remote(entry);
  assert.equal(cache.remote(entry), first);
  assert.equal(cache.remote(entry, true), first);
  await cache.local(entry, 1, "2026-12");
  assert.equal(reads, 1);
  assert.equal(entry.state.local.calls, 1);
  pending.resolve({ sourceLabel: "a" });
  await first;
  assert.equal(entry.state.snapshot.sourceLabel, "a");
  await cache.local(entry, 2, "2026-12");
  await cache.remote(entry);
  assert.equal(entry.state.snapshot.sourceLabel, "a");
  assert.equal(reads, 1);
  assert.equal(locals, 2);
  assert.equal(entry.state.loading, false);
});

test("Usage configuration invalidation discards in-flight snapshots even for inactive entries", async () => {
  const a = defer(),
    b = defer();
  let reads = 0;
  const cache = createUsageCache({
    remote: () => (++reads === 1 ? a.promise : b.promise),
    local: async () => ({}),
  });
  const entry = cache.get(profile("a"));
  const old = cache.remote(entry);
  await flush();
  cache.invalidate("a");
  const current = cache.remote(entry);
  await flush();
  a.resolve({ sourceLabel: "old account" });
  await old;
  assert.equal(entry.state.snapshot, undefined);
  assert.equal(entry.state.loading, true);
  b.resolve({ sourceLabel: "new account" });
  await current;
  assert.equal(entry.state.snapshot.sourceLabel, "new account");
  cache.invalidate();
  assert.equal(entry.state.snapshot, undefined);
});

test("A completed conversation during a pending read triggers one later refresh without clearing data", async () => {
  const a = defer(),
    b = defer();
  let reads = 0;
  const cache = createUsageCache({
    remote: () => (++reads === 1 ? a.promise : b.promise),
    local: async () => ({}),
  });
  const entry = cache.get(profile("a"));
  entry.listeners.add(() => {});
  const first = cache.remote(entry);
  cache.changed("a");
  cache.changed("a");
  a.resolve({ sourceLabel: "previous observation" });
  await first;
  await flush();
  assert.equal(reads, 2);
  assert.equal(entry.state.snapshot.sourceLabel, "previous observation");
  b.resolve({ sourceLabel: "after conversation" });
  await entry.remotePending;
  assert.equal(entry.state.snapshot.sourceLabel, "after conversation");
  assert.equal(entry.state.loading, false);
});

test("Usage entries isolate providers and local month changes cannot retain previous-month results", async () => {
  const firstMonth = defer();
  const cache = createUsageCache({
    remote: async (p) => ({ sourceLabel: p.id }),
    local: async (_p, month) =>
      month === "2026-12" ? firstMonth.promise : { calls: 0 },
  });
  const a = cache.get(profile("a")),
    b = cache.get(profile("b"));
  a.listeners.add(() => {});
  await Promise.all([cache.remote(a), cache.remote(b)]);
  assert.equal(a.state.snapshot.sourceLabel, "a");
  assert.equal(b.state.snapshot.sourceLabel, "b");
  const old = cache.local(a, 1, "2026-12");
  cache.local(a, 1, "2027-01");
  firstMonth.resolve({ calls: 50 });
  await old;
  await flush();
  assert.equal(a.state.local.calls, 0);
  cache.invalidate("a");
  assert.equal(a.state.snapshot, undefined);
  assert.equal(b.state.snapshot.sourceLabel, "b");
});
