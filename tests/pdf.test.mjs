import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { extractText, getDocumentProxy } from "unpdf";
import { makePdf } from "../src/pdf.ts";
const font = readFileSync(
  "node_modules/@fontsource/noto-sans-sc/files/noto-sans-sc-chinese-simplified-400-normal.woff",
);
const read = async (raw) => (await extractText(await makePdf(raw, font))).text;
test("PDF uses searchable Chinese text and repeats table headers", async () => {
  const raw =
    "# 采购订单核对\n\n## 待确认事项\n- **采购员**核对供应商报价和到货时间。\n- 财务复核税率与付款条件。\n\n| 采购单号 | 物料名称 | 数量 | 处理意见 |\n| --- | --- | ---: | --- |\n" +
    Array.from(
      { length: 68 },
      (_, i) =>
        "| PO-" +
        String(i + 1).padStart(4, "0") +
        " | 打印纸 | " +
        i +
        " | " +
        (i % 4 === 0 ? "核对到货日期，确认后再提交审批。" : "等待收货") +
        " |",
    ).join("\n");
  const doc = await getDocumentProxy(await makePdf(raw, font));
  try {
    assert.ok(doc.numPages >= 3);
    let text = "";
    for (let page = 1; page <= doc.numPages; page++) {
      const { items } = await (await doc.getPage(page)).getTextContent();
      const visible = items.map((c) => c.str).join("");
      assert.ok(visible.includes("采购单号") && visible.includes("处理意见"));
      for (const part of items.filter((p) => p.str?.trim())) {
        const [x, y] = part.transform.slice(4);
        assert.ok(
          x >= 44 && x + part.width <= 552 && y >= 46 && y <= 795,
          [x, y, part.width].join(" "),
        );
      }
      text += visible;
    }
    for (const v of ["采购员", "PO-0001", "PO-0068"])
      assert.ok(text.includes(v), v);
    assert.doesNotMatch(text, /[|#*]|---/);
  } finally {
    await doc.cleanup();
  }
});
test("Long rows continue over pages with no dropped glyphs", async () => {
  const pages = await read(
    "| 编号 | 条款 |\n| --- | --- |\n| 001 | " +
      "甲".repeat(5000) +
      "最终条款 |",
  );
  assert.ok(pages.length >= 3);
  assert.ok(pages.every((s) => s.includes("条款")));
  assert.equal(pages.join("").match(/甲/g).length, 5000);
  assert.ok(pages.at(-1).includes("最终条款"));
});
test("Wide columns keep identifiers, Markdown fences disappear", async () => {
  const pages = await read(
    "| 物料 | 一 | 二 | 三 | 四 | 五 | 六 | 七 | 八 | 九 |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |\n| 中号 | 壹 | 贰 | 叁 | 肆 | 伍 | 陆 | 柒 | 捌 | 玖 |",
  );
  assert.equal(pages.join("").split("中号").length, 3);
  assert.ok(pages.join("").includes("玖"));
  const fenced = (
    await read("~~~markdown\n# 中文标题\n- **列表内容**\n~~~")
  ).join("");
  assert.ok(fenced.includes("中文标题") && fenced.includes("列表内容"));
  assert.doesNotMatch(fenced, /[#*~]/);
});
