import test from "node:test";
import assert from "node:assert/strict";
import { ChatStreams } from "../src/chat-stream.ts";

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
