import { feedback } from "./native-feedback";
import { uiText } from "./language";
import {
  automaticCandidate,
  projectConversationPayload,
  manualScope,
  fileReviewMode,
  type FileMode,
} from "./actions";
import { webInstruction } from "./web-url";
import { track } from "./activity";
import {
  analysisExport,
  analysisFileInfo,
  readAnalysisFile,
  storedDownloads,
  storedGeneratedPictures,
  type AnalysisDownload,
  type GeneratedPicture,
} from "./stored-attachments";
import { slashQuery } from "./composer-input";
import { approvalMode, automaticWrite, type ApprovalMode } from "./approval";
import { useEffect, useLayoutEffect, useState } from "react";
import { VoiceSession } from "./voice-session";
import { confirm, confirmText, Modal } from "./dialogs";
import {
  initialImage,
  referenceRestriction,
  splitAuto,
  toolRestriction,
  usesRetrieval,
} from "./tool-services";
import { displayProjectPath } from "./project-progress";
import { diffLines } from "diff";
import {
  api,
  type Profile,
  type Folder,
  type Draft,
  type Attachment,
  type Picture,
  type Msg,
  workflows,
} from "./core";
import { Mic, FileCode2 } from "lucide-react";
import "./project-run.css";
export const toolLabels: Record<string, string> = {
  get quotes() {
    return uiText("行情播报");
  },
  get search() {
    return uiText("联网搜索");
  },
  get compute() {
    return uiText("数据分析");
  },
  get auto() {
    return uiText("智能工具");
  },
  get web() {
    return uiText("读取网页");
  },
  get browser() {
    return uiText("内置浏览器");
  },
  get image() {
    return uiText("绘图与编辑");
  },
  get code() {
    return uiText("代码工作区");
  },
  get agent() {
    return uiText("项目编程");
  },
  get voice() {
    return uiText("实时语音");
  },
};
export type Tools = Record<string, { id: string; model: string }>;
export type Review = {
  reviewId: string;
  ticket: string;
  files: Attachment[];
  id: string;
  applied: Record<string, boolean>;
  mode: ApprovalMode;
  intent: FileMode;
  ready?: boolean;
  processing?: boolean;
};
type SelectionReceipt = { selected: string[] | null; receipt: string };
const reviews = new Map<string, Review>();
const pending = new Map<number, Review>();
const pref = <T,>(id: string) => api<T>("pref", { id });
// A local convenience for the manual picker only. Never use its results
// to select or send sources automatically.
export function matchingSources(paths: string[], body: string) {
  const input = body.toLowerCase();
  return paths
    .filter(automaticCandidate)
    .filter((path) => input.includes(path.split(/[\\/]/).pop()!.toLowerCase()))
    .slice(0, 4);
}
export async function prepare(
  d: Draft,
  p: Profile,
  profiles: Profile[],
  project?: Folder,
  _lastMode?: string,
) {
  const [configuredTools, savedMode] = await Promise.all([
    pref<Tools>("tools"),
    pref<string>("approval"),
  ]);
  const tools = configuredTools || {};
  const mode = approvalMode(savedMode);
  const conversation = projectConversationPayload(d, project, mode);
  if (conversation) return { payload: conversation, review: undefined };
  const scope = manualScope(d, project);
  let tool = scope ? "code" : d.tool || "";
  let secondary: { id: string; model: string } | undefined;
  let preparation: string | undefined;
  const resolve = (id?: string) =>
    id && id !== p.id ? profiles.find((x) => x.id === id) : p;
  if (tool === "auto" && splitAuto(p, tools)) {
    if (
      mode !== "fullAccess" &&
      !(await confirm(
        uiText("允许将本轮要求交给 ") +
          p.url +
          uiText(
            " 判断是否需要搜索、计算或两者？可能产生一次额外调用，工具执行前会列出接收方。",
          ),
      ))
    )
      return;
    const { selected, receipt } = await api<SelectionReceipt>("routeTools", {
      withReceipt: true,
      id: p.id,
      model: p.model,
      body: d.body,
    });
    preparation = receipt;
    if (!selected)
      throw Error(
        uiText("模型未返回工具选择，请重试或手动选择工具。草稿已保留。"),
      );
    const search = selected.includes("search");
    const compute = selected.includes("compute");
    tool = search ? "search" : compute ? "compute" : "";
    if (search && compute) {
      const target = resolve(tools.compute?.id);
      if (!target) throw Error(uiText("计算服务已移除，请重新绑定"));
      secondary = {
        id: target.id,
        model: tools.compute?.model || target.model,
      };
      const reason = toolRestriction(
        { ...target, model: secondary.model },
        "compute",
      );
      if (reason) throw Error(reason);
    }
  }
  const route = tools[tool];
  const service = resolve(route?.id);
  if (!service)
    throw Error(uiText("此工具绑定的连接已移除，请在工具与计价重新设置"));
  const serviceModel =
    route?.model ||
    (tool === "image"
      ? initialImage(service, !!d.images.length)
      : service.model);
  const reason = toolRestriction(
    { ...service, model: serviceModel },
    tool,
    p,
    !!secondary,
  );
  if (reason) throw Error(reason);
  if (tool === "image") {
    const invalid = referenceRestriction(
      { ...service, model: serviceModel },
      d.images.length,
    );
    if (invalid) throw Error(invalid);
  }
  if (tool === "image" && !d.body.trim() && !d.images.length)
    throw Error(
      uiText("请填写绘图提示词或添加参考图，文字附件不会发送给绘图服务。"),
    );
  const agent = scope === "browser" || scope === "web";
  const web = scope === "web";
  const payload = {
    body: web ? webInstruction(d.body).prompt : d.body,
    files: [...d.files],
    images: [...d.images],
    paths: scope === "selected" ? d.paths && [...d.paths] : undefined,
    startPaths: undefined,
    previousRequest: undefined,
    previousMode: undefined,
    transient: [] as Attachment[],
    codeMode: scope || "",
    codeAgent: scope === "selected" ? false : undefined,
    agent,
    autoProject: false,
    agentCommandTask: false,
    agentProject: scope && !web ? project?.id || "" : undefined,
    agentRoot: scope && !web ? project?.root || "" : undefined,
    agentApproval: mode,
    secondary,
    preparation,
    searchQuery: undefined as string | undefined,
    tool,
    workflow: tool === "code" || tool === "image" ? null : (d.workflow ?? null),
    service: service.id,
    serviceModel,
  };
  let review: Review | undefined;
  if (scope) {
    if (web) return { payload, review };
    if (!project?.root)
      throw Error(
        project?.kind === "project"
          ? uiText("请先为当前项目绑定本机代码目录")
          : uiText("请先进入已绑定代码目录的项目对话"),
      );
    // Explicit browser tasks keep their browser-only capability boundary.
    // Native checks each action against saved and current permissions.
    if (payload.agent) return { payload, review };
    let paths = [...new Set(d.paths || [])].slice(0, 4);
    if (!paths.length) {
      const names = (await api<string[]>("scan", { id: project.id })).filter(
        automaticCandidate,
      );
      if (names.length) {
        if (
          mode !== "fullAccess" &&
          !(await confirm(
            uiText("允许将候选文件相对路径和本轮要求发给 ") +
              p.url +
              uiText("，让模型选择相关文件？会产生一次额外调用。"),
          ))
        )
          return;
        const candidates = [...new Set(names)].slice(0, 400);
        const { selected: selection, receipt } = await api<SelectionReceipt>(
          "selectSources",
          {
            withReceipt: true,
            id: p.id,
            model: p.model,
            paths: candidates,
            body: d.body,
          },
        );
        payload.preparation = receipt;
        if (selection?.length)
          paths = [
            ...new Set(selection.filter((p) => candidates.includes(p))),
          ].slice(0, 4);
      }
    }
    if (!paths.length)
      throw Error(uiText("未找到相关文件，请点代码工作区选择要分析的文件"));
    if (
      (mode !== "fullAccess" || !paths.every(automaticCandidate)) &&
      !(await confirm(
        uiText("将以下文件作为本轮附件发送至 ") +
          p.url +
          "（" +
          p.model +
          uiText("）。请确认不含私密信息。\n\n") +
          paths.join("\n"),
      ))
    )
      return;
    const snap = await api<{
      reviewId: string;
      ticket: string;
      files: Attachment[];
    }>("source", {
      id: project.id,
      readOnly: false,
      paths,
    });
    review = {
      ...snap,
      id: project.id,
      applied: {},
      intent: "preview",
      ready: false,
      mode: paths.every(automaticCandidate) ? mode : "ask",
    };
    payload.paths = [...paths];
    payload.transient.push(...snap.files);
  } else if (tool === "web") {
    const links = [...new Set(webInstruction(d.body).urls)];
    if (links.length > 2) throw Error(uiText("每轮最多读取两个网页"));
    if (!links.length) throw Error(uiText("请在正文加入要读取的公开链接"));
    if (
      (mode === "ask" ||
        (mode === "assist" &&
          links.some((l) => l.includes("?") || l.startsWith("http:")))) &&
      !(await confirm(
        uiText("读取以下网页并把正文交给 ") +
          p.url +
          uiText(" 处理？\n") +
          links.join("\n"),
      ))
    )
      return;
    for (const url of links)
      payload.transient.push({
        name: url,
        text: await api<string>("web", { url }),
      });
  } else if (tool === "search" && usesRetrieval(service)) {
    payload.searchQuery = await confirmText(
      uiText("仅将下方检索词发送到 ") +
        service.url +
        "。\n" +
        (secondary
          ? uiText("计算服务 ") +
            resolve(secondary.id)?.url +
            "（" +
            secondary.model +
            uiText("）会收到本轮问题、附件和搜索结果。\n")
          : "") +
        uiText("主模型 ") +
        p.url +
        "（" +
        p.model +
        uiText(
          "）会结合原问题、会话上下文、附件和工具结果作答。各服务可能分别计费。",
        ),
      { label: uiText("检索词"), value: d.body, limit: 240 },
      {
        title: uiText("确认 Kimi 检索词"),
        confirmLabel: secondary ? uiText("搜索并计算") : uiText("搜索并回答"),
      },
    );
    if (!payload.searchQuery) return;
  } else if (tool) {
    if (
      mode !== "fullAccess" &&
      (secondary ||
        (d.tool === "auto" && tool !== "auto") ||
        mode === "ask" ||
        (mode === "assist" &&
          (service.id !== p.id ||
            d.images.length ||
            d.files.length ||
            project))) &&
      !(await confirm(
        uiText("允许本次") +
          (secondary ? uiText("搜索并计算") : toolLabels[tool]) +
          uiText("？\n服务地址  ") +
          service.url +
          uiText("\n模型  ") +
          serviceModel +
          (secondary
            ? uiText("\n计算服务  ") +
              profiles.find((v) => v.id === secondary.id)?.url +
              " · " +
              secondary.model +
              uiText(
                "\n计算服务会收到本轮提问、附件及搜索结果，主模型将收到两项结果。",
              )
            : "") +
          "\n" +
          (secondary
            ? ""
            : tool === "image"
              ? uiText("仅发送本轮提示词与图片，不发送文字附件或历史消息。")
              : service.id !== p.id || serviceModel !== p.model
                ? uiText("仅发送本轮提问和附件，结果交给主模型。")
                : uiText("使用当前会话上下文。")) +
          uiText("\n服务商可能收费。"),
      ))
    )
      return;
  }
  return { payload, review };
}
export function CodePicker({
  project,
  bind,
  binding,
  draft,
  done,
  close,
}: {
  project?: Folder;
  bind: (project: Folder) => Promise<void>;
  binding: boolean;
  draft: Draft;
  done: (paths: string[], agent: boolean) => void;
  close: () => void;
}) {
  const [paths, set] = useState<string[]>([]),
    [q, search] = useState(""),
    [agent, setAgent] = useState(draft.codeAgent === true),
    [scanError, setScanError] = useState(""),
    [selected, pick] = useState<string[]>(draft.paths || []);
  useEffect(() => {
    let alive = true;
    if (project?.root)
      void api<string[]>("scan", { id: project.id })
        .then((result) => {
          if (alive) set(result);
        })
        .catch((error) => {
          if (alive) setScanError(feedback(String(error)));
        });
    return () => {
      alive = false;
    };
  }, [project?.id, project?.root]);
  return (
    <Modal title={uiText("代码工作区")} close={close} wide>
      {!project?.root ? (
        project?.kind === "project" ? (
          <>
            <p>
              「{project.name}
              {uiText("」尚未绑定本机代码目录。")}
            </p>
            <button
              className="primary"
              disabled={binding}
              onClick={() => void bind(project)}
            >
              {uiText("绑定代码目录")}
            </button>
          </>
        ) : (
          <p>{uiText("请从已绑定代码目录的项目发起对话。")}</p>
        )
      ) : (
        <>
          <small className="path">{displayProjectPath(project.root)}</small>
          <div
            className="codeModeChoices"
            role="group"
            aria-label={uiText("代码工作方式")}
          >
            <button
              type="button"
              aria-pressed={agent}
              className={agent ? "active" : ""}
              onClick={() => setAgent(true)}
            >
              <b>{uiText("项目编程")}</b>
              <small>{uiText("按需查找源码、修改文件并运行项目命令")}</small>
            </button>
            <button
              type="button"
              aria-pressed={!agent}
              className={!agent ? "active" : ""}
              onClick={() => setAgent(false)}
            >
              <b>{uiText("选定文件")}</b>
              <small>{uiText("仅分析或修改本轮选择的文件")}</small>
            </button>
          </div>
          {agent && (
            <p className="codeModeHint">
              {uiText(
                "可直接描述任务，按需选择阅读起点。读取的源码和命令输出会发送给当前模型。文件改动和命令按输入框旁的权限设置执行。",
              )}
            </p>
          )}
          {scanError && (
            <small className="danger" role="alert">
              {scanError}
            </small>
          )}
          <div className="bar">
            <input
              placeholder={uiText("按文件路径筛选")}
              value={q}
              onChange={(e) => search(e.target.value)}
            />
            <button onClick={() => pick(matchingSources(paths, draft.body))}>
              {uiText("匹配提到的文件名")}
            </button>
          </div>
          <div className="filelist">
            {paths
              .filter((p) => p.toLowerCase().includes(q.toLowerCase()))
              .slice(0, 300)
              .map((path) => (
                <label key={path} className="check">
                  <input
                    type="checkbox"
                    checked={selected.includes(path)}
                    disabled={!selected.includes(path) && selected.length >= 4}
                    onChange={(e) =>
                      pick(
                        e.target.checked
                          ? [...selected, path]
                          : selected.filter((x) => x !== path),
                      )
                    }
                  />
                  {path}
                </label>
              ))}
          </div>
          <div className="bar">
            <small>
              {uiText("已选")} {selected.length} / 4 ·{" "}
              {agent
                ? uiText("作为阅读起点，不限制后续查找")
                : uiText("仅向当前模型发送所选 UTF-8 源文件")}
            </small>
            <div className="grow" />
            <button className="primary" onClick={() => done(selected, agent)}>
              {agent
                ? uiText("使用项目编程")
                : selected.length
                  ? uiText("使用所选文件")
                  : uiText("自动推荐文件")}
            </button>
          </div>
        </>
      )}
    </Modal>
  );
}
type Change = { path: string; content: string };
function changes(body: string, review: Review) {
  try {
    const block =
      body.match(/\x60{3}(?:json)?\s*(\{[\s\S]*?\})\s*\x60{3}/i)?.[1] || body;
    const raw = JSON.parse(block).changes;
    if (!Array.isArray(raw) || raw.length > 4) return [];
    return (raw as Change[]).filter(
      (v, n) =>
        typeof v?.content === "string" &&
        review.files.some((f) => f.name === v.path && f.text !== v.content) &&
        raw.findIndex((k) => k.path === v.path) === n,
    );
  } catch {
    return [];
  }
}
async function writeChange(review: Review, mid: number, c: Change) {
  if (!review.ready || review.intent === "inspect") return;
  const applied = review.applied[c.path];
  await api(applied ? "undoFile" : "applyFile", {
    id: review.id,
    ticket: review.ticket,
    mid,
    path: c.path,
    content: c.content,
  });
  review.applied[c.path] = !applied;
}

