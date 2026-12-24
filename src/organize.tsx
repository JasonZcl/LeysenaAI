import { useState, useEffect } from "react";
import { confirm } from "./dialogs";
import { displayProjectPath } from "./project-progress";
import {
  api,
  when,
  labels,
  type Job,
  type Meta,
  type Task,
  type Folder,
  type Chat,
  type Doc,
  formats,
} from "./core";
import { track } from "./activity";
import { Modal } from "./views";
type Run = {
  mid: number | null;
  id: number;
  job: string;
  title: string;
  started: number;
  elapsed: number | null;
  chat: string;
  state: string;
  detail: string;
};
export function Docs({
  value,
  change,
  max,
}: {
  value?: string;
  change: (s: string) => void;
  max: number;
}) {
  const [docs, set] = useState<Doc[]>([]),
    [q, search] = useState("");
  const selected = JSON.parse(value || "[]") as string[];
  useEffect(() => {
    void api<Doc[]>("docChoices").then(set);
  }, []);
  return (
    <details>
      <summary>
        引用资料 · 已选择 {selected.length} / {max}
      </summary>
      <input
        value={q}
        onChange={(e) => search(e.target.value)}
        placeholder="查找资料"
      />
      <div className="filelist">
        {docs
          .filter((d) => d.name.includes(q))
          .map((d) => (
            <label key={d.id} className="check">
              <input
                type="checkbox"
                disabled={!selected.includes(d.id) && selected.length >= max}
                checked={selected.includes(d.id)}
                onChange={(e) =>
                  change(
                    JSON.stringify(
                      e.target.checked
                        ? [...selected, d.id]
                        : selected.filter((k) => k !== d.id),
                    ),
                  )
                }
              />
              {d.name}
            </label>
          ))}
        {!docs.length && <small>请先在资料库添加文件</small>}
      </div>
      <button type="button" onClick={() => change("[]")}>
        清空选择
      </button>
    </details>
  );
}
export function ProjectOptions({
  f,
  set,
  refresh,
}: {
  f: Folder;
  set: (f: Folder) => void;
  refresh: () => void;
}) {
  async function bind(clear = false) {
    const root = await api<string | null>("bind", { id: f.id, clear });
    if (root !== null) {
      set({ ...f, root });
      refresh();
    }
  }
  return (
    <>
      <Docs value={f.docs} change={(docs) => set({ ...f, docs })} max={100} />
      <label className="check">
        <input
          type="checkbox"
          checked={!!f.recent}
          onChange={(e) => set({ ...f, recent: Number(e.target.checked) })}
        />
        参考同项目最近对话的摘录
      </label>
      <small>项目指令与共享资料会随项目对话发送。每次最多参考 4 份资料。</small>
      {f.id ? (
        <>
          <div className="row">
            <button
              type="button"
              className="outline"
              onClick={() => void bind()}
            >
              {f.root ? "重新绑定" : "绑定代码目录"}
            </button>
            {f.root && (
              <button type="button" onClick={() => void bind(true)}>
                解除绑定
              </button>
            )}
          </div>
          <small className="path">
            {f.root ? displayProjectPath(f.root) : "尚未绑定本机代码目录"} ·
            目录选择立即生效
          </small>
        </>
      ) : (
        <small>项目保存后可绑定本机代码目录。</small>
      )}
    </>
  );
}
export function Dest({ j, edit }: { j: Job; edit: (j: Job) => void }) {
  const [choices, set] = useState<Chat[]>([]),
    [q, search] = useState("");
  useEffect(() => {
    const t = setTimeout(
      () => void api<Chat[]>("choices", { q }).then(set),
      120,
    );
    return () => clearTimeout(t);
  }, [q]);
  function offset(n: number) {
    const d = new Date(),
      time = new Date(j.at || Date.now());
    d.setDate(d.getDate() + n);
    d.setHours(time.getHours(), time.getMinutes(), 0, 0);
    edit({ ...j, at: +d });
  }
  return (
    <>
      <div className="row">
        {["今天", "明天", "下周一"].map((k, i) => (
          <button
            key={k}
            type="button"
            onClick={() => offset(i === 2 ? 8 - (new Date().getDay() || 7) : i)}
          >
            {k}
          </button>
        ))}
        {j.repeat === "interval" && (
          <label>
            间隔分钟
            <input
              className="short"
              required
              type="number"
              min="1"
              max="525600"
              value={j.minutes ?? 5}
              onChange={(e) => edit({ ...j, minutes: +e.target.value })}
            />
          </label>
        )}
      </div>
      <Docs max={4} value={j.docs} change={(docs) => edit({ ...j, docs })} />
      <div className="two">
        <label>
          筛选接收会话
          <input
            placeholder="搜索会话、项目或分组"
            value={q}
            onChange={(e) => search(e.target.value)}
          />
        </label>
        <label>
          接收结果
          <select
            value={j.delivery || ""}
            onChange={(e) => edit({ ...j, delivery: e.target.value })}
          >
            <option value="">仅保留独立会话</option>
            {j.delivery && !choices.some((x) => x.id === j.delivery) && (
              <option value={j.delivery}>此前选择的会话</option>
            )}
            {choices.map((c) => (
              <option key={c.id} value={c.id}>
                {c.title}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label className="check">
        <input
          type="checkbox"
          checked={j.tool === "search"}
          onChange={(e) =>
            edit({ ...j, tool: e.target.checked ? "search" : "" })
          }
        />
        每次运行允许此模型使用联网搜索
      </label>
      <small>
        下次运行 · {j.at ? new Date(j.at).toLocaleString() : "请选择时间"} ·
        仅向接收会话投递完成结果。
      </small>
    </>
  );
}
export function Runs({
  meta,
  tick,
  refresh,
  close,
  open,
}: {
  meta: Meta;
  tick: number;
  refresh: () => void;
  close: () => void;
  open: (id: string) => void;
}) {
  const [rows, set] = useState<Run[]>([]),
    [id, job] = useState(""),
    [state, filter] = useState("");
  useEffect(() => {
    void api<Run[]>("runs", { id, paused: meta.paused }).then(set);
  }, [id, tick]);
  return (
    <Modal title="运行记录" close={close} wide>
      <div className="two">
        <select value={id} onChange={(e) => job(e.target.value)}>
          <option value="">全部计划</option>
          {meta.jobs.map((j) => (
            <option key={j.id} value={j.id}>
              {j.name}
            </option>
          ))}
        </select>
        <select value={state} onChange={(e) => filter(e.target.value)}>
          <option value="">所有状态</option>
          {Object.entries(labels).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
      </div>
      {rows
        .filter((r) => !state || r.state === state)
        .map((r) => (
          <div key={r.id} className="task">
            <div className="taskbody">
              <b>{r.title}</b>
              <small>
                {when(r.started)} · {labels[r.state]}{" "}
                {r.elapsed != null ? (r.elapsed / 1000).toFixed(1) + " 秒" : ""}{" "}
                {r.detail}
              </small>
            </div>
            {r.chat && (
              <button
                onClick={() => {
                  close();
                  open(r.chat);
                }}
              >
                查看结果
              </button>
            )}
            {r.state !== "running" && r.state !== "paused" && (
              <button
                onClick={async () => {
                  if (
                    !(await confirm(
                      "移除这次运行记录？计划、对话和成果会保留。",
                      {
                        title: "移除运行记录",
                        confirmLabel: "移除记录",
                        tone: "danger",
                      },
                    ))
                  )
                    return;
                  await api("removeRun", {
                    id: r.job,
                    run: r.id,
                    mid: r.mid,
                    started: r.started,
                  });
                  refresh();
                }}
              >
                移除记录
              </button>
            )}
          </div>
        ))}
      {!rows.length && <p>暂无运行记录</p>}
    </Modal>
  );
}
export function PlanBatch({
  info,
  selected,
  set,
  refresh,
}: {
  info: (msg: string) => void;
  selected: string[];
  set: (a: string[]) => void;
  refresh: () => void;
}) {
  return (
    <div className="bar">
      <small>已选 {selected.length} 项</small>
      {[
        ["pause", "暂停"],
        ["resume", "启用"],
        ["remove", "删除"],
      ].map(([mode, title]) => (
        <button
          key={mode}
          disabled={!selected.length}
          onClick={async () => {
            if (
              mode !== "pause" &&
              !(await confirm(
                "确定" +
                  title +
                  "所选 " +
                  selected.length +
                  " 项计划？" +
                  (mode === "resume"
                    ? "过期单次计划将跳过，周期计划从下一次开始。启用后可能产生费用。"
                    : "保留已有运行记录。"),
              ))
            )
              return;
            try {
              const { skipped } = await api<{ skipped: string[] }>("jobBatch", {
                ids: selected,
                mode,
              });
              if (skipped.length)
                info(
                  "跳过 " +
                    skipped.length +
                    " 个过期单次计划，请重新设置时间。",
                );
            } catch (e) {
              info(String(e));
              return;
            }
            set([]);
            refresh();
          }}
        >
          {title}
        </button>
      ))}
    </div>
  );
}
export const unfiledCategory = "\u0000";

export function ArtifactFolders({
  categories,
  current,
  changed,
  close,
  info,
}: {
  categories: string[];
  current: string;
  changed: (previous: string, next: string) => void;
  close: () => void;
  info: (s: string) => void;
}) {
  const initial = categories.includes(current) ? current : "";
  const [selected, select] = useState(initial),
    [name, setName] = useState(initial),
    [busy, wait] = useState(false);
  async function save(remove = false) {
    wait(true);
    try {
      if (
        remove &&
        !(await confirm(
          `删除文件夹「${selected}」？其中的成果和代码片段（包括回收站内的项目）会移回未分类。成果内容和历史版本会保留。`,
          { title: "删除文件夹", confirmLabel: "删除文件夹", tone: "danger" },
        ))
      )
        return;
      await api("artifactFolder", {
        action: remove ? "delete" : selected ? "rename" : "create",
        previous: selected,
        name: name.trim(),
      });
      changed(selected, remove ? unfiledCategory : name.trim());
      info(
        remove
          ? "文件夹已删除，成果已移回未分类"
          : selected
            ? "文件夹已重命名"
            : "已创建文件夹",
      );
      close();
    } catch (e) {
      info(String(e));
    } finally {
      wait(false);
    }
  }
  return (
    <Modal title="管理成果文件夹" close={close}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <label>
          选择文件夹
          <select
            aria-label="管理成果文件夹"
            value={selected}
            disabled={busy}
            onChange={(e) => {
              select(e.target.value);
              setName(e.target.value);
            }}
          >
            <option value="">新建文件夹</option>
            {categories.map((category) => (
              <option key={category}>{category}</option>
            ))}
          </select>
        </label>
        <label>
          {selected ? "新的文件夹名称" : "文件夹名称"}
          <input
            value={name}
            maxLength={100}
            disabled={busy}
            onChange={(e) => setName(e.target.value)}
            autoFocus
          />
        </label>
        <p className="muted">
          文件夹可以暂时为空。重命名会同步更新其中的成果和代码片段。
        </p>
        <div className="bar">
          {selected && (
            <button
              type="button"
              className="danger"
              disabled={busy}
              onClick={() => void save(true)}
            >
              删除文件夹
            </button>
          )}
          <div className="grow" />
          <button
            type="submit"
            className="primary"
            disabled={busy || !name.trim()}
          >
            {busy ? "正在保存…" : selected ? "保存名称" : "创建文件夹"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function Organize({
  rows,
  ids,
  select,
  refresh,
  trash,
  info,
  categories,
}: {
  rows: Task[];
  ids: number[];
  select: (v: number[]) => void;
  refresh: () => void;
  trash: boolean;
  info: (s: string) => void;
  categories: string[];
}) {
  const [value, set] = useState(""),
    [busy, wait] = useState(false);
  async function apply(attrs: object) {
    await api("organize", { ids, ...attrs });
    refresh();
    select([]);
    set("");
  }
  async function download() {
    wait(true);
    try {
      await track(
        "批量导出成果",
        async (stopped) => {
          const encoded = await bundle(ids, rows, stopped, confirm);
          if (!encoded) return null;
          if (
            await api<boolean>("export", {
              name: "LeysenaAI 成果",
              ext: "zip",
              encoded,
            })
          )
            info("已导出所选成果");
          else return null;
        },
        true,
      );
    } catch (e) {
      info(String(e));
    } finally {
      wait(false);
    }
  }
  return (
    <div className="bar wrap">
      <button onClick={() => select(ids.length ? [] : rows.map((x) => x.id))}>
        {ids.length ? "取消选择 · " + ids.length : "全选已加载项"}
      </button>
      <input
        style={{ width: 145 }}
        maxLength={100}
        value={value}
        onChange={(e) => set(e.target.value)}
        placeholder="名称或文件夹"
        list="artifact-folder-options"
      />
      <datalist id="artifact-folder-options">
        {categories.map((category) => (
          <option key={category} value={category} />
        ))}
      </datalist>
      <button
        disabled={!ids.length}
        onClick={() => apply({ category: value.trim() })}
      >
        移动到文件夹
      </button>
      <button
        disabled={!ids.length || !value.trim()}
        onClick={async () => {
          for (const [i, mid] of ids.entries())
            await api("organize", {
              ids: [mid],
              title: value.trim() + (ids.length > 1 ? " " + (i + 1) : ""),
            });
          select([]);
          refresh();
        }}
      >
        重命名
      </button>
      <button disabled={busy || !ids.length} onClick={download}>
        {busy ? "正在打包…" : "批量导出"}
      </button>
      <button disabled={!ids.length} onClick={() => apply({ trashed: !trash })}>
        {trash ? "恢复" : "移到回收站"}
      </button>
    </div>
  );
}

export async function bundle(
  ids: number[],
  rows: Task[],
  stopped: () => boolean,
  approve: (message: string) => Promise<boolean>,
) {
  const { default: Zip } = await import("jszip");
  const zip = new Zip();
  let allowed = false;
  for (const mid of ids) {
    if (stopped()) return null;
    const [task] = await api<Task[]>("result", { mid });
    const [edit] = await api<{ body: string }[]>("versions", { mid });
    const name =
      (task.title || rows.find((x) => x.id === mid)?.title || "成果")
        .replace(/[\\/:*?"<>|]/g, "_")
        .slice(0, 60) +
      "-" +
      mid;
    if (task.tool === "compute" || task.tool === "auto") {
      const [media] = await api<{ downloads: string; profile: string }[]>(
        "media",
        { mid },
      );
      const files = JSON.parse(media?.downloads || "[]") as {
        name: string;
        id?: string;
        container: string;
        file: string;
        cached?: boolean;
        origin?: string;
      }[];
      if (!allowed && files.some((f) => !f.cached)) {
        allowed = await approve(
          "所选成果含分析文件，允许向各文件的原始服务请求本地未缓存的文件并加入 ZIP？",
        );
        if (!allowed) return null;
      }
      for (const [i, f] of files.entries()) {
        if (stopped()) return null;
        const bytes = await api<string>("download", {
          id: media.profile,
          ...f,
        });
        const base = (f.name || "文件")
          .split(/[\\/]/)
          .pop()!
          .replace(/[\u0000-\u001f:*?"<>|]/g, "_")
          .slice(-140);
        zip.file(name + "/" + (i + 1) + "-" + base, bytes, { base64: true });
      }
    }
    if (task.tool === "snippet") {
      const suffix =
        task.filename?.match(/\.([a-z0-9]+(?:\.txt)?)$/i)?.[1] || "txt";
      zip.file(name + "." + suffix, edit?.body ?? task.body);
    } else if (task.tool === "image") {
      const [row] = await api<{ media: string }[]>("media", { mid });
      for (const [i, img] of JSON.parse(row.media).entries())
        zip.file(
          name + "-" + (i + 1) + "." + img.name.split(".").pop(),
          img.data,
          {
            base64: true,
          },
        );
    } else if (task.original && !edit) {
      zip.file(
        name + "." + task.original.split(".").pop(),
        await api<string>("original", { mid }),
        { base64: true },
      );
    } else {
      const ext = formats[task.workflow ?? 0];
      const format = ext || "md";
      zip.file(
        name + "." + format,
        await (
          await import("./export")
        ).encode(edit?.body || task.body, format),
      );
    }
  }
  if (stopped()) return null;
  const encoded = await zip.generateAsync({ type: "base64" });
  if (stopped()) return null;
  return encoded;
}
