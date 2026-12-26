import test from "node:test";
import assert from "node:assert/strict";
import { deferredModule } from "../src/deferred-module.ts";

test("deferred views load on first mount and share one import across remounts", async () => {
  const request = Promise.withResolvers();
  let calls = 0;
  const feature = deferredModule(() => {
    calls++;
    return request.promise;
  });
  const initial = feature.read();
  assert.equal(initial.status, "pending");
  assert.equal(calls, 0);

  let staleUpdates = 0;
  const unsubscribe = feature.subscribe(() => staleUpdates++);
  unsubscribe();
  const updates = [];
  feature.subscribe(() => updates.push(feature.read()));
  feature.subscribe(() => updates.push(feature.read()));
  assert.equal(calls, 1);
  assert.equal(feature.read(), initial);
  request.resolve("loaded");
  await request.promise;
  assert.equal(staleUpdates, 0);
  assert.deepEqual(feature.read(), { status: "ready", value: "loaded" });
  assert.deepEqual(updates, [feature.read(), feature.read()]);
  feature.subscribe(() => staleUpdates++);
  await feature.retry();
  assert.equal(calls, 1);
  assert.equal(staleUpdates, 0);
});

test("failed imports stay recoverable without automatic retries on remount", async () => {
  const request = Promise.withResolvers();
  let calls = 0;
  const feature = deferredModule(() => {
    if (++calls === 1) return Promise.reject(new Error("offline"));
    return request.promise;
  });
  const states = [];
  const watch = () => states.push(feature.read().status);
  const unsubscribe = feature.subscribe(watch);
  await Promise.resolve();
  assert.deepEqual(states, ["failed"]);
  unsubscribe();
  feature.subscribe(watch);
  assert.equal(calls, 1);
  const retry = feature.retry();
  await feature.retry();
  assert.equal(calls, 2);
  assert.deepEqual(states, ["failed", "pending"]);
  request.resolve("loaded");
  await retry;
  assert.deepEqual(states, ["failed", "pending", "ready"]);
  assert.equal(feature.read().value, "loaded");
});

test("a synchronous loader error is reported to the mounted view", () => {
  const feature = deferredModule(() => {
    throw new Error("unavailable");
  });
  let state;
  feature.subscribe(() => (state = feature.read().status));
  assert.equal(state, "failed");
});
