import { uiText } from "./language.ts";
import Papa from "papaparse";
export type Sheet = { name: string; cells: string[][] };
export function unwrap(text: string) {
  const raw = text.replace(/\r\n?/g, "\n").trim();
  const fence =
    /^(\x60{3}|~~~)(?:md|markdown|text|csv|tsv)?[ \t]*\n([\s\S]*?)\n\1$/i.exec(
      raw,
    );
  return fence ? fence[2] : text.replace(/\r\n?/g, "\n");
}
export function inline(s: string) {
  return s
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/\x60([^\x60]+)\x60/g, "$1")
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1 ($2)");
}
export function pipeRow(s: string) {
  return s
    .trim()
    .replace(/^\||(?<!\\)\|$/g, "")
    .split(/(?<!\\)\|/)
    .map((v) => v.trim().replace(/\\\|/g, "|"));
}
export function divider(s: string) {
  return (
    !!s && s.includes("|") && pipeRow(s).every((x) => /^:?-{2,}:?$/.test(x))
  );
}
export function markdownTable(lines: string[], start: number) {
  let end = start + 2;
  const rows = [pipeRow(lines[start])];
  while (
    end < lines.length &&
    lines[end].includes("|") &&
    !divider(lines[end + 1])
  ) {
    rows.push(pipeRow(lines[end++]));
  }
  return { rows, end };
}
function parseCells(raw: string) {
  const lines = unwrap(raw).split("\n");
  const mark = lines.findIndex(
    (s, i) => i > 0 && divider(s) && lines[i - 1].includes("|"),
  );
  const notes = (src: string[]) =>
    src
      .filter((l) => l.trim() && !/^\s*(?:#|~~~|\x60{3})/.test(l))
      .map((s) => [inline(s)]);
  if (mark > 0) {
    const { rows, end } = markdownTable(lines, mark - 1);
    return [
      ...rows.map((r) => r.map(inline)),
      ...notes(lines.slice(0, mark - 1)),
      ...notes(lines.slice(end)),
    ];
  }
  const filtered = lines.filter(
    (l) => !/^\s*(?:\x60{3}|~~~)(?:md|markdown|csv|text|tsv)?\s*$/i.test(l),
  );
  const first = filtered.find(
    (s) => s.includes("\t") || s.includes(",") || s.includes("|"),
  );
  if (!first) return filtered.map((s) => [s]);
  if (
    first.includes("|") &&
    !first.includes("\t") &&
    (/^\s*\|/.test(first) || !first.includes(","))
  )
    return filtered.map((s) => pipeRow(s).map(inline));
  const data = Papa.parse<string[]>(filtered.join("\n"), {
    delimiter: first.includes("\t") ? "\t" : ",",
    skipEmptyLines: true,
  }).data;
  const start = data.findIndex((row) => row.length > 1);
  if (start < 0) return data;
  return [
    ...data.slice(start),
    ...notes(data.slice(0, start).map((r) => r[0])),
  ];
}
export function sheets(raw: string): Sheet[] {
  const text = unwrap(raw);
  const marks = Array.from(
    text.matchAll(/^【工作表\s*·\s*([^】\n]+)】[ \t]*$/gm),
  );
  if (!marks.length) return [{ name: "工作表", cells: parseCells(text) }];
  return marks.map((m, i) => {
    const start = m.index! + m[0].length;
    const body = text
      .slice(start, marks[i + 1]?.index ?? text.length)
      .replace(/^\n|\n+$/g, "");
    const cells = parseCells(body);
    if (!i && text.slice(0, m.index).trim())
      cells.push([text.slice(0, m.index).trim()]);
    return { name: m[1].trim(), cells };
  });
}
export function numberCell(value: string) {
  const raw = value.replace(/%$/, "");
  if (
    !/^-?(?:0|[1-9]\d*|[1-9]\d{0,2}(?:,\d{3})+)(?:\.\d+)?$/.test(raw) ||
    raw.replace(/\D/g, "").length > 15
  )
    return value;
  return Number(raw.replaceAll(",", "")) / (value.endsWith("%") ? 100 : 1);
}
function validate(book: Sheet[]) {
  const seen = new Set<string>();
  for (const { name, cells } of book) {
    const key = name.toLowerCase();
    if (
      seen.has(key) ||
      !name ||
      name.length > 31 ||
      /[:\\/?*\[\]]|^'|'$/.test(name)
    )
      throw Error(uiText("工作表名称重复或无效，请修改后再导出"));
    if (
      cells.length > 1048576 ||
      cells.some((r) => r.length > 256 || r.some((c) => c.length > 32767))
    )
      throw Error(
        uiText("工作表超限，最多 256 列，每个单元格最多 32767 个字符"),
      );
    seen.add(key);
  }
}
export function csvBytes(raw: string) {
  const all = sheets(raw);
  validate(all);
  if (all.length !== 1)
    throw Error(uiText("CSV 仅支持一个工作表，多表内容请选择 XLSX"));
  const safe = all[0].cells.map((row) =>
    row.map((v) =>
      /^[\s\u0000-\u001F]*[=+@-]/.test(v) && typeof numberCell(v) !== "number"
        ? "'" + v
        : v,
    ),
  );
  return new TextEncoder().encode(
    "\uFEFF" + Papa.unparse(safe, { quotes: true, newline: "\r\n" }),
  );
}
export async function excelBytes(raw: string) {
  const all = sheets(raw);
  validate(all);
  const { default: Excel } = await import("exceljs");
  const book = new Excel.Workbook();
  for (const { name, cells } of all) {
    const sheet = book.addWorksheet(name, {
      views: [{ state: "frozen", ySplit: 1, topLeftCell: "A2" }],
    });
    cells.forEach((row, i) => {
      const r = sheet.addRow(i ? row.map(numberCell) : row);
      let height = 23;
      r.eachCell((cell, j) => {
        const value = row[j - 1];
        cell.alignment = { vertical: "middle", wrapText: true };
        if (!i) {
          cell.font = { bold: true, color: { argb: "FFFFFFFF" } };
          cell.fill = {
            type: "pattern",
            pattern: "solid",
            fgColor: { argb: "FF5940B8" },
          };
        } else if (typeof cell.value === "number") {
          const decimals = value.match(/\.(\d+)/)?.[1].length || 0;
          cell.numFmt =
            (value.includes(",") ? "#,##0" : "0") +
            (decimals ? "." + "0".repeat(decimals) : "") +
            (value.endsWith("%") ? "%" : "");
        }
        const col = sheet.getColumn(j),
          parts = value.split("\n");
        const len = Math.max(
          ...parts.map((s) => s.replace(/[^\x00-\xff]/g, "aa").length),
        );
        col.width = Math.min(56, Math.max(col.width || 13, len + 4));
        height = Math.max(
          height,
          17 * (parts.length + Math.floor(len / 54)) + 6,
        );
      });
      r.height = Math.min(409, height);
    });
  }
  return new Uint8Array(await book.xlsx.writeBuffer());
}
export async function readSheets(data: ArrayBuffer) {
  const { default: Excel } = await import("exceljs");
  const book = new Excel.Workbook();
  await book.xlsx.load(data);
  const list: Sheet[] = [];
  let count = 0,
    chars = 0;
  book.eachSheet((sh) => {
    const cells: string[][] = [];
    sh.eachRow((row) => {
      if (
        row.cellCount > 256 ||
        cells.length >= 20000 ||
        (count += row.cellCount) > 250000
      )
        throw Error(uiText("工作表较大，请拆分后再读取"));
      cells.push(
        Array.from({ length: row.cellCount }, (_, i) => {
          const c = row.getCell(i + 1);
          const pct = c.numFmt?.match(/0(?:\.([0#]+))?%/);
          const value =
            typeof c.value === "number" && pct
              ? (c.value * 100).toFixed(Math.min(15, pct[1]?.length || 0)) + "%"
              : c.text;
          chars += value.length;
          if (chars > 4000000)
            throw Error(uiText("工作表文字过多，请拆分后再读取"));
          return value;
        }),
      );
    });
    list.push({ name: sh.name, cells });
  });
  return list;
}
export function sheetText(book: Sheet[]) {
  return book
    .map(
      ({ name, cells }) =>
        (book.length > 1 ? "【工作表 · " + name + "】\n" : "") +
        Papa.unparse(cells, { delimiter: "\t", newline: "\n" }),
    )
    .join("\n\n");
}
