import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Markdown from "react-markdown";
import { remarkReplyLabels } from "../src/reply-markdown.ts";

const render = (body) =>
  renderToStaticMarkup(
    createElement(Markdown, { remarkPlugins: [remarkReplyLabels] }, body),
  );
test("Chinese reply labels render even with misplaced Markdown spacing", () => {
  for (const spacing of ["", " ", "  "])
    assert.equal(
      render("**当前执行状态：" + spacing + "**本轮"),
      "<p><strong>当前执行状态：</strong>本轮</p>",
    );
  assert.equal(
    render("**结果：** 正常"),
    "<p><strong>结果：</strong> 正常</p>",
  );
});
test("label repair respects code, escapes and ordinary Markdown", () => {
  for (const body of [
    "`**状态： **内容`",
    "\\*\\*状态： \\*\\*内容",
    "~~~txt\n**状态： **内容\n~~~",
  ])
    assert.doesNotMatch(render(body), /<strong>/);
  assert.match(render("**普通粗体**"), /<strong>普通粗体<\/strong>/);
});
