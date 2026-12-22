import { test } from "node:test";
import assert from "node:assert/strict";
import {
  excelBytes,
  readSheets,
  sheetText,
  csvBytes,
  sheets,
} from "../src/sheets.ts";
import Excel from "exceljs";
const roundtrip = async (input) => readSheets((await excelBytes(input)).buffer);
test("Excel numbers, escaped pipes and literal formulas", async () => {
  const raw =
    "# 采购计划\n\n~~~markdown\n编码 | **名称** | 金额 | 变动 | 备注\n:--- | --- | ---: | ---: | ---\n0007 | 纸张\\|A4 | 1,250.50 | -3.25% | =SUM(1,2)\n12345678901234567 | 电脑 | -31.75 | 12% | 例子\n~~~";
  const bytes = await excelBytes(raw);
  const book = new Excel.Workbook();
  await book.xlsx.load(bytes.buffer);
  const s = book.worksheets[0];
  assert.equal(s.views[0].topLeftCell, "A2");
  assert.equal(s.rowCount, 3);
  assert.equal(s.getCell("B1").value, "名称");
  assert.equal(s.getCell("A2").value, "0007");
  assert.equal(s.getCell("A3").value, "12345678901234567");
  assert.equal(s.getCell("B2").value, "纸张|A4");
  assert.equal(s.getCell("C2").value, 1250.5);
  assert.equal(s.getCell("D2").value, -0.0325);
  assert.equal(s.getCell("E2").value, "=SUM(1,2)");
  const text = sheetText(await readSheets(bytes.buffer));
  assert.ok(text.includes("-3.25%") && text.includes("12%"));
  assert.equal(sheetText(await roundtrip(text)), text);
});
test("Quoted CSV and embedded newlines preserve rows", async () => {
  const src =
    '~~~csv\n名称,数量,备注\n纸张,2,"含逗号,包含""双引号""\n第二行"\n~~~';
  const [{ cells }] = await roundtrip(src);
  assert.equal(cells[1][2], '含逗号,包含"双引号"\n第二行');
  assert.equal(cells.length, 2);
  const cap = sheets("报价如下\n商品,含税价\n剪刀,16\n说明文字")[0];
  assert.deepEqual(cap.cells, [
    ["商品", "含税价"],
    ["剪刀", "16"],
    ["说明文字"],
    ["报价如下"],
  ]);
  assert.equal(
    sheets("表前说明\n~~~tsv\n项目\t价格\n钢材\t80\n~~~\n表后说明")[0]
      .cells[0][0],
    "项目",
  );
});
test("CSV text formulas are escaped, signed numbers are kept", () => {
  const safe = new TextDecoder().decode(
    csvBytes("内容\t数值\n\uFEFF=1+1\t-3.25%\n@例子\t-1\n +SUM(2)\t10"),
  );
  for (const v of ["'\uFEFF=1+1", "'@例子", "' +SUM(2)", '"-3.25%"', '"-1"'])
    assert.ok(safe.includes(v), safe);
});
test("Multiple worksheets, duplicate names and size limits", async () => {
  const multi =
    "【工作表 · 明细】\n地区\t数量\n武汉\t8\n\n【工作表 · 汇总】\n合计\t数量\n全部\t8";
  assert.equal(sheetText(await roundtrip(multi)), multi);
  assert.throws(() => csvBytes(multi));
  for (const invalid of [
    "字".repeat(32768),
    Array(257).fill("一").join("\t"),
    "【工作表 · 重名】\nA\n【工作表 · 重名】\nB",
  ])
    await assert.rejects(() => excelBytes(invalid));
});
