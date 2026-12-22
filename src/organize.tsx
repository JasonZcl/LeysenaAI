import { useState, useEffect } from "react";
import { confirm } from "@tauri-apps/plugin-dialog";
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
import { Modal } from "./views";
type Run = {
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
            {f.root?.replace(/^\\\\\?\\/, "") || "尚未绑定本机代码目录"} ·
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
            placeholder="搜索历史标题"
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
  close,
  open,
}: {
  meta: Meta;
  tick: number;
  close: () => void;
  open: (id: string) => void;
}) {
  const [rows, set] = useState<Run[]>([]),
    [id, job] = useState(""),
    [state, filter] = useState("");
  useEffect(() => {
    void api<Run[]>("runs", { id }).then(set);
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
                    ? "仅启用已有连接且时间有效的计划，可能产生费用。"
                    : "保留已有运行记录。"),
              ))
            )
              return;
            try {
              await api("jobBatch", { ids: selected, mode });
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
export function Organize({
  rows,
  ids,
  select,
  refresh,
  trash,
  info,
}: {
  rows: Task[];
  ids: number[];
  select: (v: number[]) => void;
  refresh: () => void;
  trash: boolean;
  info: (s: string) => void;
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
      const { default: Zip } = await import("jszip");
      const zip = new Zip();
      for (const mid of ids) {
        const [task] = await api<Task[]>("result", { mid });
        const [edit] = await api<{ body: string }[]>("versions", { mid });
        const name =
          (task.title || rows.find((x) => x.id === mid)?.title || "成果")
            .replace(/[\\/:*?"<>|]/g, "_")
            .slice(0, 60) +
          "-" +
          mid;
        if (task.tool === "snippet") {
          const suffix =
            task.filename?.match(/\.([a-z0-9]+(?:\.txt)?)$/i)?.[1] || "txt";
          zip.file(name + "." + suffix, task.body);
        } else if (task.tool === "image") {
          const [row] = await api<{ media: string }[]>("media", { mid });
          for (const img of JSON.parse(row.media))
            zip.file(name + "." + img.name.split(".").pop(), img.data, {
              base64: true,
            });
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
      if (
        await api<boolean>("export", {
          name: "LeysenaAI 成果",
          ext: "zip",
          encoded: await zip.generateAsync({ type: "base64" }),
        })
      )
        info("已导出所选成果");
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
      />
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
