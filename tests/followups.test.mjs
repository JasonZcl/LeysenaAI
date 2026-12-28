import test from "node:test";
import assert from "node:assert/strict";
import {
  canQueueDuring,
  canSteerDuring,
  followupMode,
  queuedDraft,
  waitingQueue,
} from "../src/followups.ts";
import { sidebarActivity } from "../src/sidebar-activity.ts";

test("only a running project agent offers steering, never a pending decision or browser", () => {
  const active = { state: "running", tool: "agent", projectMode: "inspect" };
  for (const projectMode of ["inspect", "preview", "apply"])
    assert.equal(canSteerDuring({ ...active, projectMode }), true);
  assert.equal(canSteerDuring(undefined), false);
  for (const changes of [
    { job: "scheduled" },
    { workflow: 0 },
    { state: "done" },
    { state: "stopped" },
    { tool: "project-pending" },
    { tool: "code" },
    { projectMode: undefined },
    { projectMode: "web" },
    { projectMode: "browser" },
  ])
    assert.equal(canSteerDuring({ ...active, ...changes }), false);
});
test("the temporary shortcut switches only between two available followup modes", () => {
  for (const preferred of ["queue", "steer"]) {
    assert.equal(followupMode(preferred, true), preferred);
    assert.notEqual(followupMode(preferred, true, true), preferred);
    assert.equal(followupMode(preferred, false), "queue");
    assert.equal(followupMode(preferred, false, true), "queue");
  }
});
test("the queue preserves native order and excludes held, steering, stopping and stale rows", () => {
  const row = { afterMid: 4, interrupt: 0, reason: "", target: "either" };
  const rows = [
    { ...row, id: 1, target: "current" },
    { ...row, id: 9 },
    { ...row, id: 2, interrupt: 1 },
    { ...row, id: 3, reason: "已停止" },
    { ...row, id: 6, afterMid: 2 },
    { ...row, id: 5, target: "next" },
  ];
  assert.deepEqual(
    waitingQueue(rows, 4).map((r) => r.id),
    [9, 5],
  );
  assert.deepEqual(waitingQueue(rows, undefined), []);
});
test("ordinary and active agent turns can accept followups, manual tools and jobs cannot", () => {
  const m = { workflow: null };
  for (const tool of [undefined, "", "agent", "project-pending"])
    assert.equal(canQueueDuring({ ...m, tool }), true);
  for (const row of [
    undefined,
    { workflow: 0 },
    { workflow: 4 },
    { ...m, tool: "image" },
    { ...m, job: "scheduled" },
  ])
    assert.equal(canQueueDuring(row), false);
});
test("retrieving a draft restores files, not authority or a cross-project path", () => {
  const plain = {
    body: "要求",
    files: [{ name: "a" }],
    images: [{ name: "b" }],
    workflow: null,
  };
  const source = {
    ...plain,
    agentProject: "p",
    agentRoot: "a",
    startPaths: ["src/lib.rs"],
    agentApproval: "fullAccess",
    tool: "web",
    previousRequest: "旧要求",
    reviewId: "old",
  };
  assert.deepEqual(queuedDraft(source, "p", "a"), {
    ...plain,
    tool: "code",
    codeAgent: true,
    paths: ["src/lib.rs"],
  });
  assert.deepEqual(queuedDraft(source, "p", "b"), plain);
  assert.deepEqual(queuedDraft(source, "q", "a"), plain);
  assert.deepEqual(queuedDraft({ ...source, codeAgent: false }, "p", "a"), {
    ...plain,
    codeAgent: false,
  });
});
test("an unsent request is visible in a collapsed folder without looking like an active turn", () => {
  const row = { id: "a", folder: "project", secondary: "group" };
  const held = sidebarActivity([], [], [row]);
  assert.equal(held.chats.get("a"), "held");
  assert.equal(held.folders.get("group"), "held");
  const live = sidebarActivity([{ ...row, waiting: 1 }], [], [row]);
  assert.equal(live.chats.get("a"), "waiting");
  assert.equal(live.folders.get("project"), "waiting");
  assert.equal(sidebarActivity().chats.has("a"), false);
});
