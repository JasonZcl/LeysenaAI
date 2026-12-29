import { uiText } from "./language.ts";
import { PDFDocument, PageSizes, rgb, type PDFPage } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import { unwrap, divider, markdownTable, inline } from "./sheets.ts";

const [width, height] = PageSizes.A4;
const left = 46,
  right = width - left,
  top = height - 48,
  bottom = 48,
  available = right - left;
const ink = rgb(0.13, 0.13, 0.21),
  accent = rgb(0.27, 0.2, 0.59),
  grid = rgb(0.82, 0.82, 0.9),
  shade = rgb(0.94, 0.93, 0.99);
// Expand the bundled WOFF once per export. Random glyph lookups in a
// compressed glyf table otherwise inflate the entire table for each character.
async function unpackFont(data: Uint8Array) {
  const source = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (source.getUint32(0) !== 0x774f4646) return data;
  const n = source.getUint16(12),
    size = source.getUint32(16);
  if (n > 256 || size > 16000000) throw Error(uiText("内置字体无效"));
  const bytes = new Uint8Array(size);
  const output = new DataView(bytes.buffer);
  const log = Math.floor(Math.log2(n));
  output.setUint32(0, source.getUint32(4));
  output.setUint16(4, n);
  output.setUint16(6, 16 * 2 ** log);
  output.setUint16(8, log);
  output.setUint16(10, 16 * (n - 2 ** log));
  let offset = 12 + 16 * n;
  for (let i = 0; i < n; i++) {
    const p = 44 + 20 * i,
      q = 12 + 16 * i;
    const start = source.getUint32(p + 4),
      compressed = source.getUint32(p + 8),
      len = source.getUint32(p + 12);
    const raw = data.slice(start, start + compressed);
    const table =
      compressed === len
        ? raw
        : new Uint8Array(
            await new Response(
              new Blob([raw])
                .stream()
                .pipeThrough(new DecompressionStream("deflate")),
            ).arrayBuffer(),
          );
    if (table.byteLength !== len) throw Error(uiText("内置字体数据不完整"));
    output.setUint32(q, source.getUint32(p));
    output.setUint32(q + 4, source.getUint32(p + 16));
    output.setUint32(q + 8, offset);
    output.setUint32(q + 12, len);
    bytes.set(table, offset);
    offset += (len + 3) & ~3;
  }
  return bytes;
}
export async function makePdf(body: string, fontData: Uint8Array) {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  doc.setCreator("LeysenaAI");
  const font = await doc.embedFont(await unpackFont(fontData), {
    subset: true,
  });
  const supported = new Set(font.getCharacterSet());
  const widths = new Map<string, number>();
  let page: PDFPage = doc.addPage(PageSizes.A4),
    y = top;
  function next() {
    if (doc.getPageCount() >= 600)
      throw Error(uiText("PDF 超过 600 页，请拆分后导出"));
    page = doc.addPage(PageSizes.A4);
    y = top;
  }
  function wrap(raw: string, room: number, size: number) {
    const lines: string[] = [];
    let line = "",
      used = 0;
    for (const ch of raw
      .replaceAll("\t", "    ")
      .replace(/[\u0000-\u0009\u000b-\u001f\u200b\ufeff]/g, "")) {
      if (ch === "\n") {
        lines.push(line);
        line = "";
        used = 0;
        continue;
      }
      if (!supported.has(ch.codePointAt(0)!))
        throw Error(
          uiText("内置字体缺少字符「") +
            ch +
            uiText("」，请使用系统打印保存 PDF"),
        );
      if (!widths.has(ch)) widths.set(ch, font.widthOfTextAtSize(ch, 1));
      const w = widths.get(ch)! * size;
      if (line && used + w > room - 0.6) {
        lines.push(line);
        line = "";
        used = 0;
      }
      line += ch;
      used += w;
    }
    lines.push(line);
    return lines;
  }
  function paragraph(raw: string) {
    if (!raw.trim()) {
      y -= 6;
      return;
    }
    const level = raw.match(/^ *(#{1,6})\s+/)?.[1].length || 0;
    const bullet = /^\s*[-*+]\s+/.test(raw);
    const s = inline(raw.replace(/^ *(?:#{1,6}|[-*+])\s+/, ""));
    const size = level === 1 ? 21 : level === 2 ? 15 : level ? 13 : 11;
    const leading = size * 1.57,
      indent = bullet ? 16 : 0;
    if (level && y < top) y -= 7;
    if (level && y - leading - 24 < bottom) next();
    for (const [i, text] of wrap(s, available - indent, size).entries()) {
      if (y - leading < bottom) next();
      if (!i && bullet)
        page.drawCircle({
          x: left + 5,
          y: y - size * 0.81,
          size: 2,
          color: accent,
        });
      if (text)
        page.drawText(text, {
          x: left + indent,
          y: y - size * 1.12,
          size,
          font,
          color: level === 2 ? accent : ink,
        });
      y -= leading;
    }
    y += level ? -6 : -3;
  }
  function table(rows: string[][]) {
    const n = rows.reduce((len, r) => Math.max(len, r.length), 0);
    if (n > 256)
      throw Error(uiText("PDF 表格最多支持 256 列，请拆分或导出为 Excel"));
    // Repeat the first column when wide tables span more than one group.
    for (let offset = 1; offset < Math.max(n, 2); offset += 6) {
      const columns = [
        0,
        ...Array.from(
          { length: Math.min(6, n - offset) },
          (_, i) => i + offset,
        ),
      ];
      const weights = columns.map((j) =>
        Math.min(
          24,
          Math.max(
            7,
            ...rows.slice(0, 80).map((r) => Array.from(r[j] || "").length),
          ),
        ),
      );
      const total = weights.reduce((a, b) => a + b, 0);
      const widths = weights.map(
        (w) => available * (0.52 / columns.length + (0.48 * w) / total),
      );
      const step = 15,
        pad = 5,
        size = 10;
      const lines = (row: string[]) =>
        columns.map((j, k) =>
          wrap(
            inline(row[j] || "").replace(/<br\s*\/?>/gi, "\n"),
            widths[k] - pad * 2,
            size,
          ),
        );
      const count = (cells: string[][]) =>
        Math.max(...cells.map((c) => c.length));
      const head = lines(rows[0]);
      const headHeight = count(head) * step + 2 * pad;
      if (headHeight > top - bottom - step - 2 * pad)
        throw Error(uiText("PDF 表头过长，请缩短表头或使用系统打印"));
      function paint(
        cells: string[][],
        start: number,
        len: number,
        title = false,
      ) {
        const h = len * step + 2 * pad;
        let x = left;
        cells.forEach((cell, i) => {
          page.drawRectangle({
            x,
            y: y - h,
            width: widths[i],
            height: h,
            borderColor: grid,
            borderWidth: 0.55,
            color: title ? shade : rgb(1, 1, 1),
          });
          for (let j = 0; j < len; j++) {
            const s = cell[start + j];
            if (s)
              page.drawText(s, {
                x: x + pad,
                y: y - pad - size - j * step,
                font,
                size,
                color: title ? accent : ink,
              });
          }
          x += widths[i];
        });
        y -= h;
      }
      const heading = () => paint(head, 0, count(head), true);
      if (y - headHeight - step - 2 * pad < bottom) next();
      heading();
      for (let row = 1; row < rows.length; row++) {
        const cells = lines(rows[row]),
          len = count(cells);
        let start = 0;
        while (start < len) {
          let fits = Math.floor((y - bottom - 2 * pad) / step);
          if (
            fits <= 0 ||
            (!start &&
              len > fits &&
              len * step + 2 * pad + headHeight <= top - bottom)
          ) {
            next();
            heading();
            fits = Math.floor((y - bottom - 2 * pad) / step);
          }
          if (fits <= 0) throw Error(uiText("表头过长，请缩短后重试"));
          const amount = Math.min(len - start, fits);
          paint(cells, start, amount);
          start += amount;
        }
      }
      y -= 12;
    }
  }
  const lines = unwrap(body).split("\n");
  for (let i = 0; i < lines.length;) {
    if (lines[i].includes("|") && divider(lines[i + 1])) {
      const block = markdownTable(lines, i);
      table(block.rows);
      i = block.end;
    } else paragraph(lines[i++]);
  }
  return doc.save();
}
