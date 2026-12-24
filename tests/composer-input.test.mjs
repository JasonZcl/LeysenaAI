import test from "node:test";
import assert from "node:assert/strict";
import {
  previousPrompt,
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

test("recall only restores the latest user text into an empty composer", () => {
  const rows = [
    { user: 1, body: "更早" },
    { user: 1, body: "正文\n下一行", files: [doc], images: [image] },
    { user: 1, body: "  " },
    { user: 0, body: "回复" },
  ];
  assert.equal(previousPrompt(rows, draft, 0), "正文\n下一行");
  assert.equal(previousPrompt(rows.slice(2), draft, 0), undefined);
  assert.equal(previousPrompt([], draft, 0), undefined);
  assert.equal(previousPrompt(rows, draft, 1), undefined);
  for (const partial of [
    { body: " " },
    { images: [image] },
    { files: [doc] },
  ]) {
    assert.equal(previousPrompt(rows, { ...draft, ...partial }, 0), undefined);
  }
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
