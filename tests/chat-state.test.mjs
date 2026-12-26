import test from "node:test";
import assert from "node:assert/strict";
import { PromptHistory } from "../src/composer-input.ts";
import {
  isSubmittedDraft,
  leaveComposer,
  refreshMessages,
} from "../src/chat-state.ts";

const draft = (body) => ({ body, files: [], images: [], workflow: null });

test("a delayed chat lookup snapshots edits and attachment reads at departure", async () => {
  const drafts = new Map();
  const history = new PromptHistory();
  const lookup = Promise.withResolvers();
  let current = { key: "a", model: "first", draft: draft("旧草稿") };
  const opened = lookup.promise.then(() =>
    leaveComposer(drafts, current, history, false),
  );
  const edited = { ...draft("新输入"), files: [{ name: "note.md" }] };
  current = { key: "a", model: "second", draft: edited };
  lookup.resolve();
  await opened;
  assert.deepEqual(drafts.get("a"), { model: "second", draft: edited });
});

test("send completion after A → B → A clears only the same submitted draft", () => {
  const drafts = new Map();
  const history = new PromptHistory();
  const submitted = draft("要发的内容");
  const first = { key: "a", model: "model", draft: submitted };
  leaveComposer(drafts, first, history, false);
  const second = { ...first, key: "b", draft: draft("其他会话") };
  assert.equal(isSubmittedDraft("b", second.draft, "a", submitted), false);
  leaveComposer(drafts, second, history, false);
  const restored = drafts.get("a").draft;
  assert.equal(isSubmittedDraft("a", restored, "a", submitted), true);
  for (const edited of [draft("新输入"), { ...submitted }])
    assert.equal(isSubmittedDraft("a", edited, "a", submitted), false);
  assert.equal(isSubmittedDraft("new:b", submitted, "new:a", submitted), false);
});

const page = (start, count, more) =>
  Array.from({ length: count }, (_, i) => ({
    id: start + i,
    ...(i === 0 && { hasOlder: more }),
  }));

test("refreshing the latest page preserves the actual oldest-row boundary", () => {
  for (const more of [true, false]) {
    const loaded = [...page(1, 2, more), ...page(3, 40, true)];
    const recent = page(5, 40, true);
    const merged = refreshMessages(loaded, recent);
    assert.equal(merged.length, 44);
    assert.equal(merged[0].hasOlder, more);
    assert.equal(merged[4], recent[0]);
    assert.equal(merged.at(-1).id, 44);
  }
  const exact = page(1, 40, false);
  assert.equal(refreshMessages([], exact)[0].hasOlder, false);
  assert.equal(refreshMessages(page(1, 80, false), exact), exact);
  assert.deepEqual(refreshMessages(exact, []), []);
});

test("a centered search window can overlap a live page without losing the target", () => {
  const located = page(1, 31, false);
  const live = page(22, 40, true);
  const merged = refreshMessages(located, live);
  assert.equal(merged[0].hasOlder, false);
  assert.equal(merged[11].id, 12);
  assert.equal(merged[21], live[0]);
  assert.equal(merged.length, 61);
});
