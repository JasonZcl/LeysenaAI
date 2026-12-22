import { api } from "./core";
import { excelBytes, csvBytes, unwrap } from "./sheets";
async function pdfBytes(body: string): Promise<Uint8Array> {
  const worker = new Worker(new URL("./pdf.worker.ts", import.meta.url), {
    type: "module",
  });
  try {
    return await new Promise<Uint8Array>((ok, fail) => {
      worker.onmessage = (e) =>
        e.data.error ? fail(Error(e.data.error)) : ok(e.data.bytes);
      worker.onerror = (e) =>
        fail(Error(e.message || "PDF 导出失败，请使用系统打印"));
      worker.postMessage(body);
    });
  } finally {
    worker.terminate();
  }
}
const clean = (s: string) => s.replace(/\*\*|`/g, "").replace(/^#{1,6}\s+/, "");
export async function encode(body: string, ext: string) {
  let bytes: Uint8Array;
  if (ext === "docx") return (await import("./word")).wordBytes(body);
  if (ext === "xlsx") return excelBytes(body);
  else if (ext === "csv") return csvBytes(body);
  else if (ext === "pdf") return pdfBytes(body);
  else if (ext === "pptx") {
    const { default: Pptx } = await import("pptxgenjs");
    const ppt = new Pptx();
    ppt.layout = "LAYOUT_WIDE";
    const pages = unwrap(body)
      .trim()
      .split(/^##\s+/m)
      .filter((s) => s.trim());
    for (const [index, page] of pages.entries()) {
      const [title, ...rest] = page
        .trim()
        .split(/\r?\n/)
        .filter((l) => l.trim())
        .map(clean);
      const parts = rest.flatMap((line) => line.match(/.{1,64}/gu) || []);
      for (let i = 0; i < Math.max(1, parts.length); i += 6) {
        const s = ppt.addSlide();
        const first = index === 0 && i === 0;
        s.background = { color: first ? "332265" : "F9F8FF" };
        s.addText("LeysenaAI     /     " + String(index + 1).padStart(2, "0"), {
          x: 0.8,
          y: 0.55,
          w: 11,
          h: 0.4,
          fontSize: 15,
          color: first ? "D5C6FF" : "6452C1",
          bold: true,
        });
        s.addText(title, {
          x: 0.8,
          y: 1.2,
          w: 11.7,
          h: 1,
          fontSize: first ? 38 : 30,
          bold: true,
          color: first ? "FFFFFF" : "29213D",
          fit: "shrink",
        });
        s.addText(parts.slice(i, i + 6).join("\n"), {
          x: 0.8,
          y: 2.5,
          w: 11.65,
          h: 4.25,
          paraSpaceAfter: 13,
          fontSize: 21,
          fit: "shrink",
          valign: "top",
          color: first ? "ECE6FF" : "49405E",
        });
      }
    }
    bytes = new Uint8Array(
      (await ppt.write({ outputType: "arraybuffer" })) as ArrayBuffer,
    );
  } else bytes = new TextEncoder().encode(body);
  return bytes;
}
export async function save(
  body: string,
  ext: string,
  name: string,
  openFile = false,
) {
  const bytes = await encode(body, ext);
  const encoded = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.onerror = () => reject(Error("文件编码失败"));
    reader.readAsDataURL(new Blob([Uint8Array.from(bytes)]));
  });
  if (openFile) {
    await api("openDocument", { ext, encoded });
    return false;
  }
  return api<boolean>("export", { name, ext, encoded });
}
