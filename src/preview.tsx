import { feedback } from "./native-feedback";
import { uiText } from "./language";
import papa from "papaparse";
import { useState, useEffect, useRef } from "react";
import { api, slideText, copy, type Task } from "./core";
import { readSheets, sheets as workbook } from "./sheets";
import { Message } from "./deferred-ui";
import { PlainLinks } from "./web-links";
import { Media } from "./tools";
type Sheet = { name: string; cells: string[][] };
function Grid({ sheets }: { sheets: Sheet[] }) {
  const [index, set] = useState(0),
    [limit, more] = useState(100);
  const sheet = sheets[index] || sheets[0];
  if (!sheet) return <p>{uiText("没有工作表")}</p>;
  return (
    <>
      <div className="bar wrap noPrint">
        {sheets.map((s, i) => (
          <button
            key={i}
            className={i === index ? "active" : ""}
            onClick={() => {
              set(i);
              more(100);
            }}
          >
            {s.name}
          </button>
        ))}
        <small>{uiText("点击单元格复制")}</small>
      </div>
      <div className="gridScroll">
        <table>
          {sheet.cells.slice(0, limit).map((r, i) => (
            <tbody key={i}>
              <tr>
                {r.map((v, k) => (
                  <td key={k} onClick={() => copy(v)}>
                    {v}
                  </td>
                ))}
              </tr>
            </tbody>
          ))}
        </table>
      </div>
      {sheet.cells.length > limit && (
        <button onClick={() => more(limit + 100)}>{uiText("更多行")}</button>
      )}
    </>
  );
}
function Pager({
  i,
  n,
  go,
}: {
  i: number;
  n: number;
  go: (v: number) => void;
}) {
  useEffect(() => {
    const listener = (e: KeyboardEvent) => {
      if ((e.target as Element).matches("input,textarea,select")) return;
      if (e.key === "ArrowRight" && i < n - 1) go(i + 1);
      if (e.key === "ArrowLeft" && i > 0) go(i - 1);
    };
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, [i, n]);
  return (
    <div className="bar noPrint">
      <button disabled={!i} onClick={() => go(i - 1)}>
        {uiText("上一页")}
      </button>
      <small>
        {i + 1} / {n}
      </small>
      <button disabled={i >= n - 1} onClick={() => go(i + 1)}>
        {uiText("下一页")}
      </button>
    </div>
  );
}
function Slides({ slides }: { slides: string[] }) {
  const [index, set] = useState(0);
  return (
    <>
      <Pager i={index} n={slides.length} go={set} />
      <section className="slide">
        <Message body={slides[index] || ""} />
      </section>
    </>
  );
}
function Pdf({ data }: { data: Uint8Array }) {
  const ref = useRef<HTMLCanvasElement>(null),
    [page, go] = useState(0),
    [n, count] = useState(0),
    [scale, zoom] = useState(1),
    [doc, set] = useState<import("pdfjs-dist").PDFDocumentProxy>();
  useEffect(() => {
    let gone = false,
      release = () => {};
    void (async () => {
      const [lib, w] = await Promise.all([
        import("pdfjs-dist"),
        import("pdfjs-dist/build/pdf.worker.min.mjs?url"),
      ]);
      if (gone) return;
      lib.GlobalWorkerOptions.workerSrc = w.default;
      const task = lib.getDocument({
        data: data.slice(),
        isEvalSupported: false,
        useSystemFonts: true,
      } as Parameters<typeof lib.getDocument>[0]);
      release = () => {
        void task.destroy();
      };
      const pdf = await task.promise;
      if (!gone) {
        set(pdf);
        count(pdf.numPages);
      }
    })();
    return () => {
      gone = true;
      release();
    };
  }, [data]);
  useEffect(() => {
    if (!doc) return;
    let gone = false,
      stop = () => {};
    void doc.getPage(page + 1).then((p) => {
      if (gone || !ref.current) return;
      const canvas = ref.current;
      const base = p.getViewport({ scale: 1 });
      const viewport = p.getViewport({
        scale: Math.min(scale * 1.4, 4096 / Math.max(base.width, base.height)),
      });
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      const task = p.render({ canvas, viewport });
      stop = () => task.cancel();
      void task.promise.catch((e) => {
        if (!gone) throw e;
      });
    });
    return () => {
      gone = true;
      stop();
    };
  }, [page, scale, doc]);
  return (
    <>
      <div className="bar">
        <Pager i={page} n={n} go={go} />
        <button onClick={() => zoom(Math.max(0.4, scale - 0.2))}>−</button>
        <small>{Math.round(scale * 100)}%</small>
        <button onClick={() => zoom(Math.min(3, scale + 0.2))}>＋</button>
      </div>
      <div
        className="gridScroll"
        onWheel={(e) => {
          if (e.ctrlKey)
            zoom(Math.min(3, Math.max(0.4, scale - Math.sign(e.deltaY) * 0.1)));
        }}
      >
        <canvas ref={ref} />
      </div>
    </>
  );
}
function Original({ task }: { task: Task }) {
  const [pdf, setPdf] = useState<Uint8Array>(),
    [sheets, grid] = useState<Sheet[]>(),
    [pages, slides] = useState<string[]>(),
    [image, picture] = useState(""),
    [plain, text] = useState(""),
    [error, fail] = useState("");
  const word = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let gone = false;
    void (async () => {
      const data = await api<string>("original", { mid: task.id });
      if (gone) return;
      const bytes = Uint8Array.from(atob(data), (s) => s.charCodeAt(0)),
        ext = task.original!.split(".").pop()!.toLowerCase();
      if (["png", "jpg", "webp"].includes(ext))
        return picture(
          "data:image/" + (ext === "jpg" ? "jpeg" : ext) + ";base64," + data,
        );
      if (ext === "zip") return text(uiText("压缩文件请导出后查看"));
      if (ext === "pdf") return setPdf(bytes);
      if (ext === "xlsx") return grid(await readSheets(bytes.buffer));
      if (ext === "docx") {
        const mammoth = await import("mammoth");
        const result = await mammoth.convertToHtml({
          arrayBuffer: bytes.buffer,
        });
        const safe = document.createElement("template");
        safe.innerHTML = result.value;
        for (const node of Array.from(safe.content.querySelectorAll("*"))) {
          if (
            !/^(H[1-6]|P|B|STRONG|I|EM|U|BR|UL|LI|OL|TABLE|THEAD|TBODY|TR|TH|TD|SPAN|IMG)$/.test(
              node.tagName,
            )
          ) {
            node.replaceWith(document.createTextNode(node.textContent || ""));
            continue;
          }
          const src = node.getAttribute("src") || "";
          for (const a of Array.from(node.attributes))
            node.removeAttribute(a.name);
          if (
            node.tagName === "IMG" &&
            /^data:image\/(png|gif|jpeg|webp);base64,/i.test(src)
          )
            node.setAttribute("src", src);
        }
        if (!gone) word.current?.replaceChildren(safe.content);
        return;
      }
      if (ext === "pptx") return slides(await slideText(bytes.buffer));
      const raw = new TextDecoder().decode(bytes);
      if (["csv", "tsv"].includes(ext)) {
        return grid([
          {
            name: task.original!,
            cells: papa.parse<string[]>(raw, {
              delimiter: ext === "tsv" ? "\t" : ",",
              preview: 3000,
            }).data,
          },
        ]);
      }
      text(raw);
    })().catch((e) => fail(feedback(String(e))));
    return () => {
      gone = true;
    };
  }, [task.id]);
  return (
    <>
      {error && (
        <small className="danger">
          {error} {uiText("· 可导出原件")}
        </small>
      )}
      <div className="md imported" ref={word} />
      {image && (
        <img style={{ maxWidth: "100%" }} src={image} alt={task.original} />
      )}
      {pdf ? (
        <Pdf data={pdf} />
      ) : sheets ? (
        <Grid sheets={sheets} />
      ) : pages ? (
        <Slides slides={pages} />
      ) : (
        <Message body={plain} />
      )}
    </>
  );
}
export function ResultPreview({
  msg,
  body,
  ext,
}: {
  msg: Task;
  body: string;
  ext: string;
}) {
  return (
    <>
      {msg.tool && ["image", "compute", "auto"].includes(msg.tool) && (
        <Media mid={msg.id} />
      )}
      {ext === "original" ? (
        <Original task={msg} />
      ) : ext === "pptx" ? (
        <Slides key={body.slice(-40)} slides={body.split(/\n(?=##\s)/)} />
      ) : ext === "xlsx" || ext === "csv" ? (
        <Grid sheets={workbook(body)} />
      ) : ext === "txt" ? (
        <pre>
          <PlainLinks body={body} />
        </pre>
      ) : (
        <div className={ext === "pdf" || ext === "docx" ? "paper" : ""}>
          <Message body={body} />
        </div>
      )}
    </>
  );
}
