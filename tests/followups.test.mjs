import test from "node:test";
import assert from "node:assert/strict";
import { canQueueDuring, queuedDraft } from "../src/followups.ts";
import { sidebarActivity } from "../src/sidebar-activity.ts";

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
