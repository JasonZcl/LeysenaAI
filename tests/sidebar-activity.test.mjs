import test from "node:test";
import assert from "node:assert/strict";
import { folderPreview, sidebarActivity } from "../src/sidebar-activity.ts";

const running = (id) => ({
  id,
  folder: "project",
  secondary: null,
  waiting: 0,
  stopping: 0,
});

test("collapsed projects and groups prioritize pending approvals in either order", () => {
  const rows = [
    running("a"),
    { ...running("b"), secondary: "group" },
    { ...running("c"), secondary: "group", waiting: 1 },
  ];
  for (const active of [rows, rows.toReversed()]) {
    const { chats, folders } = sidebarActivity(active, ["b"]);
    assert.equal(chats.get("a"), "running");
    assert.equal(chats.get("b"), "paused");
    assert.equal(chats.get("c"), "waiting");
    assert.equal(folders.get("project"), "waiting");
    assert.equal(folders.get("group"), "waiting");
  }
});

test("stopping takes precedence and completed turns leave no stale status", () => {
  const row = { ...running("a"), waiting: 1 };
  assert.equal(sidebarActivity([row], ["a"]).chats.get("a"), "waiting");
  const stopping = sidebarActivity([{ ...row, stopping: 1 }], ["a"]);
  assert.equal(stopping.chats.get("a"), "stopping");
  const finished = sidebarActivity([], ["a"]);
  assert.equal(finished.chats.size, 0);
  assert.equal(finished.folders.size, 0);
  assert.equal(sidebarActivity([running("a")]).chats.get("a"), "running");
});

test("folder preview keeps pinned and five recent chats plus older live turns once", () => {
  const rows = Array.from("abcdefghij", (id) => ({
    id,
    pinned: Number(id === "a"),
  }));
  const { chats } = sidebarActivity(["a", "b", "h", "j"].map(running));
  assert.deepEqual(
    folderPreview(rows, chats).map((r) => r.id),
    Array.from("abcdefhj"),
  );
  assert.equal(folderPreview(rows, new Map()).length, 6);
  assert.equal(rows.length, 10);
});
