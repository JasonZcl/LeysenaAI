import test from "node:test";
import assert from "node:assert/strict";
import {
  ChildProgressStore,
  childProgressLabel,
} from "../src/child-progress.ts";

const reading = {
  call: 2,
  phase: "waiting",
  idleMs: 65000,
  elapsedMs: 87000,
  receivedChars: 0,
  paused: false,
};

test("all child rows and drawer share one counter read, never overlapping", async () => {
  const results = [];
  const timers = new Set();
  const updates = [];
  const store = new ChildProgressStore(
    (mid) => {
      const result = Promise.withResolvers();
      results.push({ mid, ...result });
      return result.promise;
    },
    (tick) => {
      timers.add(tick);
      return () => timers.delete(tick);
    },
  );
  const first = store.subscribe(6, () => updates.push("main"));
  const second = store.subscribe(6, () => updates.push("drawer"));
  assert.equal(timers.size, 1);
  const [tick] = timers;
  await tick();
  assert.equal(results.length, 1);
  results[0].resolve({ 1: reading });
  await results[0].promise;
  assert.deepEqual(updates, ["main", "drawer"]);
  assert.equal(store.snapshot(6, 1), reading);
  assert.equal(store.snapshot(6, 2), undefined);
  assert.equal(store.snapshot(7, 1), undefined);
  first();
  const renewed = tick();
  second();
  assert.equal(timers.size, 0);
  const next = store.subscribe(6, () => updates.push("remount"));
  results[1].resolve({ 2: reading });
  await renewed;
  assert.equal(store.snapshot(6, 2), undefined);
  assert.deepEqual(updates, ["main", "drawer"]);
  results[2].reject(Error("temporarily offline"));
  await results[2].promise.catch(() => {});
  assert.equal(store.snapshot(6, 1), undefined);
  assert.deepEqual(updates, ["main", "drawer", "remount"]);
  next();
  assert.equal(timers.size, 0);
});

test("child status distinguishes active text, long silence and a paused parent", () => {
  assert.equal(childProgressLabel(reading), "等待模型 1 分 5 秒 · 第 2 次调用");
  assert.equal(childProgressLabel({ ...reading, paused: true }), "");
  assert.equal(childProgressLabel({ ...reading, phase: "processing" }), "");
  const partial = { ...reading, phase: "receiving", receivedChars: 2048 };
  assert.match(childProgressLabel(partial), /2,048 字符 · 1 分 5 秒 无新内容/);
  assert.match(childProgressLabel({ ...partial, idleMs: 500 }), /接收中/);
});
