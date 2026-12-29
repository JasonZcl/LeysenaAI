import { uiText } from "./language.ts";
import * as d from "docx";
import { unwrap, divider, markdownTable, pipeRow } from "./sheets.ts";
const pageWidth = 11906,
  margin = 1134,
  usable = pageWidth - margin * 2;
const headings = [
  d.HeadingLevel.HEADING_1,
  d.HeadingLevel.HEADING_2,
  d.HeadingLevel.HEADING_3,
  d.HeadingLevel.HEADING_4,
  d.HeadingLevel.HEADING_5,
  d.HeadingLevel.HEADING_6,
];
function rich(s: string, bold = false) {
  const children: (d.TextRun | d.ExternalHyperlink)[] = [];
  const text = (v: string) => {
    if (v) children.push(new d.TextRun({ text: v, bold: bold || undefined }));
  };
  let last = 0;
  for (const part of s.matchAll(
    /\*\*(.+?)\*\*|\x60([^\x60]+)\x60|\[([^\]]+)\]\(([^)]+)\)/g,
  )) {
    text(s.slice(last, part.index));
    last = part.index! + part[0].length;
    if (part[1]) children.push(new d.TextRun({ text: part[1], bold: true }));
    else if (part[2])
      children.push(new d.TextRun({ text: part[2], font: "Consolas" }));
    else {
      let target: URL | undefined;
      try {
        target = new URL(part[4]);
      } catch {}
      if (target?.protocol === "https:" && !target.username && !target.password)
        children.push(
          new d.ExternalHyperlink({
            link: target.href,
            children: [new d.TextRun({ text: part[3], style: "Hyperlink" })],
          }),
        );
      else text(part[3] + " (" + part[4] + ")");
    }
  }
  text(s.slice(last));
  return children;
}
function wordTable(rows: string[][], align: string[]) {
  const n = rows.reduce((max, r) => Math.max(max, r.length), 0);
  if (n > 63 || n * rows.length > 50000)
    throw Error(uiText("Word 表格过大，请减少列数或单元格数量"));
  const weights = Array.from({ length: n }, (_, i) =>
    Math.max(
      4,
      ...rows
        .slice(0, 120)
        .map((r) =>
          Math.min(38, (r[i] || "").replace(/[^\x00-\xff]/g, "aa").length),
        ),
    ),
  );
  const sum = weights.reduce((a, b) => a + b, 0);
  const widths = weights.map((w) =>
    Math.floor(usable * (0.5 / n + (0.5 * w) / sum)),
  );
  widths[n - 1] += usable - widths.reduce((a, b) => a + b, 0);
  return new d.Table({
    width: { type: d.WidthType.DXA, size: usable },
    columnWidths: widths,
    layout: d.TableLayoutType.FIXED,
    margins: { top: 75, bottom: 75, left: 90, right: 90 },
    rows: rows.map(
      (r, i) =>
        new d.TableRow({
          tableHeader: i === 0 ? true : undefined,
          children: widths.map(
            (size, j) =>
              new d.TableCell({
                width: { size, type: d.WidthType.DXA },
                shading: i ? undefined : { fill: "EDEAFB" },
                children: [
                  new d.Paragraph({
                    alignment: align[j]?.endsWith(":")
                      ? align[j].startsWith(":")
                        ? d.AlignmentType.CENTER
                        : d.AlignmentType.RIGHT
                      : d.AlignmentType.LEFT,
                    children: rich(r[j] || "", i === 0),
                    spacing: { after: 40 },
                  }),
                ],
              }),
          ),
        }),
    ),
  });
}
export async function wordBytes(body: string) {
  const lines = unwrap(body).split("\n");
  const children: (d.Paragraph | d.Table)[] = [];
  let fence = "",
    ordered = false,
    list = 0;
  for (let i = 0; i < lines.length; i++) {
    const s = lines[i];
    const marker = /^\s*(\x60{3}|~~~)/.exec(s);
    if (marker && (!fence || marker[1] === fence)) {
      fence = fence ? "" : marker[1];
      ordered = false;
      continue;
    }
    if (fence) {
      children.push(
        new d.Paragraph({
          children: [
            new d.TextRun({
              font: "Consolas",
              children: s
                .split("\t")
                .flatMap((p, i) => (i ? [new d.Tab(), p] : [p])),
            }),
          ],
          spacing: { after: 0 },
          shading: { fill: "F4F5F8" },
        }),
      );
      continue;
    }
    if (s.includes("|") && divider(lines[i + 1])) {
      const { rows, end } = markdownTable(lines, i);
      children.push(wordTable(rows, pipeRow(lines[i + 1])));
      i = end - 1;
      ordered = false;
      continue;
    }
    const level = /^(#{1,6})\s+/.exec(s)?.[1].length || 0;
    const bullet = /^\s*[-+*]\s+/.test(s);
    const numbered = /^\s*\d+[.)、]\s+/.test(s);
    if (numbered && !ordered) list++;
    ordered = numbered;
    children.push(
      new d.Paragraph({
        heading: level ? headings[level - 1] : undefined,
        keepNext: level ? true : undefined,
        children: rich(s.replace(/^(?:#{1,6}|\s*[-+*]|\s*\d+[.)、])\s+/, "")),
        bullet: bullet ? { level: 0 } : undefined,
        numbering: numbered
          ? { reference: "steps", level: 0, instance: list }
          : undefined,
        spacing: { after: level ? 180 : 110 },
      }),
    );
  }
  const blob = await d.Packer.toBlob(
    new d.Document({
      styles: {
        default: {
          document: {
            run: {
              font: {
                ascii: "Calibri",
                eastAsia: "Microsoft YaHei",
                hAnsi: "Calibri",
              },
              size: 22,
              color: "28243A",
            },
          },
          heading1: {
            run: { size: 38, bold: true, color: "241B46" },
            paragraph: { outlineLevel: 0 },
          },
          heading2: {
            run: { size: 30, bold: true, color: "5039A5" },
            paragraph: { outlineLevel: 1 },
          },
        },
      },
      numbering: {
        config: [
          {
            reference: "steps",
            levels: [
              {
                level: 0,
                format: d.LevelFormat.DECIMAL,
                text: "%1.",
                alignment: d.AlignmentType.START,
                style: { paragraph: { indent: { left: 500, hanging: 340 } } },
              },
            ],
          },
        ],
      },
      sections: [
        {
          properties: {
            page: {
              size: { width: pageWidth, height: 16838 },
              margin: {
                left: margin,
                right: margin,
                top: margin,
                bottom: margin,
              },
            },
          },
          children,
        },
      ],
    }),
  );
  return new Uint8Array(await blob.arrayBuffer());
}
