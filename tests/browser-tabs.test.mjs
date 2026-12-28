import assert from "node:assert/strict";
import test from "node:test";
import {
  addTab,
  externalTarget,
  manualTabsFull,
  maxTabs,
  syncTaskTabs,
  updateTab,
} from "../src/browser-tabs.ts";

const empty = { tabs: [], active: 0 };
const a = "https://example.org/a";
const b = "https://example.org/b";
const failed = { loading: false, navigationFailed: true, error: "导航失败" };
const loaded = { loading: false, navigationFailed: false, error: "" };

test("task inventory attaches by opaque key and keeps manual tabs and pending navigation independent", () => {
  const manual = addTab(empty, a, 1);
  const task = {
    key: "first",
    chat: "one",
    mid: 7,
    tabId: 1,
    url: a,
    loading: true,
    selected: 1,
    running: true,
  };
  const first = syncTaskTabs(manual, [{ id: 2, task }], "first");
  assert.equal(first.active, 2);
  assert.equal(first.tabs[0], manual.tabs[0]);
  assert.equal(externalTarget(first.tabs[1]), undefined);
  const preferred = updateTab(first, 2, { desktop: true });
  const done = syncTaskTabs(preferred, [
    { id: 3, task: { ...task, url: b, loading: false, running: false } },
  ]);
  assert.equal(done.tabs.length, 2);
  assert.equal(done.active, 2);
  assert.equal(done.tabs[1].address, b);
  assert.equal(done.tabs[1].desktop, true);
  assert.equal(done.tabs[1].request, first.tabs[1].request);
  const next = syncTaskTabs(
    done,
    [{ id: 4, task: { ...task, key: "other", chat: "two" } }],
    "other",
  );
  assert.equal(next.active, 4);
  assert.equal(next.tabs[0], manual.tabs[0]);
  assert.equal(next.tabs[1].desktop, undefined);
  assert.deepEqual(syncTaskTabs(next, []), manual);
});

test("matching a layout and refreshing a Stitch download use one tab per project", () => {
  const show = (state, project, path, id) =>
    addTab(state, "preview:0/index/" + path, id, {
      mid: 0,
      local: true,
      gallery: true,
      stitchProject: project,
      canvas: true,
      path,
    });
  const first = show(addTab(empty, a, 1), "123", "a", 2);
  const other = show(first, "321", "b", 3);
  const fresh = show(other, "123", "c", 4);
  assert.equal(fresh.tabs.length, 3);
  assert.equal(fresh.active, 2);
  assert.equal(fresh.tabs[0], first.tabs[0]);
  assert.equal(fresh.tabs[1].request.preview.path, "c");
  assert.equal(fresh.tabs[2], other.tabs[2]);
  assert.equal(fresh.tabs[1].loading, true);
  assert.equal(externalTarget(fresh.tabs[1]), undefined);
  assert.equal(show(fresh, "123", "c", 5).tabs, fresh.tabs);
  assert.equal(
    updateTab(fresh, 2, { loading: false }, first.tabs[1].request),
    fresh,
  );
});

test("reopening a local delivery uses the same offline reader and cannot retarget a task", () => {
  const preview = {
    mid: 1,
    path: "output/index.html",
    gallery: true,
    local: true,
  };
  const original = addTab(
    empty,
    "preview:1/index/output/index.html",
    1,
    preview,
  );
  assert.equal(externalTarget(original.tabs[0]), undefined);
  const restored = addTab(original, original.tabs[0].address, 2, preview);
  assert.equal(restored.tabs, original.tabs);
  const task = {
    key: "automation",
    chat: "chat",
    mid: 7,
    tabId: 1,
    url: b,
    loading: false,
    running: true,
    selected: 1,
  };
  const active = syncTaskTabs(original, [{ id: 3, task }], "automation");
  const clicked = addTab(active, b, 4);
  assert.equal(clicked.active, 4);
  assert.equal(clicked.tabs[1], active.tabs[1]);
  assert.equal(clicked.tabs[2].task, undefined);
});

test("live task tabs do not consume the separate manual browser quota", () => {
  const tasks = Array.from({ length: maxTabs }, (_, i) => ({
    id: i + 1,
    task: { key: String(i), url: a, loading: false },
  }));
  let state = syncTaskTabs(empty, tasks);
  for (let i = 1; i <= maxTabs; i++) {
    assert.equal(manualTabsFull(state.tabs), false);
    state = addTab(state, b + i, maxTabs + i);
  }
  assert.equal(state.tabs.length, 2 * maxTabs);
  assert.equal(manualTabsFull(state.tabs), true);
  assert.equal(addTab(state, b, 51).limitReached, true);
  assert.equal(addTab(state, b + 1, 52).active, maxTabs + 1);
});

test("retrying a failed chat link reloads its existing tab, even at the tab limit", () => {
  let state = addTab(empty, a, 1);
  const first = state.tabs[0].request;
  state = updateTab(state, 1, failed, first);
  for (let id = 2; id <= maxTabs; id++) state = addTab(state, a + "/" + id, id);
  assert.equal(addTab(state, b, 25).limitReached, true);
  const retry = addTab(state, a, 26);
  assert.equal(retry.tabs.length, maxTabs);
  assert.equal(retry.active, 1);
  assert.equal(retry.tabs[0].loading, true);
  assert.equal(retry.tabs[0].error, "");
  assert.notEqual(retry.tabs[0].request, first);
  assert.equal(retry.tabs[1], state.tabs[1]);
  assert.equal(updateTab(retry, 1, failed, first), retry);
  assert.equal(updateTab(empty, 1, failed, first), empty);
});

test("the system browser gets the intended destination while a new address is pending or failed", () => {
  const first = updateTab(addTab(empty, a, 1), 1, loaded);
  const request = { url: b };
  const pending = updateTab(first, 1, {
    request,
    address: b,
    loading: true,
    landing: undefined,
  });
  assert.equal(externalTarget(pending.tabs[0]), b);
  assert.equal(updateTab(pending, 1, failed, first.tabs[0].request), pending);
  const failure = updateTab(pending, 1, failed, request);
  assert.equal(externalTarget(failure.tabs[0]), b);
  const redirected = updateTab(failure, 1, { ...loaded, address: b + "#page" });
  assert.equal(externalTarget(redirected.tabs[0]), undefined);
});

test("reopening a pending or redirected link preserves its page and history", () => {
  const first = addTab(empty, a, 1);
  assert.equal(addTab(first, a, 2).tabs, first.tabs);
  const redirected = updateTab(first, 1, { ...loaded, address: b });
  const toolbarError = updateTab(redirected, 1, {
    error: "无法打开系统浏览器",
  });
  assert.equal(addTab(toolbarError, a, 3).tabs, toolbarError.tabs);
  assert.equal(externalTarget(toolbarError.tabs[0]), undefined);
  const moved = updateTab(redirected, 1, { ...loaded, address: b + "/other" });
  assert.equal(addTab(moved, a, 4).tabs.length, 2);
});
