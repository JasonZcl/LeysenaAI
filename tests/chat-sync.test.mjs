import test from "node:test";
import assert from "node:assert/strict";
import { messageReader, missedTurns } from "../src/chat-sync.ts";

function fixture() {
  const reads = [];
  const updates = [];
  const reader = messageReader(
    () => {
      const request = Promise.withResolvers();
      reads.push(request);
      return request.promise;
    },
    (rows, error) => updates.push({ rows, error }),
  );
  return { reads, updates, ...reader };
}

test("overlapping starts and finishes share one reader and await the final state", async () => {
  const f = fixture();
  const first = f.refresh();
  for (let i = 0; i < 50; i++) assert.equal(first, f.refresh());
  assert.equal(f.reads.length, 1);
  f.reads[0].resolve([{ state: "running" }]);
  await f.reads[0].promise;
  assert.equal(f.reads.length, 2);
  f.reads[1].resolve([{ state: "done" }]);
  await first;
  assert.deepEqual(
    f.updates.map(({ rows }) => rows[0].state),
    ["running", "done"],
  );
});

test("closing an old visit suppresses late errors, stale rows and queued reads", async () => {
  for (const action of ["resolve", "reject"]) {
    const f = fixture();
    const read = f.refresh();
    void f.refresh();
    f.close();
    f.reads[0][action]("old");
    await read;
    await f.refresh();
    assert.equal(f.reads.length, 1);
    assert.deepEqual(f.updates, []);
  }
});

test("chat read failures are retryable without clearing the current rows", async () => {
  const f = fixture();
  const first = f.refresh();
  f.reads[0].reject("busy");
  await first;
  assert.deepEqual(f.updates, [{ rows: undefined, error: "busy" }]);
  const retry = f.refresh();
  f.reads[1].resolve([{ id: 3 }]);
  await retry;
  assert.deepEqual(f.updates.at(-1), { rows: [{ id: 3 }], error: "" });
});

test("a synchronous read error does not leave the reader permanently busy", async () => {
  const updates = [];
  let attempts = 0;
  const reader = messageReader(
    () => {
      if (++attempts === 1) throw Error("local read failed");
      return Promise.resolve([{ id: 8 }]);
    },
    (rows, error) => updates.push(rows ?? error),
  );
  await reader.refresh();
  await reader.refresh();
  assert.deepEqual(updates, ["Error: local read failed", [{ id: 8 }]]);
});

const known = [{ id: "c", mid: 42, stopping: 0 }];
const live = [{ id: "c", mid: 42, paused: false, stopping: false }];
test("healthy activity and idle workspaces do not request full message pages", () => {
  const ok = { reload: false, refresh: false, finished: [] };
  assert.deepEqual(missedTurns(known, [], live, "c", 42), ok);
  assert.deepEqual(missedTurns([], [], [], "c"), ok);
  assert.deepEqual(missedTurns(known, [], live, "another"), ok);
});

test("missed completions settle the exact turn even if a new one has started", () => {
  for (const current of [[], [{ ...live[0], mid: 44 }]]) {
    const update = missedTurns(known, [], current, "c", 42);
    assert.ok(update.reload && update.refresh);
    assert.deepEqual(update.finished, known);
  }
  assert.deepEqual(missedTurns([], [], [], "c", 42).finished, [
    { id: "c", mid: 42 },
  ]);
  assert.ok(missedTurns([], [], live, "c").reload);
  assert.equal(missedTurns(known, [], [], "another").reload, false);
  assert.ok(missedTurns(known, ["c"], live, "c", 42).refresh);
});
