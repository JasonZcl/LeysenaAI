import {
  automaticCandidate,
  projectConversationPayload,
  manualScope,
  fileReviewMode,
  type FileMode,
} from "./actions";
import { webInstruction } from "./web-url";
import { track } from "./activity";
import { slashQuery } from "./composer-input";
import { approvalMode, automaticWrite, type ApprovalMode } from "./approval";
import { useEffect, useState, useRef } from "react";
import { confirm } from "./dialogs";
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
import { Modal } from "./views";
import { Mic, ShieldCheck, FileCode2 } from "lucide-react";
import "./project-run.css";
export const toolLabels: Record<string, string> = {
  quotes: "行情播报",
  search: "联网搜索",
  compute: "数据分析",
  auto: "智能工具",
  web: "读取网页",
  browser: "独立浏览器",
  image: "绘图与编辑",
  code: "代码工作区",
  agent: "项目编程",
  voice: "实时语音",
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
const reviews = new Map<string, Review>();
const pending = new Map<number, Review>();
const pref = <T,>(id: string) => api<T>("pref", { id });
const initialImage = (p: Profile, editing: boolean) => {
  const url = p.url;
  if (url.includes("siliconflow") && editing && !p.model.includes("-Edit"))
    return "Qwen/Qwen-Image-Edit-2509";
  if (/image|seedream/i.test(p.model)) return p.model;
  if (p.protocol === "gemini") return "gemini-3.1-flash-image";
  if (url.includes("dashscope")) return "qwen-image-3.0";
  if (url.includes("siliconflow"))
    return editing ? "Qwen/Qwen-Image-Edit" : "Qwen/Qwen-Image";
  if (url.includes("open.bigmodel")) return "glm-image";
  if (url.includes("volces.com")) return "doubao-seedream-4-5-251128";
  if (url.includes("minimax")) return "MiniMax-H3-Image";
  if (url.includes("api.x.ai")) return "grok-imagine-image-2.0";
  if (url.includes("openrouter.ai")) return "bytedance-seed/seedream-4.5";
  if (url.includes("api.openai.com")) return "gpt-image-2.6-flare";
  return p.model;
};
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
  if (
    tool === "auto" &&
    !tools.auto?.id &&
    !tools.auto?.model &&
    (tools.compute?.id ||
      tools.search?.id ||
      tools.compute?.model ||
      tools.search?.model)
  ) {
    if (
      mode !== "fullAccess" &&
      !(await confirm(
        "允许将本轮要求交给 " +
          p.url +
          " 判断是否需要搜索、计算或两者？可能产生一次额外调用，工具执行前会列出接收方。",
      ))
    )
      return;
    const selected = await api<string[] | null>("routeTools", {
      id: p.id,
      model: p.model,
      body: d.body,
    });
    if (!selected)
      throw Error("模型未返回工具选择，请重试或手动选择工具。草稿已保留。");
    const search = selected.includes("search");
    const compute = selected.includes("compute");
    tool = search ? "search" : compute ? "compute" : "";
    if (search && compute) {
      const target = tools.compute?.id
        ? profiles.find((x) => x.id === tools.compute.id)
        : p;
      if (!target) throw Error("计算服务已移除，请重新绑定");
      secondary = {
        id: target.id,
        model: tools.compute?.model || target.model,
      };
    }
  }
  const route = tools[tool];
  const service = route?.id ? profiles.find((x) => x.id === route.id) : p;
  if (!service) throw Error("此工具绑定的连接已移除，请在工具与计价重新设置");
  const serviceModel =
    route?.model ||
    (tool === "image"
      ? initialImage(service, !!d.images.length)
      : service.model);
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
          ? "请先为当前项目绑定本机代码目录"
          : "请先进入已绑定代码目录的项目对话",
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
            "允许将候选文件相对路径和本轮要求发给 " +
              p.url +
              "，让模型选择相关文件？会产生一次额外调用。",
          ))
        )
          return;
        const candidates = [...new Set(names)].slice(0, 400);
        const selection = await api<string[] | null>("selectSources", {
          id: p.id,
          model: p.model,
          paths: candidates,
          body: d.body,
        });
        if (selection?.length)
          paths = [
            ...new Set(selection.filter((p) => candidates.includes(p))),
          ].slice(0, 4);
      }
    }
    if (!paths.length)
      throw Error("未找到相关文件，请点代码工作区选择要分析的文件");
    if (
      (mode !== "fullAccess" || !paths.every(automaticCandidate)) &&
      !(await confirm(
        "将以下文件作为本轮附件发送至 " +
          p.url +
          "（" +
          p.model +
          "）。请确认不含私密信息。\n\n" +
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
    if (links.length > 2) throw Error("每轮最多读取两个网页");
    if (!links.length) throw Error("请在正文加入要读取的公开链接");
    if (
      (mode === "ask" ||
        (mode === "assist" &&
          links.some((l) => l.includes("?") || l.startsWith("http:")))) &&
      !(await confirm(
        "读取以下网页并把正文交给 " + p.url + " 处理？\n" + links.join("\n"),
      ))
    )
      return;
    for (const url of links)
      payload.transient.push({
        name: url,
        text: await api<string>("web", { url }),
      });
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
        "允许本次" +
          (secondary ? "搜索并计算" : toolLabels[tool]) +
          "？\n服务地址  " +
          service.url +
          "\n模型  " +
          serviceModel +
          (secondary
            ? "\n计算服务  " +
              profiles.find((v) => v.id === secondary.id)?.url +
              " · " +
              secondary.model +
              "\n计算服务会收到本轮提问、附件及搜索结果，主模型将收到两项结果。"
            : "") +
          "\n" +
          (secondary
            ? ""
            : tool === "image"
              ? "仅发送本轮提示词与图片。"
              : service.id !== p.id || serviceModel !== p.model
                ? "仅发送本轮提问和附件，结果交给主模型。"
                : "使用当前会话上下文。") +
          "\n服务商可能收费。",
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
          if (alive) setScanError(String(error));
        });
    return () => {
      alive = false;
    };
  }, [project?.id, project?.root]);
  return (
    <Modal title="代码工作区" close={close} wide>
      {!project?.root ? (
        project?.kind === "project" ? (
          <>
            <p>「{project.name}」尚未绑定本机代码目录。</p>
            <button
              className="primary"
              disabled={binding}
              onClick={() => void bind(project)}
            >
              绑定代码目录
            </button>
          </>
        ) : (
          <p>请从已绑定代码目录的项目发起对话。</p>
        )
      ) : (
        <>
          <small className="path">{displayProjectPath(project.root)}</small>
          <div
            className="codeModeChoices"
            role="group"
            aria-label="代码工作方式"
          >
            <button
              type="button"
              aria-pressed={agent}
              className={agent ? "active" : ""}
              onClick={() => setAgent(true)}
            >
              <b>项目编程</b>
              <small>按需查找源码、修改文件并运行项目命令</small>
            </button>
            <button
              type="button"
              aria-pressed={!agent}
              className={!agent ? "active" : ""}
              onClick={() => setAgent(false)}
            >
              <b>选定文件</b>
              <small>仅分析或修改本轮选择的文件</small>
            </button>
          </div>
          {agent && (
            <p className="codeModeHint">
              可直接描述任务，按需选择阅读起点。读取的源码和命令输出会发送给当前模型。文件改动和命令按输入框旁的权限设置执行。
            </p>
          )}
          {scanError && (
            <small className="danger" role="alert">
              {scanError}
            </small>
          )}
          <div className="bar">
            <input
              placeholder="按文件路径筛选"
              value={q}
              onChange={(e) => search(e.target.value)}
            />
            <button onClick={() => pick(matchingSources(paths, draft.body))}>
              匹配提到的文件名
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
              已选 {selected.length} / 4 ·{" "}
              {agent
                ? "作为阅读起点，不限制后续查找"
                : "仅向当前模型发送所选 UTF-8 源文件"}
            </small>
            <div className="grow" />
            <button className="primary" onClick={() => done(selected, agent)}>
              {agent
                ? "使用项目编程"
                : selected.length
                  ? "使用所选文件"
                  : "自动推荐文件"}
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
        查看改动 · {edits.filter((c) => review.applied[c.path]).length}/
        {edits.length} 已应用
      </button>
      {show && (
        <Modal title="审阅项目改动" wide close={() => open(false)}>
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
                    {review.applied[c.path] ? "撤销写回" : "允许本次写回"}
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
          <button onClick={() => open(false)}>关闭并保留当前文件</button>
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
  const [images, set] = useState<Picture[]>([]),
    [files, list] = useState<
      {
        name: string;
        file: string;
        container: string;
        id?: string;
        origin?: string;
        cached?: boolean;
      }[]
    >([]),
    [id, profile] = useState("");
  useEffect(() => {
    void api<{ media: string; downloads: string; profile: string }[]>("media", {
      mid,
    }).then(([e]) => {
      if (e) {
        set(JSON.parse(e.media));
        list(JSON.parse(e.downloads));
        profile(e.profile);
      }
    });
  }, [mid]);
  return (
    <>
      {images.map((img, i) => (
        <div key={i} className="mediaCard">
          <img
            alt={img.name}
            src={"data:" + img.mediaType + ";base64," + img.data}
          />
          <div className="bar">
            <button
              onClick={() =>
                api("export", {
                  ext: img.name.split(".").pop(),
                  name: "LeysenaAI",
                  encoded: img.data,
                })
              }
            >
              另存图片
            </button>
            <button
              onClick={async () => {
                const blob = await (
                  await fetch("data:" + img.mediaType + ";base64," + img.data)
                ).blob();
                const canvas = document.createElement("canvas");
                const bmp = await createImageBitmap(blob);
                canvas.width = bmp.width;
                canvas.height = bmp.height;
                canvas.getContext("2d")?.drawImage(bmp, 0, 0);
                bmp.close();
                const png = await new Promise<Blob>((r, j) =>
                  canvas.toBlob((b) => (b ? r(b) : j(Error("无法复制图片")))),
                );
                await navigator.clipboard.write([
                  new ClipboardItem({ "image/png": png }),
                ]);
              }}
            >
              复制图片
            </button>
            {edit && <button onClick={() => edit(img)}>继续编辑</button>}
          </div>
        </div>
      ))}
      {files.map((f, ordinal) => (
        <div
          className="bar wrap"
          key={[f.id, f.container, f.file, ordinal].join("/")}
        >
          <button
            onClick={async () => {
              const encoded = await track("下载分析文件 · " + f.name, () =>
                api<string>("download", { id, ...f }),
              );
              const ext = f.name?.split(".").pop()?.toLowerCase();
              await api("export", {
                name: f.name.replace(/\.[^.]+$/, ""),
                ext,
                encoded,
              });
            }}
          >
            {f.cached ? "导出本地缓存" : "下载分析文件"} · {f.name}
          </button>
          <button
            onClick={async () => {
              if (
                !f.cached &&
                !(await confirm("下载此文件并作为独立成果保存在本机？"))
              )
                return;
              const child = await track("归档 · " + f.name, async () => {
                const encoded = await api<string>("download", { id, ...f });
                return api<number>("saveAnalysis", {
                  mid,
                  ordinal,
                  file: f,
                  encoded,
                });
              });
              window.dispatchEvent(
                new CustomEvent("analysis-saved", { detail: child }),
              );
            }}
          >
            单独归档
          </button>
        </div>
      ))}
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
  const [state, set] = useState("未连接"),
    [muted, mute] = useState(false),
    [captions, subtitle] = useState(""),
    [live, toggle] = useState(false);
  const session = useRef<{
    pc: RTCPeerConnection;
    stream?: MediaStream;
    audio: HTMLAudioElement;
    timer?: number;
    talking?: boolean;
    muted?: boolean;
  } | null>(null);
  function stop() {
    const s = session.current;
    session.current = null;
    if (s) {
      s.stream?.getTracks().forEach((t) => t.stop());
      s.pc.close();
      s.audio.pause();
      s.audio.srcObject = null;
      clearTimeout(s.timer);
    }
    toggle(false);
    mute(false);
    set("通话已结束");
  }
  useEffect(() => {
    const end = () => {
      if (document.hidden) stop();
    };
    document.addEventListener("visibilitychange", end);
    return () => {
      document.removeEventListener("visibilitychange", end);
      stop();
    };
  }, []);
  function sync() {
    const s = session.current;
    if (s?.stream)
      for (const t of s.stream.getTracks()) t.enabled = !(s.muted || s.talking);
  }
  async function start() {
    const tool = (await pref<Tools>("tools"))?.voice;
    const profile = tool?.id ? profiles.find((x) => x.id === tool.id) : p;
    if (profile?.url !== "https://api.openai.com/v1")
      throw Error("请在工具与计价中为语音选择 OpenAI 官方连接");
    if (!navigator.mediaDevices?.getUserMedia)
      throw Error("当前 WebView 不支持麦克风，请检查系统权限");
    if (session.current) return;
    const pc = new RTCPeerConnection(),
      audio = new Audio();
    session.current = { pc, audio };
    toggle(true);
    set("等待麦克风授权…");
    subtitle("");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
      });
      if (session.current?.pc !== pc) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      session.current.stream = stream;
      sync();
      set("正在连接…");
      stream.getTracks().forEach((t) => pc.addTrack(t, stream));
      pc.ontrack = (e) => {
        audio.srcObject = e.streams[0];
        void audio.play();
      };
      const events = pc.createDataChannel("oai-events");
      events.onopen = () => {
        if (session.current?.pc === pc) set("等待说话");
      };
      events.onclose = () => {
        if (session.current?.pc === pc) {
          stop();
          set("语音连接已断开");
        }
      };
      events.onmessage = (e) => {
        if (session.current?.pc !== pc) return;
        const v = JSON.parse(e.data);
        if (v.type === "response.done" && v.response?.usage) {
          const u = v.response.usage;
          void api("voiceUsage", {
            id: profile.id,
            model: tool?.model || "gpt-realtime-2.1-mini",
            input: u.input_tokens,
            output: u.output_tokens,
            cached: u.input_token_details?.cached_tokens,
          });
        }
        if (v.type === "input_audio_buffer.speech_started") set("正在听…");
        if (
          v.type === "input_audio_buffer.speech_stopped" ||
          v.type === "response.created"
        )
          set("正在思考…");
        if (
          v.type === "response.done" &&
          ["failed", "incomplete", "cancelled"].includes(v.response?.status)
        ) {
          session.current.talking = false;
          sync();
          set(
            v.response.status === "failed"
              ? "语音回复失败，请重试"
              : "语音回复未完成",
          );
          return;
        }
        if (v.type === "error") {
          stop();
          set("语音服务返回错误");
          return;
        }
        if (
          v.type === "output_audio_buffer.started" ||
          v.type === "output_audio_buffer.stopped"
        ) {
          session.current.talking = v.type.endsWith("started");
          set(session.current.talking ? "正在回答…" : "等待说话");
          sync();
        }
        if (v.type === "conversation.item.input_audio_transcription.completed")
          subtitle((s) => s + "\n我  " + v.transcript + "\n");
        if (v.type === "response.output_audio_transcript.delta")
          subtitle((s) => s + v.delta);
      };
      pc.onconnectionstatechange = () => {
        if (
          session.current?.pc === pc &&
          ["disconnected", "failed", "closed"].includes(pc.connectionState)
        )
          stop();
      };
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      const answer = await api<string>("voice", {
        id: profile.id,
        voiceModel: tool?.model || "",
        sdp: offer.sdp,
      });
      if (session.current?.pc !== pc) return;
      await pc.setRemoteDescription({ type: "answer", sdp: answer });
      if (session.current?.pc === pc)
        session.current.timer = window.setTimeout(stop, 1800000);
    } catch (e) {
      if (session.current?.pc === pc) {
        stop();
        set(String(e));
      }
    }
  }
  return (
    <Modal title="实时语音" close={close}>
      <div className="voicePanel">
        <Mic size={36} />
        <h3>{state}</h3>
        <small>
          使用 OpenAI 独立语音会话。开始后将发送麦克风音频并可能产生费用。最长
          30 分钟，本机不保存录音。
        </small>
        <pre>{captions}</pre>
        <div className="bar">
          {!live ? (
            <button className="primary" onClick={() => void start()}>
              开始通话
            </button>
          ) : (
            <>
              <button
                onClick={() => {
                  if (session.current) {
                    session.current.muted = !muted;
                    mute(!muted);
                    sync();
                  }
                }}
              >
                {muted ? "取消静音" : "静音"}
              </button>
              <button className="danger" onClick={stop}>
                结束通话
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
    ...workflows.map((label, value) => ({ label, value })),
    ...["web", "auto", "code", "voice", "quotes"].map(tool),
    { label: "定时任务", value: "schedule" },
    { label: "普通对话", value: "" },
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
    <div className="slash" id="slash-list" role="listbox" aria-label="快捷指令">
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
