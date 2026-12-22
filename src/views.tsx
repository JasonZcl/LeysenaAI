import { Activity, track } from "./activity";
import { Catalog } from "./control";
import { toolLabels } from "./tools";
import {
  Docs,
  Dest,
  ProjectOptions,
  Runs,
  PlanBatch,
  Organize,
} from "./organize";
import { ResultPreview } from "./preview";
import { confirm } from "@tauri-apps/plugin-dialog";
import { memo, useEffect, useState, type ReactNode } from "react";
import {
  X,
  Plus,
  Play,
  Trash2,
  Pause,
  Pencil,
  ArrowUpRight,
  Bookmark,
  FileText,
  Database,
  Cpu,
  Paperclip,
  Download,
  Search,
  Folder,
  Check,
} from "lucide-react";
import {
  api,
  presets,
  copy,
  workflows,
  formats,
  when,
  labels,
  repeats,
  readFile,
  docsAccept,
  type Profile,
  type Meta,
  type Folder as FolderT,
  type Job,
  type Attachment,
  type Doc,
  type Task,
  type Chat,
} from "./core";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";

export const Message = memo(function Message({ body }: { body: string }) {
  return (
    <div className="md">
      <Markdown
        remarkPlugins={[remarkGfm]}
        components={{
          img: ({ alt }) => <span>{alt || "图片"}</span>,
          a: ({ children, href }) => (
            <button
              className="url textlink"
              title={href}
              onClick={async () => {
                if (
                  href &&
                  /^https?:\/\//i.test(href) &&
                  (await confirm("在系统浏览器中打开以下链接？\n" + href))
                )
                  await api("openLink", { url: href });
              }}
            >
              {children}
              {href && href !== children ? " (" + href + ")" : ""}
            </button>
          ),
        }}
      >
        {body}
      </Markdown>
    </div>
  );
});
export function Modal({
  title,
  close,
  children,
  wide = false,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
  wide?: boolean;
}) {
  return (
    <div
      className="scrim"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <section
        role="dialog"
        aria-label={title}
        className={"dialog " + (wide ? "wide" : "")}
      >
        <header>
          <h2>{title}</h2>
          <button onClick={close} title="关闭">
            <X />
          </button>
        </header>
        {children}
      </section>
    </div>
  );
}
export function useRows<T>(op: string, params: object, tick: number) {
  const [rows, setRows] = useState<T[]>([]),
    [offset, setOffset] = useState(0),
    [more, setMore] = useState(false);
  const p = JSON.stringify(params);
  useEffect(() => {
    setOffset(0);
  }, [op, p, tick]);
  useEffect(() => {
    let live = true;
    const timer = setTimeout(
      () =>
        api<T[]>(op, { ...JSON.parse(p), offset }).then((r) => {
          if (live) {
            setRows((prev) => (offset ? [...prev.slice(0, offset), ...r] : r));
            setMore(r.length === 50);
          }
        }),
      JSON.parse(p).q ? 180 : 0,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [op, p, tick, offset]);
  return { rows, more, load: () => setOffset((n) => n + 50) };
}
export type Shared = {
  meta: Meta;
  refresh: () => void;
  close: () => void;
  info: (s: string) => void;
  open: (id: string) => void;
  tick: number;
};
export function Settings({
  meta,
  refresh,
  close,
  info,
  choose,
  manage,
}: Shared & { manage: () => void; choose: (id: string) => void }) {
  const fresh = (): Profile => ({
    id: "",
    name: presets[0][0],
    protocol: "responses",
    url: presets[0][2],
    model: "",
    remember: 0,
  });
  const [p, set] = useState<Profile>(meta.profiles[0] || fresh()),
    [key, secret] = useState(""),
    [clear, erase] = useState(false),
    [busy, wait] = useState(false);
  const edit = (p: Profile) => {
    set(p);
    secret("");
    erase(false);
  };
  const save = async () => {
    wait(true);
    try {
      const id = await api<string>("saveProfile", {
        ...p,
        key,
        remember: !!p.remember,
        clear,
      });
      choose(id);
      refresh();
      close();
      info("已保存并选用 " + p.model);
    } finally {
      wait(false);
    }
  };
  async function migrate() {
    wait(true);
    try {
      const stat = await api<{
        extra?: { profiles: number; plans: number; usage: number };
        added: number;
        duplicates: number;
        folders: number;
        skipped: number;
      } | null>("import");
      if (stat) {
        refresh();
        info(
          `导入会话与资料 ${stat.added} 条，项目与分组 ${stat.folders} 个，重复 ${stat.duplicates} 条，跳过 ${stat.skipped} 条。连接 ${stat.extra?.profiles || 0} 个，暂停的计划 ${stat.extra?.plans || 0} 个，用量 ${stat.extra?.usage || 0} 条`,
        );
      }
    } finally {
      wait(false);
    }
  }
  return (
    <Modal title="模型中心" close={close} wide>
      <div className="settings">
        <aside>
          <button className="outline full" onClick={() => edit(fresh())}>
            <Plus />
            添加连接
          </button>
          {meta.profiles.map((x) => (
            <button
              className={"full " + (x.id === p.id ? "active" : "")}
              key={x.id}
              onClick={() => edit(x)}
            >
              <Cpu />
              <span className="truncate">
                {x.name}
                <small>{x.model}</small>
              </span>
            </button>
          ))}
          <div className="grow" />
          <button className="full" onClick={manage}>
            余额与会员
          </button>
          <button onClick={migrate} disabled={busy} className="full">
            <Database />
            导入旧版数据
          </button>
          <small>
            复制旧工作区，导入的计划默认暂停，密钥与代码目录需重新设置。
          </small>
          <button
            className="full"
            disabled={busy}
            onClick={async () => {
              if (
                !(await confirm(
                  "从旧工作区补齐已导入会话的成果原件、缓存和分类，并恢复原收藏及回收状态？已有修订会保留。",
                ))
              )
                return;
              wait(true);
              try {
                const status = await api<{
                  matched: number;
                  skipped: number;
                } | null>("repairArtifacts");
                if (status) {
                  refresh();
                  info(
                    "已核对 " +
                      status.matched +
                      " 个会话，跳过 " +
                      status.skipped +
                      " 个未匹配的会话",
                  );
                }
              } catch (e) {
                info(String(e));
              } finally {
                wait(false);
              }
            }}
          >
            补齐旧版成果
          </button>
        </aside>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          {!p.id && (
            <label>
              服务商预设
              <select
                value={presets.findIndex((t) => t[2] === p.url)}
                onChange={(e) => {
                  const [name, protocol, url] = presets[+e.target.value];
                  edit({ ...fresh(), name, protocol, url });
                }}
              >
                {presets.map(([n], i) => (
                  <option value={i} key={n}>
                    {n}
                  </option>
                ))}
                <option value={-1} disabled>
                  自定义连接
                </option>
              </select>
            </label>
          )}
          <div className="two">
            <label>
              连接名称
              <input
                required
                maxLength={120}
                value={p.name}
                onChange={(e) => set({ ...p, name: e.target.value })}
              />
            </label>
            <label>
              协议
              <select
                value={p.protocol}
                disabled={!!p.id}
                onChange={(e) => set({ ...p, protocol: e.target.value })}
              >
                <option value="chat">Chat Completions</option>
                <option value="responses">OpenAI Responses</option>
                <option value="claude">Claude Messages</option>
                <option value="gemini">Gemini</option>
              </select>
            </label>
          </div>
          <label>
            API 基础地址
            <input
              required
              disabled={!!p.id}
              value={p.url}
              placeholder="https://…/v1"
              onChange={(e) => {
                set({ ...p, url: e.target.value });
                secret("");
              }}
            />
          </label>
          <label>
            模型 ID
            <input
              required
              value={p.model}
              placeholder="填写服务商提供的模型名称"
              onChange={(e) => set({ ...p, model: e.target.value })}
            />
          </label>
          <Catalog
            p={p}
            secret={key}
            onSelect={(model) => set({ ...p, model })}
          />
          <label>
            API 密钥
            <input
              type="password"
              autoComplete="off"
              value={key}
              disabled={clear}
              placeholder={p.id ? "留空沿用原密钥" : "本地模型可留空"}
              onChange={(e) => secret(e.target.value)}
            />
          </label>
          <div className="row">
            <label className="check">
              <input
                type="checkbox"
                checked={!!p.remember}
                disabled={clear}
                onChange={(e) =>
                  set({ ...p, remember: Number(e.target.checked) })
                }
              />
              在系统凭据库记住密钥
            </label>
            {p.id && (
              <label className="check">
                <input
                  type="checkbox"
                  checked={clear}
                  onChange={(e) => erase(e.target.checked)}
                />
                清除密钥
              </label>
            )}
          </div>
          <small>
            {p.id
              ? "更换地址或协议请另建连接。"
              : "仅将对话和本轮附件发送到选定的模型地址。"}{" "}
            未勾选时，密钥仅本次运行有效。
          </small>
          <div className="bar">
            {p.id && (
              <button
                type="button"
                className="danger"
                onClick={async () => {
                  if (await confirm("移除该连接和保存的密钥？")) {
                    await api("removeProfile", { id: p.id });
                    refresh();
                    edit(fresh());
                  }
                }}
              >
                <Trash2 />
                移除连接
              </button>
            )}
            <div className="grow" />
            <button disabled={busy} className="primary" type="submit">
              <Check />
              保存并使用
            </button>
          </div>
        </form>
      </div>
    </Modal>
  );
}
export function FolderEdit({
  folder,
  close,
  refresh,
}: Shared & { folder: FolderT }) {
  const [f, set] = useState(folder);
  return (
    <Modal
      title={
        (f.id ? "编辑" : "新建") + (f.kind === "project" ? "项目" : "分组")
      }
      close={close}
    >
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          await api("folder", f);
          refresh();
          close();
        }}
      >
        <label>
          名称
          <input
            autoFocus
            required
            value={f.name}
            onChange={(e) => set({ ...f, name: e.target.value })}
            maxLength={60}
          />
        </label>
        {f.kind === "project" && (
          <label>
            项目指令
            <textarea
              rows={5}
              value={f.instructions}
              maxLength={4000}
              onChange={(e) => set({ ...f, instructions: e.target.value })}
              placeholder="将随项目内每次请求一起发送"
            />
          </label>
        )}
        {f.kind === "project" && (
          <ProjectOptions f={f} set={set} refresh={refresh} />
        )}
        <div className="bar">
          {f.id && (
            <button
              type="button"
              className="danger"
              onClick={async () => {
                if (await confirm("解除归类并保留全部会话？")) {
                  await api("ungroup", f);
                  refresh();
                  close();
                }
              }}
            >
              解散并保留会话
            </button>
          )}
          <div className="grow" />
          <button type="submit" className="primary">
            保存
          </button>
        </div>
      </form>
    </Modal>
  );
}
export function ChatEdit({
  chat,
  meta,
  refresh,
  close,
  removed,
}: Shared & { chat: Chat; removed: () => void }) {
  const [name, set] = useState(chat.title),
    [folder, move] = useState(chat.folder || ""),
    [secondary, group] = useState(chat.secondary || "");
  return (
    <Modal title="管理会话" close={close}>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          await api("rename", { id: chat.id, name });
          await api("move", {
            id: chat.id,
            folder,
            secondary:
              meta.folders.find((f) => f.id === folder)?.kind === "project"
                ? secondary
                : "",
          });
          refresh();
          close();
        }}
      >
        <label>
          会话标题
          <input
            autoFocus
            required
            maxLength={100}
            value={name}
            onChange={(e) => set(e.target.value)}
          />
        </label>
        <label>
          所属项目或分组
          <select value={folder} onChange={(e) => move(e.target.value)}>
            <option value="">未分组</option>
            {meta.folders.map((f) => (
              <option value={f.id} key={f.id}>
                {f.name}
              </option>
            ))}
          </select>
        </label>
        {meta.folders.find((f) => f.id === folder)?.kind === "project" && (
          <label>
            同时加入分组
            <select value={secondary} onChange={(e) => group(e.target.value)}>
              <option value="">不加入分组</option>
              {meta.folders
                .filter((f) => f.kind === "group")
                .map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
            </select>
          </label>
        )}
        <div className="bar">
          <button
            type="button"
            className="danger"
            onClick={async () => {
              if (await confirm("永久删除新版中的这段会话和关联成果？")) {
                await api("deleteChat", chat);
                removed();
                refresh();
                close();
              }
            }}
          >
            删除会话
          </button>
          <button
            type="button"
            onClick={async () => {
              await api("pin", chat);
              refresh();
              close();
            }}
          >
            {chat.pinned ? "取消置顶" : "置顶会话"}
          </button>
          <div className="grow" />
          <button className="primary">保存</button>
        </div>
      </form>
    </Modal>
  );
}
export function Library({
  tick,
  refresh,
  info,
  attach,
}: Shared & { attach: (v: Attachment) => void }) {
  const [q, search] = useState(""),
    [doc, select] = useState<(Attachment & { id: string }) | null>(null),
    [busy, wait] = useState(false);
  const { rows, more, load } = useRows<Doc>("library", { q }, tick);
  return (
    <div className="page">
      <div className="toolbar">
        <Search />
        <input
          placeholder="搜索标题或正文"
          value={q}
          onChange={(e) => search(e.target.value)}
        />
        <div className="grow" />
        <label className="primary button">
          <Plus />
          {busy ? "正在提取…" : "导入资料"}
          <input
            hidden
            type="file"
            multiple
            disabled={busy}
            accept={docsAccept}
            onChange={async (e) => {
              const files = Array.from(e.target.files || []);
              e.target.value = "";
              wait(true);
              try {
                await track(
                  "批量导入 · " + files.length + " 份资料",
                  async (stopped) => {
                    let count = 0;
                    for (const f of files) {
                      if (stopped()) break;
                      const doc = await readFile(f);
                      if (stopped()) break;
                      await api("addDoc", doc);
                      count++;
                    }
                    info("已导入 " + count + " 份资料");
                  },
                  true,
                );
              } finally {
                wait(false);
                refresh();
              }
            }}
          />
        </label>
      </div>
      <div className="docgrid">
        {rows.map((d) => (
          <button
            key={d.id}
            onClick={async () =>
              select(
                (await api<(Attachment & { id: string })[]>("document", d))[0],
              )
            }
          >
            <FileText />
            <b>{d.name}</b>
            <span>{d.preview}</span>
            <small>
              {when(d.created)} · {d.length} 字
            </small>
          </button>
        ))}
      </div>
      {!rows.length && (
        <Empty
          icon={<Folder />}
          title={q ? "没有匹配的资料" : "资料库还是空的"}
          body="导入 Word、Excel、PPT、PDF、文本或 CSV，在对话中引用正文。"
        />
      )}
      {more && <button onClick={load}>加载更多</button>}
      {doc && (
        <Modal title="资料预览" close={() => select(null)} wide>
          <input
            value={doc.name}
            onChange={(e) => select({ ...doc, name: e.target.value })}
          />
          <pre className="preview">{doc.text}</pre>
          <div className="bar">
            <button
              className="danger"
              onClick={async () => {
                if (await confirm("从资料库删除这份资料？")) {
                  await api("deleteDoc", { id: doc.id });
                  refresh();
                  select(null);
                }
              }}
            >
              删除
            </button>
            <button
              onClick={async () => {
                await api("renameDoc", { id: doc.id, name: doc.name });
                refresh();
                select(null);
              }}
            >
              保存名称
            </button>
            <div className="grow" />
            <button
              className="primary"
              onClick={() => {
                attach({ name: doc.name, text: doc.text });
                select(null);
              }}
            >
              <Paperclip />
              引用到对话
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
export function Empty({
  title,
  body,
  icon,
}: {
  title: string;
  body: string;
  icon: ReactNode;
}) {
  return (
    <div className="empty">
      {icon}
      <h3>{title}</h3>
      <p>{body}</p>
    </div>
  );
}
export function Tasks({
  artifacts,
  meta,
  open,
  tick,
  show,
  start,
  refresh,
  info,
}: Shared & {
  start: () => void;
  artifacts: boolean;
  show: (id: number) => void;
}) {
  const [q, search] = useState(""),
    [id, filter] = useState("");
  const [kind, type] = useState(""),
    [category, categorize] = useState(""),
    [project, group] = useState(""),
    [trash, bin] = useState(false),
    [selected, pick] = useState<number[]>([]),
    [batch, manage] = useState(false),
    [categories, folders] = useState<string[]>([]),
    [from, since] = useState(""),
    [to, until] = useState(""),
    [model, byModel] = useState(""),
    [chat, byChat] = useState(""),
    [chats, options] = useState<Chat[]>([]);
  useEffect(() => {
    if (artifacts) {
      void api<{ category: string }[]>("categories").then((a) =>
        folders(a.map((v) => v.category)),
      );
      void api<Chat[]>("choices").then(options);
    }
  }, [tick]);
  useEffect(
    () => pick([]),
    [kind, category, project, trash, q, from, to, model, chat],
  );
  const { rows, more, load } = useRows<Task>(
    artifacts ? "artifacts" : "tasks",
    {
      q,
      id,
      kind,
      category,
      project,
      trash,
      model,
      chat,
      from: from ? +new Date(from + "T00:00") : undefined,
      to: to ? +new Date(to + "T23:59:59.999") + 1 : undefined,
    },
    tick,
  );
  return (
    <div className="page">
      <div className="toolbar">
        <Search />
        <input
          value={q}
          onChange={(e) => search(e.target.value)}
          placeholder="搜索会话、模型或成果名称"
        />
        <select value={kind} onChange={(e) => type(e.target.value)}>
          <option value="">所有类型</option>
          {artifacts ? (
            <>
              <option value="favorites">我的收藏</option>
              <option value="snippet">代码片段</option>
            </>
          ) : (
            <>
              <option value="special">隐藏普通对话</option>
              <option value="scheduled">定时任务</option>
            </>
          )}
          <option value="docs">文档</option>
          {Object.entries(toolLabels)
            .filter(([k]) => k !== "voice")
            .map(([k, s]) => (
              <option key={k} value={k}>
                {s}
              </option>
            ))}
        </select>
        {artifacts ? (
          <>
            <button
              onClick={() => {
                manage(!batch);
                pick([]);
              }}
            >
              {batch ? "结束管理" : "批量管理"}
            </button>
            <button onClick={() => bin(!trash)}>
              {trash ? "返回成果" : "回收站"}
            </button>
          </>
        ) : (
          <button className="primary" onClick={start}>
            新建任务
          </button>
        )}
        <div className="grow" />
        {!artifacts && (
          <select value={id} onChange={(e) => filter(e.target.value)}>
            <option value="">全部状态</option>
            {Object.entries(labels).map(([v, n]) => (
              <option value={v} key={v}>
                {n}
              </option>
            ))}
          </select>
        )}
      </div>
      {!artifacts && <Activity />}
      {artifacts && (
        <details className="filters">
          <summary>筛选 · 文件夹、项目、会话、模型和日期</summary>
          <div className="metrics">
            <select
              value={category}
              onChange={(e) => categorize(e.target.value)}
            >
              <option value="">所有文件夹</option>
              {categories.map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
            <select value={project} onChange={(e) => group(e.target.value)}>
              <option value="">所有项目</option>
              {meta.folders.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </select>
            <select value={chat} onChange={(e) => byChat(e.target.value)}>
              <option value="">所有会话</option>
              {chats.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.title}
                </option>
              ))}
            </select>
            <input
              placeholder="模型 ID"
              value={model}
              onChange={(e) => byModel(e.target.value)}
            />
            <input
              type="date"
              aria-label="起始日期"
              value={from}
              onChange={(e) => since(e.target.value)}
            />
            <input
              type="date"
              aria-label="结束日期"
              value={to}
              onChange={(e) => until(e.target.value)}
            />
          </div>
        </details>
      )}
      {artifacts && batch && (
        <Organize
          rows={rows}
          ids={selected}
          select={pick}
          refresh={refresh}
          trash={trash}
          info={info}
        />
      )}
      {!rows.length && (
        <Empty
          icon={<Bookmark />}
          title={
            q || id ? "没有匹配的结果" : artifacts ? "还没有成果" : "还没有任务"
          }
          body={
            artifacts
              ? "生成的文档和收藏的回复会显示在这里。"
              : "发起对话后，在这里查看进度、耗时和模型用量。"
          }
        />
      )}
      {rows.map((t) => (
        <div className="task" key={t.id}>
          {batch && (
            <input
              type="checkbox"
              checked={selected.includes(t.id)}
              onChange={(e) =>
                pick(
                  e.target.checked
                    ? [...selected, t.id]
                    : selected.filter((k) => k !== t.id),
                )
              }
            />
          )}
          <div className="badge">
            {t.favorite ? <Bookmark /> : <FileText />}
          </div>
          <button
            className="taskbody"
            onClick={() => (artifacts ? show(t.id) : open(t.chat))}
          >
            <b>{t.title}</b>
            <span>{t.preview || t.notice || "正在等待回复…"}</span>
            <small>
              {when(t.created)} · {t.category ? t.category + " · " : ""}
              {t.tool
                ? t.tool === "snippet"
                  ? "代码片段"
                  : toolLabels[t.tool]
                : t.workflow == null
                  ? "对话"
                  : workflows[t.workflow]}{" "}
              · {t.model}
              {t.elapsed != null
                ? " · " + (t.elapsed / 1000).toFixed(1) + " 秒"
                : ""}
              {t.input != null
                ? " · " + (t.input + (t.output || 0)) + " tokens"
                : ""}
            </small>
          </button>
          <span className={"status " + t.state}>
            {t.state === "running" && meta.paused.includes(t.chat)
              ? "已暂停"
              : labels[t.state]}
          </span>
          {!artifacts && t.state === "running" && (
            <>
              <button
                onClick={() =>
                  api(meta.paused.includes(t.chat) ? "resume" : "pause", {
                    id: t.chat,
                  })
                }
              >
                {meta.paused.includes(t.chat) ? "继续" : "暂停"}
              </button>
              <button onClick={() => api("stop", { id: t.chat })}>停止</button>
            </>
          )}
          {!artifacts && (t.state === "failed" || t.state === "stopped") && (
            <button
              onClick={async () => {
                if (t.job) {
                  if (await confirm("使用当前计划重新执行一次？"))
                    open(
                      (await api<{ id: string }>("runJob", { id: t.job })).id,
                    );
                  return;
                }
                if (t.tool) {
                  open(t.chat);
                  info("请在原会话重新选择工具并核对附件");
                  return;
                }
                if (await confirm("使用当前会话模型重试原请求，包括附件？")) {
                  await api("retry", { mid: t.id });
                  open(t.chat);
                }
              }}
            >
              重试
            </button>
          )}
          <button title="打开会话" onClick={() => open(t.chat)}>
            <ArrowUpRight />
          </button>
        </div>
      ))}
      {more && <button onClick={load}>加载更多</button>}
    </div>
  );
}
type Revision = { revision: number; body: string; created: number };
export function Result({
  mid,
  tick,
  refresh,
  info,
  close,
  open,
}: Shared & { mid: number }) {
  const [request, ask] = useState(""),
    [expanded, expand] = useState(false),
    [ai, modify] = useState(false);
  const [msg, set] = useState<Task>(),
    [versions, history] = useState<Revision[]>([]),
    [index, select] = useState(0);
  const [edit, editing] = useState(false),
    [draft, write] = useState(""),
    [ext, format] = useState("md"),
    [busy, wait] = useState(false);
  useEffect(() => {
    void Promise.all([
      api<Task[]>("result", { mid }),
      api<Revision[]>("versions", { mid }),
    ]).then(([[v], items]) => {
      set(v);
      history(items);
      select(0);
      if (v)
        format(
          v.original && !items.length
            ? "original"
            : formats[v.workflow ?? 0] || "md",
        );
    });
  }, [mid, tick]);
  if (!msg) return null;
  const body = versions[index]?.body ?? msg.body;
  const title =
    msg.title ||
    body
      .split("\n")[0]
      .replace(/^#+\s*/, "")
      .slice(0, 45) ||
    "工作文档";
  if (msg.tool === "snippet") {
    const perform = async (fn: () => Promise<void>) => {
      wait(true);
      try {
        await fn();
      } catch (e) {
        info(String(e));
      } finally {
        wait(false);
      }
    };
    return (
      <Modal title={title} close={close} wide>
        <div className="bar wrap">
          <small>
            {msg.filename} · {body.length.toLocaleString()} 字符
          </small>
          <div className="grow" />
          <button disabled={busy} onClick={() => open(msg.chat)}>
            打开会话
          </button>
          <button
            disabled={busy}
            onClick={() =>
              void perform(async () => {
                await api("bookmark", { mid });
                refresh();
              })
            }
          >
            {msg.favorite ? "取消收藏" : "收藏片段"}
          </button>
          <button
            disabled={busy}
            onClick={() =>
              void perform(async () => {
                await copy(body);
                info("已复制代码");
              })
            }
          >
            复制代码
          </button>
          <button
            disabled={busy}
            className="primary"
            onClick={() =>
              void perform(async () => {
                if (await (await import("./export")).save(body, "txt", title))
                  info("已保存为纯文本");
              })
            }
          >
            导出 TXT
          </button>
        </div>
        <pre className="snippetText">
          <code>{body}</code>
        </pre>
      </Modal>
    );
  }
  async function save(openFile = false) {
    wait(true);
    try {
      if (ext === "original" && msg?.original) {
        const encoded = await api<string>("original", { mid });
        if (openFile) {
          if (
            await confirm("使用系统默认软件打开原件副本？请确认文件来源可信。")
          )
            await api("openDocument", {
              encoded,
              ext: msg.original.split(".").pop()?.toLowerCase(),
            });
          return;
        }
        if (
          await api<boolean>("export", {
            name: msg.original.replace(/\.[^.]+$/, ""),
            ext: msg.original.split(".").pop()?.toLowerCase(),
            encoded,
          })
        )
          info("原件已导出");
        return;
      }
      if (await (await import("./export")).save(body, ext, title, openFile))
        info("文件已导出");
    } finally {
      wait(false);
    }
  }
  return (
    <Modal title={msg.title || "查看成果"} close={close} wide>
      <div className={expanded ? "extended" : ""}>
        <div className="bar noPrint wrap">
          <button onClick={() => expand(!expanded)}>
            {expanded ? "收起" : "展开阅读"}
          </button>
          {!edit && <button onClick={() => modify(!ai)}>AI 修改</button>}
          {index > 0 && (
            <button
              onClick={async () => {
                await api("revise", { mid, body });
                refresh();
                info("已恢复为新版本");
              }}
            >
              恢复此版本
            </button>
          )}
          {msg.original && (
            <button onClick={() => format("original")}>查看原件</button>
          )}
          {expanded && <button onClick={close}>关闭</button>}
        </div>
        {ai && (
          <div className="bar noPrint">
            <input
              value={request}
              onChange={(e) => ask(e.target.value)}
              placeholder="输入修改要求，例如精简第二段并保留数字"
            />
            <button
              disabled={!request.trim()}
              onClick={async () => {
                const [c] = await api<Chat[]>("chat", { id: msg.chat });
                if (!c?.profile)
                  throw Error("先在原会话选择模型并完成一次对话");
                if (
                  await confirm(
                    "将当前版本正文和修改要求发送到原会话模型？完成后会自动保存为新版本。",
                  )
                ) {
                  await api("send", {
                    id: msg.chat,
                    profile: c.profile,
                    revision: mid,
                    body: "修改要求：" + request,
                    files: [{ name: "待修改正文", text: body }],
                    workflow: msg.workflow,
                  });
                  close();
                  open(msg.chat);
                }
              }}
            >
              发送修改
            </button>
          </div>
        )}
        <div className="bar noPrint">
          {versions.length > 0 && (
            <select
              value={index}
              onChange={(e) => select(+e.target.value)}
              disabled={edit}
            >
              {versions.map((v, i) => (
                <option value={i} key={v.revision}>
                  V{v.revision} · {when(v.created)}
                </option>
              ))}
            </select>
          )}
          <button
            onClick={() => {
              close();
              open(msg.chat);
            }}
          >
            回到会话
          </button>
          <div className="grow" />
          {!edit && (
            <button
              onClick={() => {
                write(body);
                editing(true);
              }}
            >
              <Pencil />
              编辑正文
            </button>
          )}
        </div>
        {edit ? (
          <textarea
            className="editor"
            value={draft}
            onChange={(e) => write(e.target.value)}
            onKeyDown={async (e) => {
              if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
                e.preventDefault();
                await api("revise", { mid, body: draft });
                editing(false);
                refresh();
              }
            }}
          />
        ) : (
          <div className="preview print">
            <ResultPreview msg={msg} body={body} ext={ext} />
          </div>
        )}
        {edit ? (
          <div className="bar">
            <div className="grow" />
            <button onClick={() => editing(false)}>取消</button>
            <button
              className="primary"
              onClick={async () => {
                await api("revise", { mid, body: draft });
                editing(false);
                refresh();
              }}
            >
              保存为新版本
            </button>
          </div>
        ) : (
          <div className="bar noPrint">
            <button
              onClick={async () => {
                await api("addDoc", { name: title + ".md", text: body });
                info("已存入资料库");
                refresh();
              }}
            >
              存入资料库
            </button>
            <div className="grow" />
            <select value={ext} onChange={(e) => format(e.target.value)}>
              {msg.original && <option value="original">原件</option>}
              {["md", "txt", "docx", "xlsx", "pptx", "csv", "pdf"].map((e) => (
                <option key={e} value={e}>
                  {e.toUpperCase()}
                </option>
              ))}
            </select>
            {ext === "pdf" && (
              <button disabled={busy} onClick={() => window.print()}>
                系统打印
              </button>
            )}
            <>
              <button
                disabled={busy}
                onClick={() =>
                  void track("打开文档 · " + title, () => save(true))
                }
              >
                打开副本
              </button>
            </>
            <button
              className="primary"
              disabled={busy}
              onClick={() => void track("导出 · " + title, () => save())}
            >
              <Download />
              导出
            </button>
          </div>
        )}
      </div>
    </Modal>
  );
}
function localDate(at: number) {
  return new Date(at - new Date(at).getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);
}
export function Jobs({
  meta,
  refresh,
  open,
  info,
  tick,
  initial,
  consumed,
  saved,
}: Shared & { initial: Job | null; consumed: () => void; saved: () => void }) {
  const [fromChat, from] = useState(!!initial);
  useEffect(() => {
    consumed();
  }, []);
  const [history, runs] = useState(false),
    [batch, manage] = useState(false),
    [selected, pick] = useState<string[]>([]);
  const [editing, edit] = useState<Job | null>(initial);
  const add = () => {
    if (!meta.profiles.length) {
      info("请先在模型中心添加连接");
      return;
    }
    edit({
      id: "",
      name: "",
      at: Date.now() + 3600000,
      prompt: "",
      repeat: "daily",
      profile: meta.profiles[0].id,
      workflow: null,
      last_chat: "",
      enabled: 1,
    });
  };
  const j = editing;
  return (
    <div className="page">
      <div className="toolbar">
        <small>应用运行时按本机时间执行，错过的计划仅补跑一次。</small>
        <div className="grow" />
        <button className="primary" onClick={add}>
          <Plus />
          新建计划
        </button>
        <button onClick={() => runs(true)}>运行记录</button>
        <button
          onClick={() => {
            manage(!batch);
            pick([]);
          }}
        >
          {batch ? "完成" : "批量管理"}
        </button>
      </div>
      {history && (
        <Runs meta={meta} tick={tick} close={() => runs(false)} open={open} />
      )}
      {batch && (
        <PlanBatch
          info={info}
          selected={selected}
          set={pick}
          refresh={refresh}
        />
      )}
      {!meta.jobs.length && (
        <Empty
          title="安排一项定时任务"
          body="指定模型和任务要求，运行结果会保存到新的会话。"
          icon={<Play />}
        />
      )}
      {meta.jobs.map((t) => (
        <div className="task" key={t.id}>
          {batch && (
            <input
              type="checkbox"
              checked={selected.includes(t.id)}
              onChange={(e) =>
                pick(
                  e.target.checked
                    ? [...selected, t.id]
                    : selected.filter((x) => x !== t.id),
                )
              }
            />
          )}
          <button className="taskbody" onClick={() => edit(t)}>
            <b>{t.name}</b>
            <span>{t.prompt}</span>
            <small>
              {t.repeat === "interval"
                ? "每 " + t.minutes + " 分钟"
                : repeats[t.repeat]}{" "}
              · {when(t.at)} ·{" "}
              {t.enabled
                ? "已启用"
                : t.at <= Date.now()
                  ? "待重新设置"
                  : "已暂停"}
            </small>
          </button>
          {t.last_chat && (
            <button onClick={() => open(t.last_chat)}>上次结果</button>
          )}
          <button
            title="立即运行"
            onClick={async () => {
              if (
                (t.tool === "search" || t.prompt.includes("qt.gtimg.cn")) &&
                !(await confirm(
                  "确认本次访问行情服务，或按计划将任务要求和引用资料发送给搜索服务？",
                ))
              )
                return;
              const r = await api<{ id: string }>("runJob", { id: t.id });
              open(r.id);
            }}
          >
            <Play />
          </button>
          {t.at > Date.now() && (
            <button
              title={t.enabled ? "暂停" : "恢复"}
              onClick={async () => {
                await api("toggleJob", { id: t.id });
                refresh();
              }}
            >
              {t.enabled ? <Pause /> : <Check />}
            </button>
          )}
          <button title="编辑计划" onClick={() => edit(t)}>
            <Pencil />
          </button>
          <button
            title="删除计划"
            onClick={async () => {
              if (await confirm("删除计划并保留历史会话？")) {
                try {
                  await api("deleteJob", { id: t.id });
                } catch (e) {
                  info(String(e));
                  return;
                }
                refresh();
              }
            }}
          >
            <Trash2 />
          </button>
        </div>
      ))}
      {j && (
        <Modal
          title={j.id ? "编辑计划" : "新建计划"}
          close={() => {
            edit(null);
            from(false);
          }}
        >
          <form
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                e.currentTarget.requestSubmit();
              }
            }}
            onSubmit={async (e) => {
              e.preventDefault();
              await api("job", j);
              if (fromChat) {
                saved();
                from(false);
              }
              edit(null);
              refresh();
            }}
          >
            <label>
              任务名称
              <input
                required
                value={j.name}
                onChange={(e) => edit({ ...j, name: e.target.value })}
              />
            </label>
            <label>
              任务要求
              <textarea
                required
                rows={4}
                value={j.prompt}
                onChange={(e) => edit({ ...j, prompt: e.target.value })}
              />
            </label>
            <div className="two">
              <label>
                模型连接
                <select
                  value={j.profile}
                  onChange={(e) => edit({ ...j, profile: e.target.value })}
                >
                  {!meta.profiles.some((p) => p.id === j.profile) && (
                    <option value="">请选择有效连接</option>
                  )}
                  {meta.profiles.map((p) => (
                    <option value={p.id} key={p.id}>
                      {p.name} · {p.model}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                生成类型
                <select
                  value={j.workflow ?? ""}
                  onChange={(e) =>
                    edit({
                      ...j,
                      workflow: e.target.value === "" ? null : +e.target.value,
                    })
                  }
                >
                  <option value="">对话</option>
                  {workflows.map((w, i) => (
                    <option key={i} value={i}>
                      {w}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="two">
              <label>
                首次执行
                <input
                  required
                  type="datetime-local"
                  value={j.at ? localDate(j.at) : ""}
                  onChange={(e) =>
                    edit({ ...j, at: new Date(e.target.value).getTime() })
                  }
                />
              </label>
              <label>
                重复周期
                <select
                  value={j.repeat}
                  onChange={(e) => edit({ ...j, repeat: e.target.value })}
                >
                  {Object.entries(repeats).map(([v, n]) => (
                    <option value={v} key={v}>
                      {n}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <Dest j={j} edit={edit} />
            <small>
              保存后将自动向绑定模型发送任务，可能产生 API
              费用。每次使用独立会话。
            </small>
            <button className="primary">保存并启用</button>
          </form>
        </Modal>
      )}
    </div>
  );
}
