import test from "node:test";
import assert from "node:assert/strict";
import { summarizeProjectChanges } from "../src/project-changes.ts";

const edit = (path, before, after) => ({ path, before, after });
const write = (id, changes, options = {}) => ({
  id,
  seq: id,
  changes,
  tool: "write_file",
  state: "done",
  output: { applied: true },
  ...options,
});

test("turn summaries count only net file edits without dropping undo receipts", () => {
  const steps = [
    write(1, [edit("a.ts", "foo\nbar\n", "draft\nbar\n")]),
    write(2, [edit("b.ts", null, "new")]),
    write(3, [edit("a.ts", "draft\nbar\n", "foo\nbar\nbaz\n")], {
      tool: "replace_text",
    }),
    write(4, [edit("b.ts", "new", null)], { tool: "delete_file" }),
    write(5, [edit("c.ts", "same", "same")]),
    write(6, [edit("d.ts", "one\r\ntwo\r\n", null)], { tool: "delete_file" }),
  ].reverse();
  const copy = structuredClone(steps);
  const summary = summarizeProjectChanges(steps);
  assert.deepEqual(steps, copy);
  assert.deepEqual(summary, {
    files: [
      {
        ...edit("a.ts", "foo\nbar\n", "foo\nbar\nbaz\n"),
        added: 1,
        removed: 0,
      },
      { ...edit("d.ts", "one\r\ntwo\r\n", null), added: 0, removed: 2 },
    ],
    added: 1,
    removed: 2,
    stepIds: [1, 2, 3, 4, 6],
    hasCommands: false,
  });
});

test("receipts must correspond to a successful write rather than a plan or command", () => {
  const changes = [edit("test", "a", "b")];
  const steps = [
    ...[
      "waiting",
      "approved",
      "running",
      "error",
      "denied",
      "undone",
      "interrupted",
    ].map((state, i) => write(i, changes, { state })),
    write(7, changes, { output: { applied: false } }),
    write(8, changes, { output: { applying: true } }),
    write(9, changes, { output: null }),
    write(10, changes, { tool: "search" }),
    write(11, changes, { tool: "run_command", state: "denied" }),
  ];
  assert.deepEqual(summarizeProjectChanges(steps), {
    files: [],
    added: 0,
    removed: 0,
    stepIds: [],
    hasCommands: false,
  });
  assert.deepEqual(
    summarizeProjectChanges([write(12, changes, { tool: "run_command" })]),
    {
      files: [],
      added: 0,
      removed: 0,
      stepIds: [],
      hasCommands: true,
    },
  );
});

test("discontinuous snapshots never credit external edits to the model", () => {
  const first = edit("a", "old\n", "new\n");
  const last = edit("a", "new\noutside\n", "new\noutside\nfinal\n");
  const summary = summarizeProjectChanges([
    write(1, [first]),
    write(2, [], { tool: "run_command", state: "error" }),
    write(3, [edit("a", last.before, "temp\n")]),
    write(4, [edit("a", "temp\n", last.after)]),
  ]);
  assert.deepEqual(summary.files[0].patches, [first, last]);
  assert.equal(summary.added, 2);
  assert.equal(summary.removed, 1);
  assert.equal(summary.hasCommands, true);
  assert.deepEqual(summary.stepIds, [1, 3, 4]);
});

test("empty files and both paths in a move are represented", () => {
  const summary = summarizeProjectChanges([
    write(1, [edit("old", "a", null), edit("new", null, "a")], {
      tool: "move_file",
    }),
    write(2, [edit("blank", null, "")]),
    write(3, [edit("deleted", "", null)], { tool: "delete_file" }),
  ]);
  assert.deepEqual(
    summary.files.map(({ path, added, removed }) => [path, added, removed]),
    [
      ["old", 0, 1],
      ["new", 1, 0],
      ["blank", 0, 0],
      ["deleted", 0, 0],
    ],
  );
  assert.equal(summary.added, 1);
  assert.equal(summary.removed, 1);
  assert.deepEqual(summary.stepIds, [1, 2, 3]);
});

test("a large patch leaves totals unknown but does not hide other files", () => {
  const summary = summarizeProjectChanges([
    write(1, [edit("large", "x".repeat(300001), "y")]),
    write(2, [edit("small", "a", "b")]),
  ]);
  assert.equal(summary.added, null);
  assert.equal(summary.removed, null);
  assert.equal(summary.files[0].added, null);
  assert.equal(summary.files[0].removed, null);
  assert.equal(summary.files[1].added, 1);
  assert.equal(summary.files[1].removed, 1);
});
