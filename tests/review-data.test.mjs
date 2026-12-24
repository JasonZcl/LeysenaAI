import test from "node:test";
import assert from "node:assert/strict";
import { reviewCounts, changeLabel, filterFiles } from "../src/review-data.ts";

test("review totals distinguish clean, empty and uncounted files", () => {
  const text = { path: "a.ts", added: 1234, removed: 3 };
  const binary = { path: "binary", added: null, removed: null };
  assert.equal(reviewCounts([binary]), null);
  assert.equal(reviewCounts([]), null);
  assert.deepEqual(
    reviewCounts([text, { path: "other", added: 2, removed: 1 }]),
    { added: 1236, removed: 4, partial: false },
  );
  assert.deepEqual(reviewCounts([text, binary]), {
    added: 1234,
    removed: 3,
    partial: true,
  });
  assert.deepEqual(reviewCounts([text], true), {
    added: 1234,
    removed: 3,
    partial: true,
  });
  assert.deepEqual(reviewCounts([{ path: "empty", added: 0, removed: 0 }]), {
    added: 0,
    removed: 0,
    partial: false,
  });
});

test("review searches filenames and original paths with Windows separators", () => {
  const a = { path: "src/新名字.ts", oldPath: "Legacy/Previous.ts" };
  const b = { path: "src/Other.ts" };
  const files = [a, b];
  assert.deepEqual(filterFiles(files, "  legacy\\PREVIOUS "), [a]);
  assert.deepEqual(filterFiles(files, "新名字"), [a]);
  assert.deepEqual(filterFiles(files, "OTHER"), [b]);
  assert.deepEqual(filterFiles(files, "[invalid"), []);
  assert.equal(filterFiles(files, " "), files);
});

test("Git review labels combine index and worktree status", () => {
  for (const [status, label] of [
    ["UU", "冲突"],
    ["DD", "冲突"],
    ["??", "新增"],
    ["A ", "新增"],
    ["AM", "新增"],
    ["RM", "重命名"],
    [" M", "修改"],
    [" D", "删除"],
    ["D ", "删除"],
  ])
    assert.equal(changeLabel(status), label);
});