// Rendering history must never start a write. Consume the generation once,
// including when the completion event arrives before the send response.
export async function finishReview(mid: number, refresh: () => void) {
  const review = pending.get(mid);
  if (!review) return;
  const [msg] = await api<Msg[]>("result", { mid });
  if (pending.get(mid) !== review || msg?.state === "running") return;
  pending.delete(mid);
  if (msg?.reviewId !== review.reviewId || msg.state !== "done") {
    reviews.delete(review.reviewId);
    return;
  }
  review.intent = fileReviewMode(msg.fileMode);
  review.ready = true;
  if (review.intent === "inspect") {
    reviews.delete(review.reviewId);
    await api("discardReview", { ticket: review.ticket });
    refresh();
    return;
  }
  const edits = changes(msg.body, review);
  if (!edits.length) {
    reviews.delete(review.reviewId);
    await api("discardReview", { ticket: review.ticket });
    return;
  }
  if (review.intent !== "apply" || review.mode === "ask") {
    refresh();
    return;
  }
  review.processing = true;
  try {
    for (const c of edits) {
      const current = approvalMode(await pref<string>("approval"));
      const risky =
        !c.content.trim() ||
        /(\.(sh|ps1|cmd|js|ts|py|toml|json|xml|yaml|yml|gradle|mjs|sql)|build\.rs)$/i.test(
          c.path,
        ) ||
        /https?:\/\//i.test(c.content);
      if (automaticWrite(review.mode, current, risky)) {
        await writeChange(review, mid, c);
      }
    }
  } finally {
    review.processing = false;
    refresh();
  }
}
export function registerReview(
  mid: number,
  review: Review,
  refresh: () => void,
) {
  review.ready = false;
  review.processing = false;
  reviews.set(review.reviewId, review);
  pending.set(mid, review);
  void finishReview(mid, refresh);
}
export function ReviewPanel({ msg }: { msg: Msg }) {
  const review =
    msg.reviewId && msg.state === "done"
      ? reviews.get(msg.reviewId)
      : undefined;
  const [show, open] = useState(false),
    [, update] = useState(0);
  const edits =
    review?.ready && review.intent !== "inspect"
      ? changes(msg.body, review)
      : [];
  async function apply(c: Change) {
    if (!review || review.processing) return;
    review.processing = true;
    update((v) => v + 1);
    try {
      await writeChange(review, msg.id, c);
    } finally {
      review.processing = false;
      update((v) => v + 1);
    }
  }
  if (!review || !edits.length) return null;
  return (
    <>
      <button className="choice" onClick={() => open(true)}>
        <FileCode2 />
        {uiText("查看改动 ·")}{" "}
        {edits.filter((c) => review.applied[c.path]).length}/{edits.length}{" "}
        {uiText("已应用")}
      </button>
      {show && (
        <Modal title={uiText("审阅项目改动")} wide close={() => open(false)}>
          {edits.map((c) => {
            const original = review.files.find((f) => f.name === c.path)!.text;
            const parts = diffLines(original, c.content, { timeout: 300 });
            return (
              <section key={c.path}>
                <div className="bar">
                  <b>{c.path}</b>
                  <div className="grow" />
                  <button
                    className="primary"
                    disabled={review.processing}
                    onClick={() => void apply(c)}
                  >
                    {review.applied[c.path]
                      ? uiText("撤销写回")
                      : uiText("允许本次写回")}
                  </button>
                </div>
                <pre className="patch">
                  {parts
                    ? parts.map((d, i) => (
                        <span
                          key={i}
                          className={d.added ? "add" : d.removed ? "del" : ""}
                        >
                          {d.value}
                        </span>
                      ))
                    : c.content}
                </pre>
              </section>
            );
          })}
          <button onClick={() => open(false)}>
            {uiText("关闭并保留当前文件")}
          </button>
        </Modal>
      )}
    </>
  );
}
export function Media({
  mid,
  edit,
}: {
  mid: number;
  edit?: (p: Picture) => void;
}) {
  return <MediaContent key={mid} mid={mid} edit={edit} />;
}

