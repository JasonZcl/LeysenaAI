import assert from "node:assert/strict";
import test from "node:test";
import {
  addTab,
  externalTarget,
  maxTabs,
  updateTab,
} from "../src/browser-tabs.ts";

const empty = { tabs: [], active: 0 };
const a = "https://example.org/a";
const b = "https://example.org/b";
const failed = { loading: false, navigationFailed: true, error: "导航失败" };
const loaded = { loading: false, navigationFailed: false, error: "" };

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
