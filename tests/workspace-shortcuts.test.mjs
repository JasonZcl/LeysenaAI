import test from "node:test";
import assert from "node:assert/strict";
import {
  matchesCommand,
  workspaceShortcut,
} from "../src/workspace-shortcuts.ts";

test("main window shortcuts use Command or Control, including Shift P", () => {
  for (const modifier of [{ ctrlKey: true }, { metaKey: true }]) {
    for (const [key, action] of Object.entries({
      k: "menu",
      f: "find",
      b: "sidebar",
      n: "new",
      ",": "settings",
      t: "browser",
      l: "address",
    })) {
      assert.equal(workspaceShortcut({ key, ...modifier }), action);
      assert.equal(
        workspaceShortcut({ key, ...modifier, shiftKey: true }),
        undefined,
      );
    }
    assert.equal(
      workspaceShortcut({ key: "P", shiftKey: true, ...modifier }),
      "menu",
    );
  }
});

test("composition, other shortcuts and previously handled keystrokes stay local", () => {
  for (const override of [
    { metaKey: false },
    { altKey: true },
    { isComposing: true },
    { keyCode: 229 },
    { defaultPrevented: true },
    { key: "p" },
    { key: "a" },
  ])
    assert.equal(
      workspaceShortcut({ key: "k", metaKey: true, ...override }),
      undefined,
    );
});

test("menu matches Chinese labels and English aliases and combines terms", () => {
  assert.ok(matchesCommand(" 新建  chat ", "新建对话", "New Chat"));
  assert.ok(matchesCommand("MODEL", "模型连接", "models"));
  assert.ok(matchesCommand("", "设置"));
  assert.ok(!matchesCommand("任务 chat", "新建对话", "new chat"));
});