function MediaContent({
  mid,
  edit,
}: {
  mid: number;
  edit?: (p: Picture) => void;
}) {
  const [content, setContent] = useState<{
    images: GeneratedPicture[];
    files: (AnalysisDownload | null)[];
    incomplete: boolean;
  } | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, retry] = useState(0);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    setFailed(false);
    void api<
      { media: string | null; downloads: string | null; profile: string }[]
    >("media", { mid })
      .then(([row]) => {
        if (!active) return;
        const pictures = storedGeneratedPictures(row?.media);
        const downloads = storedDownloads(row?.downloads, row?.profile);
        setContent({
          images: pictures.items,
          files: downloads.slots,
          incomplete: pictures.incomplete || downloads.incomplete,
        });
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [mid, attempt]);
  async function perform(action: () => Promise<unknown>) {
    setError("");
    try {
      await action();
    } catch (e) {
      setError(feedback(String(e)));
    }
  }
  if (failed)
    return (
      <div className="bar wrap">
        <small className="danger" role="alert">
          {uiText("附件加载失败")}
        </small>
        <button onClick={() => retry((n) => n + 1)}>
          {uiText("重新加载")}
        </button>
      </div>
    );
  if (!content) return null;
  return (
    <>
      {content.incomplete && (
        <small className="danger" role="status">
          {uiText("部分图片或分析文件的记录已损坏，已保留可用附件。")}
        </small>
      )}
      {error && (
        <small className="danger" role="alert">
          {error}
        </small>
      )}
      {content.images.map((img, i) => (
        <div key={i} className="mediaCard">
          <img
            alt={img.name}
            src={"data:" + img.mediaType + ";base64," + img.data}
          />
          <div className="bar">
            <button
              onClick={() =>
                void perform(() =>
                  api("export", {
                    ext: img.extension,
                    name: "LeysenaAI",
                    encoded: img.data,
                  }),
                )
              }
            >
              {uiText("另存图片")}
            </button>
            <button
              onClick={() =>
                void perform(async () => {
                  const blob = await (
                    await fetch("data:" + img.mediaType + ";base64," + img.data)
                  ).blob();
                  const canvas = document.createElement("canvas");
                  const bmp = await createImageBitmap(blob);
                  try {
                    canvas.width = bmp.width;
                    canvas.height = bmp.height;
                    const context = canvas.getContext("2d");
                    if (!context) throw Error(uiText("无法复制图片"));
                    context.drawImage(bmp, 0, 0);
                  } finally {
                    bmp.close();
                  }
                  const png = await new Promise<Blob>((r, j) =>
                    canvas.toBlob((b) =>
                      b ? r(b) : j(Error(uiText("无法复制图片"))),
                    ),
                  );
                  await navigator.clipboard.write([
                    new ClipboardItem({ "image/png": png }),
                  ]);
                })
              }
            >
              {uiText("复制图片")}
            </button>
            {edit &&
              (img.extension !== "webp" && img.data.length <= 4_194_304 ? (
                <button
                  onClick={() =>
                    edit({
                      name: img.name,
                      mediaType: img.mediaType,
                      data: img.data,
                    })
                  }
                >
                  {uiText("继续编辑")}
                </button>
              ) : (
                <small className="hint">
                  {uiText("继续编辑仅支持 3 MB 以内的 PNG 或 JPEG 图片")}
                </small>
              ))}
          </div>
        </div>
      ))}
      {content.files.map((f, ordinal) => {
        if (!f) return null;
        const { ext, canArchive } = analysisFileInfo(f.name);
        const read = (purpose: string) =>
          readAnalysisFile(
            f,
            (request) => api<string | null>("download", request),
            () =>
              confirm(
                uiText(
                  "本地没有可用缓存。允许通过关联的服务连接下载「{0}」并{1}？",
                  f.name,
                  purpose,
                ),
              ),
          );
        return (
          <div className="bar wrap" key={ordinal}>
            <button
              onClick={() =>
                void perform(() =>
                  track(uiText("导出分析文件 · ") + f.name, async () => {
                    const encoded = await read(
                      ext ? uiText("导出到本机") : uiText("打包为 ZIP 导出"),
                    );
                    if (encoded === null) return null;
                    return api<boolean>(
                      "export",
                      await analysisExport(f.name, encoded),
                    );
                  }),
                )
              }
            >
              {!ext
                ? uiText("导出为 ZIP")
                : f.cached
                  ? uiText("导出本地缓存")
                  : uiText("下载分析文件")}{" "}
              · {f.name}
            </button>
            {canArchive ? (
              <button
                onClick={() =>
                  void perform(async () => {
                    const child = await track(
                      uiText("归档 · ") + f.name,
                      async () => {
                        const encoded = await read(
                          uiText("作为独立成果保存在本机"),
                        );
                        if (encoded === null) return null;
                        return api<number>("saveAnalysis", {
                          mid,
                          ordinal,
                          file: f.source,
                          encoded,
                        });
                      },
                    );
                    if (child === null) return;
                    window.dispatchEvent(
                      new CustomEvent("analysis-saved", { detail: child }),
                    );
                  })
                }
              >
                {uiText("单独归档")}
              </button>
            ) : (
              <small className="hint">
                {ext
                  ? uiText("文件名过长，暂不支持单独归档")
                  : uiText("此格式支持 ZIP 导出，暂不支持单独归档")}
              </small>
            )}
          </div>
        );
      })}
    </>
  );
}

