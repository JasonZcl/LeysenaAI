import test from "node:test";
import assert from "node:assert/strict";
import { codeHighlighter } from "../src/code-highlight.ts";

function highlight(lexer, line, reset) {
  const parts = lexer(line, reset);
  assert.equal(
    parts.map((part) => (typeof part === "string" ? part : part.text)).join(""),
    line,
  );
  return parts
    .filter((part) => typeof part !== "string")
    .map((part) => part.syntax);
}

test("highlighting preserves source characters and ignores quotes and slashes inside strings", () => {
  const lexer = codeHighlighter("src/chat-scroll.tsx");
  assert.deepEqual(
    highlight(
      lexer,
      '\tconst url: string = link("https://host/\\"中文\\"<b>", 45); // 示例',
    ),
    ["keyword", "type", "call", "string", "literal", "comment"],
  );
  assert.deepEqual(highlight(lexer, "    "), []);
  assert.deepEqual(highlight(lexer, "<script>alert('text')</script>"), [
    "call",
    "string",
  ]);
});

test("block comments stay local to one file version and one hunk", () => {
  const old = codeHighlighter("lib.rs");
  const current = codeHighlighter("lib.rs");
  assert.deepEqual(highlight(old, "/* ignored"), ["comment"]);
  assert.deepEqual(highlight(current, "fn main()"), ["keyword", "call"]);
  assert.deepEqual(highlight(old, "fn main() */ let x = true;"), [
    "comment",
    "keyword",
    "literal",
  ]);
  assert.deepEqual(highlight(old, "/*"), ["comment"]);
  assert.deepEqual(highlight(old, "let x: u32 = 0xFF;", true), [
    "keyword",
    "type",
    "literal",
  ]);
});

test("markers depend on file type and very long lines remain plain text", () => {
  assert.deepEqual(highlight(codeHighlighter("file.py"), "a // 3 # value"), [
    "literal",
    "comment",
  ]);
  assert.deepEqual(
    highlight(codeHighlighter("index.html"), "<!-- example -->"),
    ["comment"],
  );
  assert.deepEqual(highlight(codeHighlighter("readme.md"), "## type"), []);
  assert.deepEqual(
    highlight(codeHighlighter("bundle.js"), "let x = 2;".repeat(5000)),
    [],
  );
});
