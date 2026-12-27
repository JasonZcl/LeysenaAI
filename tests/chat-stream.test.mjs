import test from "node:test";
import assert from "node:assert/strict";
import { ChatStreams } from "../src/chat-stream.ts";

test("a missed delta is filled once, including chunks received while catching up", async () => {
  const snapshot = Promise.withResolvers();
  const reads = [];
  const streams = new ChatStreams((id, mid) => {
    reads.push([id, mid]);
    return snapshot.promise;
  });
  const shown = [];
  streams.subscribe("chat", 42, () => shown.push(streams.read("chat", 42)));
  streams.append("chat", 42, "第一段", 1);
  streams.append("chat", 42, "重复", 1);
  streams.append("chat", 42, "第三段", 3);
  streams.append("chat", 42, "第四段", 4);
  streams.reconcile("chat", 42, 4);
  assert.deepEqual(reads, [["chat", 42]]);
  assert.deepEqual(shown, ["第一段"]);
  snapshot.resolve({ sequence: 3, body: "第一段🌍第三段" });
  await snapshot.promise;
  streams.append("chat", 42, "迟到的第二段", 2);
  streams.reconcile("chat", 42, 4);
  assert.deepEqual(shown, ["第一段", "第一段🌍第三段第四段"]);
  assert.equal(reads.length, 1);
});

test("a heartbeat repairs the last missing event even when generation is paused", async () => {
  let reads = 0;
  const streams = new ChatStreams(async () => {
    reads++;
    return { sequence: 2, body: "完整文本" };
  });
  streams.append("chat", 7, "完整", 1);
  streams.reconcile("chat", 7, 2);
  assert.equal(reads, 0);
  const off = streams.subscribe("chat", 7, () => {});
  await Promise.resolve();
  assert.equal(streams.read("chat", 7), "完整文本");
  streams.reconcile("chat", 7, 2);
  assert.equal(reads, 1);
  off();
});

test("a failed snapshot is retried on reconciliation, never once per chunk", async () => {
  let reads = 0;
  const streams = new ChatStreams(async () => {
    if (++reads === 1) throw Error("temporarily unavailable");
    return { sequence: 101, body: "恢复后的内容" };
  });
  streams.subscribe("chat", 7, () => {});
  streams.append("chat", 7, "第二段", 2);
  await Promise.resolve();
  for (let i = 3; i < 102; i++) streams.append("chat", 7, "…", i);
  assert.equal(reads, 1);
  streams.reconcile("chat", 7, 101);
  await Promise.resolve();
  assert.equal(streams.read("chat", 7), "恢复后的内容");
  assert.equal(reads, 2);
});

test("finished replies and reordered events ignore stale native snapshots", async () => {
  for (const finish of [true, false]) {
    const snapshot = Promise.withResolvers();
    const streams = new ChatStreams(() => snapshot.promise);
    const off = streams.subscribe("chat", 7, () => {});
    streams.append("chat", 7, "甲", 1);
    streams.append("chat", 7, "丙", 3);
    if (finish) streams.finish("chat", 7);
    else streams.append("chat", 7, "乙", 2);
    snapshot.resolve({ sequence: 2, body: "过期回复" });
    await snapshot.promise;
    assert.equal(streams.read("chat", 7), finish ? "甲" : "甲乙丙");
    off();
    streams.finish("chat", 7);
    assert.equal(streams.read("chat", 7), "");
  }
});

test("stream updates are isolated by both chat and message", () => {
  const streams = new ChatStreams();
  const updates = [];
  const unsubscribe = [
    streams.subscribe("a", 7, () => updates.push("a:7")),
    streams.subscribe("b", 7, () => updates.push("b:7")),
    streams.subscribe("a", 8, () => updates.push("a:8")),
  ];
  streams.append("a", 7, "第一段");
  streams.append("b", 7, "另一个会话");
  streams.append("a", 8, "另一条消息");
  streams.append("a", 7, "第二段");
  assert.equal(streams.read("a", 7), "第一段第二段");
  assert.equal(streams.read("b", 7), "另一个会话");
  assert.equal(streams.read("a", 8), "另一条消息");
  assert.deepEqual(updates, ["a:7", "b:7", "a:8", "a:7"]);
  unsubscribe.forEach((off) => off());
});

