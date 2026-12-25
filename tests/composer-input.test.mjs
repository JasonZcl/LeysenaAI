import test from "node:test";
import assert from "node:assert/strict";
import {
  PromptHistory,
  promptKey,
  readAttachments,
  slashQuery,
} from "../src/composer-input.ts";

const draft = { body: "", images: [], files: [] };
const doc = { name: "a.txt", type: "text/plain" };
const image = { name: "b.png", type: "image/png" };

test("slash commands leave paths, ordinary text and line breaks alone", () => {
  assert.equal(slashQuery("/"), "");
  assert.equal(slashQuery("/联网"), "联网");
  assert.equal(slashQuery("/BROWSER"), "browser");
  for (const body of [
    "/Users/Jason/a.txt",
    "/tmp/",
    "/browser/index.html",
    "/a.md",
    "https://example.com/",
    "/ 两个斜杠",
    "/\n",
    "消息 /",
  ]) {
    assert.equal(slashQuery(body), null, body);
  }
});

test("slash selection wraps and takes precedence over send and recall", () => {
  assert.equal(promptKey({ key: "ArrowDown" }, 4, 5), 0);
  assert.equal(promptKey({ key: "ArrowUp" }, 0, 5), 4);
  assert.equal(promptKey({ key: "ArrowDown" }, 1, 5), 2);
  assert.equal(promptKey({ key: "Enter" }, 1, 5), "select");
  assert.equal(promptKey({ key: "Tab" }, 0, 1), "select");
  assert.equal(promptKey({ key: "Escape" }, 2, 5), "dismiss");
  assert.equal(promptKey({ key: "Tab" }, 0, 0), undefined);
  assert.equal(promptKey({ key: "Enter" }, 0, 0), "send");
  assert.equal(promptKey({ key: "ArrowUp" }, 0, 0), "recall");
  assert.equal(promptKey({ key: "ArrowDown" }, 0, 0), "newer");
});

test("IME, Shift+Enter and modified navigation stay native", () => {
  for (const count of [0, 5]) {
    for (const key of ["Enter", "ArrowUp", "ArrowDown", "Tab", "Escape"]) {
      for (const flag of [
        { isComposing: true },
        { keyCode: 229 },
        { shiftKey: true },
      ]) {
        assert.equal(promptKey({ key, ...flag }, 0, count), undefined);
      }
    }
    for (const modifier of ["metaKey", "ctrlKey", "altKey"]) {
      const event = { key: "ArrowUp", [modifier]: true };
      assert.equal(promptKey(event, 0, count), undefined);
    }
  }
});

const rows = [
  { id: 1, user: 1, body: "更早" },
  { id: 2, user: 1, body: "正文\n下一行", files: [doc], images: [image] },
  { id: 3, user: 1, body: "  " },
  { id: 4, user: 0, body: "回复" },
];
const caret = (value, start = 0, end = start) => ({
  value,
  selectionStart: start,
  selectionEnd: end,
});

test("Up and Down browse only user text, preserving the original unsent draft", async () => {
  const history = new PromptHistory();
  const original = { ...draft, body: "草稿\n还没发", tool: "code", paths: ["a"] };
  const latest = await history.move("recall", original, rows, false);
  assert.deepEqual(latest, { ...original, body: "正文\n下一行" });
  assert.ok(
    history.canMove("recall", latest, caret(latest.body, latest.body.length)),
  );
  const earliest = await history.move("recall", latest, rows, false);
  assert.equal(earliest.body, "更早");
  assert.equal(await history.move("recall", earliest, rows, false), undefined);
  const again = await history.move("newer", earliest, rows, false);
  assert.deepEqual(again, latest);
  assert.equal(await history.move("newer", again, rows, false), original);
  assert.equal(await history.move("newer", original, rows, false), undefined);
  assert.equal(
    await history.move("recall", draft, rows.slice(2), false),
    undefined,
  );
  assert.equal(await history.move("recall", draft, [], false), undefined);
});

test("history leaves selections, caret navigation and attachments alone", () => {
  const history = new PromptHistory();
  const body = "正文\n下一行";
  assert.ok(history.canMove("recall", draft, caret("")));
  assert.ok(!history.canMove("newer", draft, caret("")));
  for (const selection of [
    caret(body, 0, 2),
    caret(body, 2),
    caret(body, body.length),
  ])
    assert.ok(!history.canMove("recall", { ...draft, body }, selection));
  for (const partial of [{ images: [image] }, { files: [doc] }])
    assert.ok(!history.canMove("recall", { ...draft, ...partial }, caret("")));
});

