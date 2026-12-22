import { track } from "./activity";
import { useEffect, useState, useRef } from "react";
import { confirm } from "@tauri-apps/plugin-dialog";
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
import { Mic, ShieldCheck, FileCode2, Globe, ChevronDown } from "lucide-react";
export const toolLabels: Record<string, string> = {
  quotes: "行情播报",
  search: "联网搜索",
  compute: "数据分析",
  auto: "智能工具",
  web: "读取网页",
  image: "绘图与编辑",
  code: "代码工作区",
  voice: "实时语音",
};
export type Tools = Record<string, { id: string; model: string }>;
export type Review = {
  ticket: string;
  files: Attachment[];
  id: string;
  applied: Record<string, boolean>;
  mode: string;
};
export const reviews = new Map<number, Review>();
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
import { detect } from "./intent";
export { detect };
export function suggest(paths: string[], body: string) {
  const words = body
    .toLowerCase()
    .split(/[^a-z0-9_.\-\u4e00-\u9fff]+/)
    .filter((w) => w.length > 1);
  return paths
    .map((path) => {
      const name = path.split("/").pop()!.toLowerCase();
      return {
        path,
        score: body.toLowerCase().includes(name)
          ? 100
          : words.filter((w) => path.toLowerCase().includes(w)).length * 5 +
            (/^(app|main|index)\./i.test(name) ? 1 : 0),
      };
    })
    .filter((v) => v.score)
    .sort((a, b) => b.score - a.score)
    .slice(0, 4)
    .map((x) => x.path);
}
export async function prepare(
  d: Draft,
  p: Profile,
  profiles: Profile[],
  project?: Folder,
) {
  let tool = d.tool || "";
  if (
    !tool &&
    /https?:\/\//.test(d.body) &&
    /(读取|分析|总结|看看|提取|阅读).*(网页|链接|网站|https?:)/.test(d.body)
  )
    tool = "web";
  if (
    !tool &&
    project?.root &&
    /(修改|重构|修复|分析|检查|优化).*(代码|源码|项目|文件|\.[a-z]{1,5}\b)/i.test(
      d.body,
    )
  )
    tool = "code";
  const tools = (await pref<Tools>("tools")) || {};
  const mode = (await pref<string>("approval")) || "ask";
  const route =
    tool === "auto" &&
    !tools.auto?.id &&
    !tools.auto?.model &&
    (tools.compute?.id || tools.search?.id)
      ? /计算|统计|分析|图表|求和|平均|绘制|排序|[+÷×=]/.test(d.body)
        ? tools.compute
        : tools.search
      : tools[tool];
  const service = route?.id ? profiles.find((x) => x.id === route.id) : p;
  if (!service) throw Error("此工具绑定的连接已移除，请在工具与计价重新设置");
  const serviceModel =
    route?.model ||
    (tool === "image"
      ? initialImage(service, !!d.images.length)
      : service.model);
  const payload = {
    ...d,
    files: [...d.files],
    tool,
    workflow:
      tool === "code" || tool === "image"
        ? null
        : detect(d.body, d.workflow, tool),
    service: service.id,
    serviceModel,
  };
  let review: Review | undefined;
  if (tool === "code") {
    if (!project?.root)
      throw Error("请先进入项目对话并在项目设置中绑定代码目录");
    const paths = d.paths?.length
      ? d.paths
      : suggest(await api<string[]>("scan", { id: project.id }), d.body);
    if (!paths.length)
      throw Error("未找到相关文件，请点代码工作区选择要分析的文件");
    if (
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
    const snap = await api<{ ticket: string; files: Attachment[] }>("source", {
      id: project.id,
      paths,
    });
    review = {
      ...snap,
      id: project.id,
      applied: {},
      mode: /只分析|先看|预览|不要修改|只读/.test(d.body) ? "ask" : mode,
    };
    payload.files.push(...snap.files);
  } else if (tool === "web") {
    const links = [
      ...new Set(d.body.match(/https?:\/\/[^\s<>"'，。！？、）)]+/g) || []),
    ].slice(0, 2);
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
      payload.files.push({
        name: url,
        text: await api<string>("web", { url }),
      });
  } else if (tool) {
    if (
      (mode === "ask" ||
        (mode === "assist" &&
          (service.id !== p.id ||
            d.images.length ||
            d.files.length ||
            project))) &&
      !(await confirm(
        "允许本次" +
          toolLabels[tool] +
          "？\n服务地址  " +
          service.url +
          "\n模型  " +
          serviceModel +
          "\n" +
          (tool === "image"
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
  draft,
  done,
  close,
}: {
  project?: Folder;
  draft: Draft;
  done: (paths: string[]) => void;
  close: () => void;
}) {
  const [paths, set] = useState<string[]>([]),
    [q, search] = useState(""),
    [selected, pick] = useState<string[]>(draft.paths || []);
  useEffect(() => {
    if (project?.root) void api<string[]>("scan", { id: project.id }).then(set);
  }, [project?.id]);
  return (
    <Modal title="代码工作区" close={close} wide>
      {!project?.root ? (
        <p>新建项目并保存，在项目设置中绑定目录后，从项目发起对话。</p>
      ) : (
        <>
          <small>{project.root}</small>
          <div className="bar">
            <input
              placeholder="按文件路径筛选"
              value={q}
              onChange={(e) => search(e.target.value)}
            />
            <button onClick={() => pick(suggest(paths, draft.body))}>
              根据问题推荐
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
              已选 {selected.length} / 4 · 只处理 UTF-8 源文件，发送前可核对
            </small>
            <div className="grow" />
            <button className="primary" onClick={() => done(selected)}>
              {selected.length ? "使用所选文件" : "自动推荐文件"}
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
const autoStarted = new Set<number>();
export function ReviewPanel({ msg }: { msg: Msg }) {
  const review = reviews.get(msg.id);
  const [show, open] = useState(false),
    [, update] = useState(0);
  const edits = review ? changes(msg.body, review) : [];
  async function apply(c: Change) {
    if (!review) return;
    const applied = review.applied[c.path];
    await api(applied ? "undoFile" : "applyFile", {
      id: review.id,
      ticket: review.ticket,
      ...c,
    });
    review.applied[c.path] = !applied;
    update((v) => v + 1);
  }
  useEffect(() => {
    if (!review || autoStarted.has(msg.id) || msg.state !== "done") return;
    autoStarted.add(msg.id);
    for (const c of edits) {
      const risky =
        !c.content.trim() ||
        /(\.(sh|ps1|cmd|js|ts|py|toml|json|xml|yaml|yml|gradle|mjs|sql)|build\.rs)$/i.test(
          c.path,
        ) ||
        /https?:\/\//i.test(c.content);
      if (review.mode === "full" || (review.mode === "assist" && !risky))
        void apply(c);
    }
  }, [msg.id, msg.state]);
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
                  <button className="primary" onClick={() => void apply(c)}>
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
      {files.map((f) => (
        <button
          key={[f.id, f.container, f.file].join("/")}
          onClick={async () => {
            const encoded = await track("下载分析文件 · " + f.name, () =>
              api<string>("download", { id, ...f }),
            );
            const ext = f.name?.split(".").pop()?.toLowerCase();
            await api("export", { name: f.name, ext, encoded });
          }}
        >
          {f.cached ? "导出本地缓存" : "下载分析文件"} · {f.name}
        </button>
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
      events.onopen = () => set("通话中");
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
export function ToolSelect({
  value,
  onChange,
}: {
  value: string;
  onChange: (s: string) => void;
}) {
  return (
    <label className="pick" title="工具">
      <Globe />
      <select
        aria-label="工具"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value="">工具</option>
        {Object.entries(toolLabels)
          .filter(([k]) => k !== "quotes")
          .map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        <option value="settings">工具与计价…</option>
      </select>
      <ChevronDown />
    </label>
  );
}
export function Slash({
  body,
  select,
  workflow,
}: {
  body: string;
  select: (s: string) => void;
  workflow: (w: number) => void;
}) {
  if (!body.startsWith("/") || body.length > 14) return null;
  const items = [
    ...workflows.map((s, i) => ({ s, fn: () => workflow(i) })),
    ...Object.entries(toolLabels).map(([k, s]) => ({ s, fn: () => select(k) })),
    { s: "定时任务", fn: () => select("schedule") },
  ].filter((x) => x.s.includes(body.slice(1)));
  if (!items.length) return null;
  return (
    <div className="slash">
      {items.map((i) => (
        <button key={i.s} onClick={i.fn}>
          {i.s}
        </button>
      ))}
    </div>
  );
}