test("background deltas survive virtualized row unmount and remount", () => {
  const streams = new ChatStreams();
  streams.append("chat", 12, "开始");
  let notifications = 0;
  const off = streams.subscribe("chat", 12, () => notifications++);
  assert.equal(streams.read("chat", 12), "开始");
  streams.append("chat", 12, "生成");
  off();
  streams.append("chat", 12, "，继续接收");
  assert.equal(notifications, 1);
  const remount = streams.subscribe("chat", 12, () => notifications++);
  assert.equal(streams.read("chat", 12), "开始生成，继续接收");
  streams.append("chat", 12, "。\n✅");
  assert.equal(notifications, 2);
  assert.equal(streams.read("chat", 12), "开始生成，继续接收。\n✅");
  remount();
  streams.finish("chat", 12);
  assert.equal(streams.read("chat", 12), "");
});

test("finished text remains visible until the last subscriber releases it", () => {
  const streams = new ChatStreams();
  let notifications = 0;
  const first = streams.subscribe("a", 15, () => notifications++);
  const second = streams.subscribe("a", 15, () => notifications++);
  streams.append("a", 15, "已收到的正文");
  streams.finish("a", 15);
  streams.finish("a", 15);
  streams.append("a", 15, "迟到的数据");
  assert.equal(notifications, 2);
  assert.equal(streams.read("a", 15), "已收到的正文");
  first();
  assert.equal(streams.read("a", 15), "已收到的正文");
  second();
  assert.equal(streams.read("a", 15), "");
  streams.append("a", 15, "过期的更新");
  assert.equal(streams.read("a", 15), "");
  streams.append("a", 16, "下一轮");
  assert.equal(streams.read("a", 16), "下一轮");
});

test("completion before mount rejects late delivery without affecting other chats", () => {
  const streams = new ChatStreams();
  streams.finish("old", 21);
  const off = streams.subscribe("old", 21, () => assert.fail("stale notification"));
  streams.append("old", 21, "旧回复");
  streams.append("new", 21, "新回复");
  assert.equal(streams.read("old", 21), "");
  assert.equal(streams.read("new", 21), "新回复");
  off();
});

test("empty chunks and non-message events do not trigger updates", () => {
  const streams = new ChatStreams();
  let calls = 0;
  const off = streams.subscribe("a", 1, () => calls++);
  streams.append("a", 1, "");
  streams.append("", 1, "无效会话");
  streams.append("a", 0, "无效消息");
  streams.finish("a", 0);
  assert.equal(calls, 0);
  assert.equal(streams.read("", 1), "");
  assert.equal(streams.read("a", 0), "");
  streams.append("a", 1, "有效");
  assert.equal(calls, 1);
  off();
});

test("1000 deltas notify only the active row in a 4000-message conversation", () => {
  const streams = new ChatStreams();
  const calls = new Uint32Array(4000);
  const subscriptions = Array.from({ length: calls.length }, (_, i) =>
    streams.subscribe("long", i + 1, () => calls[i]++),
  );
  for (let i = 0; i < 1000; i++) streams.append("long", 4000, "abcd");
  assert.equal(calls[3999], 1000);
  assert.equal(calls.subarray(0, 3999).some((count) => count !== 0), false);
  assert.equal(streams.read("long", 4000), "abcd".repeat(1000));
  subscriptions.forEach((off) => off());
  streams.finish("long", 4000);
  assert.equal(streams.read("long", 4000), "");
});

test("existing heartbeats can surface quiet initial and partial replies without extra reads", () => {
  let requests = 0;
  const streams = new ChatStreams(async () => {
    requests++;
    return null;
  });
  const visible = [];
  streams.subscribe("chat", 42, () =>
    visible.push(streams.quietTime("chat", 42)),
  );
  streams.reconcile("chat", 42, 0, 29_999);
  assert.deepEqual(visible, []);
  streams.reconcile("chat", 42, 0, 36_000);
  streams.append("chat", 42, "答", 1);
  streams.reconcile("chat", 42, 0, 42_000);
  assert.deepEqual(visible, [36_000, 0]);
  streams.reconcile("chat", 42, 1, 31_000);
  streams.reconcile("chat", 42, 1, 0);
  assert.equal(streams.read("chat", 42), "答");
  assert.deepEqual(visible, [36_000, 0, 31_000, 0]);
  assert.equal(requests, 0);
});
