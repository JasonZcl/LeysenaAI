import test from "node:test";
import assert from "node:assert/strict";
import Zip from "jszip";
import { wordBytes } from "../src/word.ts";
test("Word outline, safe links, native lists and table alignment", async () => {
  const body =
    "~~~markdown\n# 采购报价评审\n## 可核验的输入\n- 价格包含**运费和税费**。\n- 详见[供应商报价](https://example.org/quote)。\n1. 核对需求\n2. 检查货期\n## 报价明细\n| 物料 | 规格和验收条件 | 金额 |\n| --- | --- | ---: |\n| 打印纸 | A4，80 克，验收时抽查克重 | 1290.50 |\n| 工具箱 | 防水 | 360 |\n## 后续安排\n1. 跟进交付\n[保留文本](file:///C:/test.txt) [不生成链接](https://user@example.org/)\n~~~";
  const z = await Zip.loadAsync(await wordBytes(body));
  const xml = await z.file("word/document.xml").async("string");
  const links = await z.file("word/_rels/document.xml.rels").async("string");
  assert.equal(xml.match(/w:pStyle w:val="Heading[12]"/g).length, 4);
  assert.doesNotMatch(xml, /\*\*|~~~/);
  assert.match(xml, /file:\/\/\/C:\/test.txt/);
  assert.match(xml, /user@example.org/);
  assert.match(links, /https:\/\/example.org\/quote/);
  assert.doesNotMatch(links, /file:\/\/|user@/);
  const ids = Array.from(xml.matchAll(/w:numId w:val="(\d+)"/g), (m) => m[1]);
  assert.equal(ids.length, 5);
  assert.equal(ids[0], ids[1]);
  assert.equal(ids[2], ids[3]);
  assert.notEqual(ids[3], ids[4]);
  const grid = Array.from(xml.matchAll(/w:gridCol w:w="(\d+)"/g), (m) => +m[1]);
  assert.equal(grid.length, 3);
  assert.ok(grid[1] > grid[0]);
  assert.equal(
    grid.reduce((a, b) => a + b),
    11906 - 2 * 1134,
  );
  assert.equal(xml.match(/<w:tblHeader/g).length, 1);
  assert.match(xml, /<w:jc w:val="right"/);
});
test("Word preserves tabs, literal code and long prose, caps table cells", async () => {
  const text = "测".repeat(2700);
  const zip = await Zip.loadAsync(
    await wordBytes(
      "项目 | 说明\n--- | ---\n货期 | " +
        text +
        "\n\n~~~cs\n\t# 保留代码\n\n- 保留代码\n~~~",
    ),
  );
  const xml = await zip.file("word/document.xml").async("string");
  assert.ok(
    xml.includes(text) &&
      xml.includes("# 保留代码") &&
      xml.includes("- 保留代码") &&
      xml.includes("<w:tab/>"),
  );
  assert.doesNotMatch(xml, /cantSplit/);
  const rows = Array(60).fill("说明").join("|"),
    separator = Array(60).fill("---").join("|");
  await assert.rejects(
    () => wordBytes([rows, separator, ...Array(850).fill(rows)].join("\n")),
    /单元格/,
  );
});