test("switching chats preserves the draft, while editing commits a recalled question", async () => {
  const history = new PromptHistory();
  const original = { ...draft, body: "未发送" };
  let latest = await history.move("recall", original, rows, false);
  assert.equal(history.leave(latest), original);
  assert.equal(await history.move("newer", draft, rows, false), undefined);
  latest = await history.move("recall", original, rows, false);
  const edited = { ...latest, body: "已编辑" };
  history.sync(edited);
  assert.equal(history.leave(edited), edited);
});

test("history loads older pages on demand, skipping pages without questions", async () => {
  const history = new PromptHistory();
  const calls = [];
  const visible = [{ id: 45, user: 1, body: "最近" }];
  const older = async (before) => {
    calls.push(before);
    if (before === 45)
      return Array.from({ length: 40 }, (_, i) => ({
        id: i + 5, user: 0, body: "回复", hasOlder: i === 0,
      }));
    return rows;
  };
  let current = draft;
  for (const expected of ["最近", "正文\n下一行", "更早"]) {
    current = await history.move("recall", current, visible, true, older);
    assert.equal(current.body, expected);
  }
  assert.equal(
    await history.move("recall", current, visible, true, older),
    undefined,
  );
  assert.deepEqual(calls, [45, 5]);
  assert.equal(visible.length, 1);
});

test("late history pages cannot overwrite a draft, another chat or a newer selection", async () => {
  for (const action of ["edit", "switch", "cancel", "newer"]) {
    const history = new PromptHistory();
    const pending = Promise.withResolvers();
    const visible = [{ id: 5, user: 1, body: "最近" }];
    const latest = await history.move("recall", draft, visible, true);
    const request = history.move(
      "recall", latest, visible, true, () => pending.promise,
    );
    assert.equal(await history.move("recall", latest, visible, true), undefined);
    if (action === "edit") history.sync({ ...latest, body: "编辑中" });
    if (action === "switch") history.leave(latest);
    if (action === "cancel") history.cancelLoad();
    if (action === "newer")
      assert.equal(await history.move("newer", latest, visible, true), draft);
    pending.resolve(rows);
    assert.equal(await request, undefined);
  }
});

test("reading older history can be retried and ignores obsolete errors", async () => {
  const history = new PromptHistory();
  const visible = [{ id: 5, user: 1, body: "最近" }];
  const selected = await history.move("recall", draft, visible, true);
  const older = () => Promise.reject(new Error("offline"));
  const load = () => history.move("recall", selected, visible, true, older);
  await assert.rejects(load(), /offline/);
  const pending = load();
  history.leave(selected);
  assert.equal(await pending, undefined);
});

test("a visit change discards the pending batch and skips remaining files", async () => {
  let visit = 1;
  const old = visit;
  const pending = Promise.withResolvers();
  const read = readAttachments(
    [doc, image],
    () => (visit === old ? draft : undefined),
    () => pending.promise,
    () => assert.fail("image was read after leaving the chat"),
  );
  visit += 2; // A → B → A
  pending.resolve(doc);
  assert.equal(await read, undefined);
});

test("the last file cannot land in a different chat or exceed updated limits", async () => {
  for (const next of [undefined, { ...draft, images: Array(4).fill(image) }]) {
    let current = draft;
    const read = readAttachments(
      [image],
      () => current,
      () => assert.fail("unexpected document"),
      async () => image,
    );
    current = next;
    if (next) await assert.rejects(read, /4 张图片/);
    else assert.equal(await read, undefined);
  }
});

test("mixed reads return additions only, and a failed batch stays atomic", async () => {
  const read = (files) =>
    readAttachments(
      files,
      () => draft,
      async () => doc,
      async () => image,
    );
  assert.deepEqual(await read([doc, image]), { files: [doc], images: [image] });
  await assert.rejects(read(Array(5).fill(doc)), /4 份资料/);
  await assert.rejects(read(Array(5).fill(image)), /4 张图片/);
  assert.deepEqual(draft, { body: "", images: [], files: [] });
});