export function Voice({
  p,
  profiles,
  close,
}: {
  p?: Profile;
  profiles: Profile[];
  close: () => void;
}) {
  const [state, set] = useState(uiText("未连接")),
    [muted, mute] = useState(false),
    [captions, subtitle] = useState(""),
    [live, toggle] = useState(false);
  const [session] = useState(() => new VoiceSession());
  const [usageFailed, setUsageFailed] = useState(false);
  useLayoutEffect(() => {
    const end = () => session.stop();
    const visibilityChanged = () => {
      if (document.hidden) end();
    };
    document.addEventListener("visibilitychange", visibilityChanged);
    window.addEventListener("pagehide", end);
    return () => {
      document.removeEventListener("visibilitychange", visibilityChanged);
      window.removeEventListener("pagehide", end);
      session.dispose();
    };
  }, [session]);
  function dismiss() {
    session.stop();
    close();
  }
  function start() {
    return session.start({
      status: set,
      live: (active) => {
        toggle(active);
        mute(false);
        if (active) subtitle("");
      },
      prepare: async () => {
        const tool = (await pref<Tools>("tools"))?.voice;
        const profile = tool?.id ? profiles.find((x) => x.id === tool.id) : p;
        if (!profile || toolRestriction(profile, "voice"))
          throw Error(uiText("请在工具与计价中为语音选择 OpenAI 官方连接"));
        const model = tool?.model || "";
        return {
          answer: (sdp) =>
            api<string>("voice", {
              id: profile.id,
              voiceModel: model,
              sdp,
            }),
          message: (v) => {
            if (v.type === "response.done" && v.response?.usage) {
              const u = v.response.usage;
              void api("voiceUsage", {
                id: profile.id,
                model: model || "gpt-realtime-2.1-mini",
                input: u.input_tokens,
                output: u.output_tokens,
                cached: u.input_token_details?.cached_tokens,
              }).catch(() => setUsageFailed(true));
            }
            if (v.type === "input_audio_buffer.speech_started")
              set(uiText("正在听…"));
            if (
              v.type === "input_audio_buffer.speech_stopped" ||
              v.type === "response.created"
            )
              set(uiText("正在思考…"));
            const status = v.response?.status;
            if (
              v.type === "response.done" &&
              ["failed", "incomplete", "cancelled"].includes(status ?? "")
            ) {
              session.setTalking(false);
              set(
                status === "failed"
                  ? uiText("语音回复失败，请重试")
                  : uiText("语音回复未完成"),
              );
              return;
            }
            if (v.type === "error") {
              session.stop(uiText("语音服务返回错误"));
              return;
            }
            if (
              v.type === "output_audio_buffer.started" ||
              v.type === "output_audio_buffer.stopped" ||
              v.type === "output_audio_buffer.cleared"
            ) {
              const talking = v.type === "output_audio_buffer.started";
              session.setTalking(talking);
              set(talking ? uiText("正在回答…") : uiText("等待说话"));
            }
            if (
              v.type ===
                "conversation.item.input_audio_transcription.completed" &&
              typeof v.transcript === "string"
            )
              subtitle((s) => s + uiText("\n我  ") + v.transcript + "\n");
            if (
              v.type === "response.output_audio_transcript.delta" &&
              typeof v.delta === "string"
            )
              subtitle((s) => s + v.delta);
          },
        };
      },
    });
  }
  return (
    <Modal title={uiText("实时语音")} close={dismiss}>
      <div className="voicePanel">
        <Mic size={36} />
        <h3 role="status">{state}</h3>
        <small>
          {uiText(
            "使用 OpenAI 独立语音会话。开始后将发送麦克风音频并可能产生费用。最长 30 分钟，本机不保存录音。",
          )}
        </small>
        {usageFailed && (
          <small role="alert">
            {uiText("部分语音用量未能保存，本机统计可能不完整。")}
          </small>
        )}
        <pre>{captions}</pre>
        <div className="bar">
          {!live ? (
            <button className="primary" onClick={() => void start()}>
              {uiText("开始通话")}
            </button>
          ) : (
            <>
              <button
                aria-pressed={muted}
                onClick={() => {
                  if (!session.active) return;
                  session.setMuted(!muted);
                  mute(!muted);
                }}
              >
                {muted ? uiText("取消静音") : uiText("静音")}
              </button>
              <button className="danger" onClick={() => session.stop()}>
                {uiText("结束通话")}
              </button>
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}
export function slashItems(body: string, _project: boolean) {
  const query = slashQuery(body);
  if (query === null) return [];
  const tool = (value: string) => ({ label: toolLabels[value], value });
  return [
    tool("agent"),
    tool("browser"),
    ...["search", "image", "compute"].map(tool),
    ...workflows.map((label, value) => ({ label: uiText(label), value })),
    ...["web", "auto", "code", "voice", "quotes"].map(tool),
    { label: uiText("定时任务"), value: "schedule" },
    { label: uiText("普通对话"), value: "" },
  ]
    .filter(
      ({ label, value }) =>
        label.toLowerCase().includes(query) ||
        (value === "browser" && "browser".startsWith(query)) ||
        (query === "ppt" && value === 4),
    )
    .slice(0, 5);
}

export function Slash({
  items,
  active,
  highlight,
  choose,
}: {
  items: ReturnType<typeof slashItems>;
  active: number;
  highlight: (index: number) => void;
  choose: (index: number) => void;
}) {
  if (!items.length) return null;
  return (
    <div
      className="slash"
      id="slash-list"
      role="listbox"
      aria-label={uiText("快捷指令")}
    >
      {items.map(({ label, value }, index) => (
        <button
          key={value}
          id={"slash-" + index}
          type="button"
          role="option"
          aria-selected={index === active}
          tabIndex={-1}
          onMouseDown={(e) => e.preventDefault()}
          onMouseMove={() => highlight(index)}
          onClick={() => choose(index)}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
