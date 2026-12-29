import { feedback } from "./native-feedback";
import { uiText } from "./language";
import { useState, useEffect } from "react";
import { confirm, Modal } from "./dialogs";
import { displayProjectPath } from "./project-progress";
import { useRows } from "./use-rows";
import { ListFooter } from "./list-footer";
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
import {
  analysisFileInfo,
  readAnalysisFile,
  storedDownloads,
  storedGeneratedPictures,
} from "./stored-attachments";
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
  const [choices, setChoices] = useState<Doc[] | null | "failed">(null),
    [attempt, retry] = useState(0),
    [q, search] = useState("");
  let selected: string[] = [];
  let malformed = false;
  if (value != null) {
    try {
      const parsed: unknown =
        typeof value === "string" ? JSON.parse(value) : null;
      if (Array.isArray(parsed)) {
        selected = [
          ...new Set(
            parsed.filter(
              (id): id is string =>
                typeof id === "string" && id.trim().length > 0,
            ),
          ),
        ];
        malformed = selected.length !== parsed.length;
      } else {
        malformed = true;
      }
    } catch {
      malformed = true;
    }
  }
  useEffect(() => {
    let active = true;
    void api<Doc[]>("docChoices")
      .then((rows) => {
        if (active) setChoices(rows);
      })
      .catch(() => {
        if (active) setChoices("failed");
      });
    return () => {
      active = false;
    };
  }, [attempt]);
  const docs = Array.isArray(choices) ? choices : [];
  const available = new Set(docs.map((doc) => doc.id));
  const retained = Array.isArray(choices)
    ? selected.filter((id) => available.has(id))
    : selected;
  const missing = selected.length - retained.length;
  return (
    <details>
      <summary>
        {uiText("引用资料 · 已选择")} {selected.length} / {max}
        {malformed && uiText(" · 引用格式异常，请展开核对")}
        {missing > 0 && uiText(" · {0} 份资料已失效", missing)}
        {selected.length > max && uiText(" · 超出数量限制")}
        {choices === "failed" && uiText(" · 资料列表加载失败")}
      </summary>
      {malformed && (
        <div role="alert">
          <small>
            {uiText(
              "部分资料引用损坏或重复，已显示可识别的引用。请核对后移除异常项或重新选择，保存后生效。",
            )}
          </small>
          <button
            type="button"
            onClick={() => change(JSON.stringify(selected))}
          >
            {uiText("移除异常引用")}
          </button>
        </div>
      )}
      {missing > 0 && (
        <div role="alert">
          <small>
            {uiText("有")} {missing}{" "}
            {uiText(
              "份引用的资料已不在资料库中，可移除失效引用并保留其余资料。",
            )}
          </small>
          <button
            type="button"
            onClick={() => change(JSON.stringify(retained))}
          >
            {uiText("移除失效引用")}
          </button>
        </div>
      )}
      {selected.length > max && (
        <small role="alert">
          {uiText("请减少引用资料，最多可选择")} {max} {uiText("份。")}
        </small>
      )}
      {choices === "failed" && (
        <div role="alert">
          <small>{uiText("无法读取资料列表，已保留原有选择。")}</small>
          <button
            type="button"
            onClick={() => {
              setChoices(null);
              retry((n) => n + 1);
            }}
          >
            {uiText("重新加载资料")}
          </button>
        </div>
      )}
      <input
        value={q}
        onChange={(e) => search(e.target.value)}
        placeholder={uiText("查找资料")}
      />
      <div className="filelist">
        {choices === null && <small>{uiText("正在加载资料…")}</small>}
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
        {Array.isArray(choices) && !docs.length && (
          <small>{uiText("请先在资料库添加文件")}</small>
        )}
      </div>
      <button type="button" onClick={() => change("[]")}>
        {uiText("清空选择")}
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
        {uiText("参考同项目最近对话的摘录")}
      </label>
      <small>
        {uiText("项目指令与共享资料会随项目对话发送。每次最多参考 4 份资料。")}
      </small>
      {f.id ? (
        <>
          <div className="row">
            <button
              type="button"
              className="outline"
              onClick={() => void bind()}
            >
              {f.root ? uiText("重新绑定") : uiText("绑定代码目录")}
            </button>
            {f.root && (
              <button type="button" onClick={() => void bind(true)}>
                {uiText("解除绑定")}
              </button>
            )}
          </div>
          <small className="path">
            {f.root
              ? displayProjectPath(f.root)
              : uiText("尚未绑定本机代码目录")}{" "}
            {uiText("· 目录选择立即生效")}
          </small>
        </>
      ) : (
        <small>{uiText("项目保存后可绑定本机代码目录。")}</small>
      )}
    </>
  );
}
export function Dest({ j, edit }: { j: Job; edit: (j: Job) => void }) {
  const [q, search] = useState("");
  const {
    rows: choices,
    more,
    load,
    loading,
    error,
  } = useRows<Pick<Chat, "id" | "title">>("choices", { q: q.trim() }, 0);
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
        {[uiText("今天"), uiText("明天"), uiText("下周一")].map((k, i) => (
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
            {uiText("间隔分钟")}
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
          {uiText("筛选接收会话")}
          <input
            placeholder={uiText("搜索会话、项目或分组")}
            value={q}
            onChange={(e) => search(e.target.value)}
          />
        </label>
        <label>
          {uiText("接收结果")}
          <select
            value={j.delivery || ""}
            aria-busy={loading}
            onChange={(e) => edit({ ...j, delivery: e.target.value })}
          >
            <option value="">{uiText("仅保留独立会话")}</option>
            {j.delivery && !choices.some((x) => x.id === j.delivery) && (
              <option value={j.delivery}>{uiText("此前选择的会话")}</option>
            )}
            {choices.map((c) => (
              <option key={c.id} value={c.id}>
                {c.title}
              </option>
            ))}
          </select>
        </label>
      </div>
      {!choices.length && !loading && !error && (
        <small role="status">
          {q.trim()
            ? uiText("没有匹配的接收会话")
            : uiText("暂无可选的接收会话")}
        </small>
      )}
      <ListFooter
        label={uiText("接收会话")}
        hasRows={choices.length > 0}
        {...{ loading, error, more, load }}
      />
      <label className="check">
        <input
          type="checkbox"
          checked={j.tool === "search"}
          onChange={(e) =>
            edit({ ...j, tool: e.target.checked ? "search" : "" })
          }
        />
        {uiText("每次运行允许此模型使用联网搜索")}
      </label>
      <small>
        {uiText("下次运行 ·")}{" "}
        {j.at ? new Date(j.at).toLocaleString() : uiText("请选择时间")}{" "}
        {uiText("· 仅向接收会话投递完成结果。")}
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
  const [id, job] = useState(""),
    [state, filter] = useState(""),
    [removing, setRemoving] = useState<number | null>(null),
    [removeError, setRemoveError] = useState("");
  const { rows, more, load, loading, error } = useRows<Run>(
    "runs",
    { id, state, paused: meta.paused },
    tick,
  );
  async function remove(r: Run) {
    if (removing !== null) return;
    setRemoving(r.id);
    setRemoveError("");
    try {
      if (
        !(await confirm(uiText("移除这次运行记录？计划、对话和成果会保留。"), {
          title: uiText("移除运行记录"),
          confirmLabel: uiText("移除记录"),
          tone: "danger",
        }))
      )
        return;
      await api("removeRun", {
        id: r.job,
        run: r.id,
        mid: r.mid,
        started: r.started,
      });
      refresh();
    } catch (e) {
      setRemoveError(uiText("移除记录失败 · ") + feedback(String(e)));
      refresh();
    } finally {
      setRemoving(null);
    }
  }
  return (
    <Modal title={uiText("运行记录")} close={close} wide>
      <div className="two">
        <select
          aria-label={uiText("筛选计划")}
          value={id}
          disabled={removing !== null}
          onChange={(e) => {
            setRemoveError("");
            job(e.target.value);
          }}
        >
          <option value="">{uiText("全部计划")}</option>
          {id && !meta.jobs.some((j) => j.id === id) && (
            <option value={id}>{uiText("原计划已不在列表中")}</option>
          )}
          {meta.jobs.map((j) => (
            <option key={j.id} value={j.id}>
              {j.name}
            </option>
          ))}
        </select>
        <select
          aria-label={uiText("筛选运行状态")}
          value={state}
          disabled={removing !== null}
          onChange={(e) => {
            setRemoveError("");
            filter(e.target.value);
          }}
        >
          <option value="">{uiText("所有状态")}</option>
          {Object.entries(labels).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
      </div>
      {removeError && <small role="alert">{removeError}</small>}
      {rows.map((r) => (
        <div key={r.id} className="task">
          <div className="taskbody">
            <b>{r.title || uiText("未命名计划")}</b>
            <small>
              {when(r.started)} · {labels[r.state] || r.state}{" "}
              {r.elapsed != null
                ? (r.elapsed / 1000).toFixed(1) + uiText(" 秒")
                : ""}{" "}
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
              {uiText("查看结果")}
            </button>
          )}
          {r.state !== "running" && r.state !== "paused" && (
            <button
              disabled={removing !== null || loading}
              onClick={() => void remove(r)}
            >
              {removing === r.id ? uiText("处理中…") : uiText("移除记录")}
            </button>
          )}
        </div>
      ))}
      {!rows.length && !loading && !error && (
        <p>
          {id || state
            ? uiText("没有符合筛选条件的运行记录")
            : uiText("暂无运行记录")}
        </p>
      )}
      <ListFooter
        label={uiText("运行记录")}
        hasRows={rows.length > 0}
        {...{ loading, error, more, load }}
      />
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
      <small>
        {uiText("已选")} {selected.length} {uiText("项")}
      </small>
      {[
        ["pause", uiText("暂停")],
        ["resume", uiText("启用")],
        ["remove", uiText("删除")],
      ].map(([mode, title]) => (
        <button
          key={mode}
          disabled={!selected.length}
          onClick={async () => {
            if (
              mode !== "pause" &&
              !(await confirm(
                uiText("确定") +
                  title +
                  uiText("所选 ") +
                  selected.length +
                  uiText(" 项计划？") +
                  (mode === "resume"
                    ? uiText(
                        "过期单次计划将跳过，周期计划从下一次开始。启用后可能产生费用。",
                      )
                    : uiText("保留已有运行记录。")),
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
                  uiText("跳过 ") +
                    skipped.length +
                    uiText(" 个过期单次计划，请重新设置时间。"),
                );
            } catch (e) {
              info(feedback(String(e)));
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
          uiText(
            "删除文件夹「{0}」？其中的成果和代码片段（包括回收站内的项目）会移回未分类。成果内容和历史版本会保留。",
            selected,
          ),
          {
            title: uiText("删除文件夹"),
            confirmLabel: uiText("删除文件夹"),
            tone: "danger",
          },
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
          ? uiText("文件夹已删除，成果已移回未分类")
          : selected
            ? uiText("文件夹已重命名")
            : uiText("已创建文件夹"),
      );
      close();
    } catch (e) {
      info(feedback(String(e)));
    } finally {
      wait(false);
    }
  }
  return (
    <Modal title={uiText("管理成果文件夹")} close={close}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <label>
          {uiText("选择文件夹")}
          <select
            aria-label={uiText("管理成果文件夹")}
            value={selected}
            disabled={busy}
            onChange={(e) => {
              select(e.target.value);
              setName(e.target.value);
            }}
          >
            <option value="">{uiText("新建文件夹")}</option>
            {categories.map((category) => (
              <option key={category}>{category}</option>
            ))}
          </select>
        </label>
        <label>
          {selected ? uiText("新的文件夹名称") : uiText("文件夹名称")}
          <input
            value={name}
            maxLength={100}
            disabled={busy}
            onChange={(e) => setName(e.target.value)}
            autoFocus
          />
        </label>
        <p className="muted">
          {uiText("文件夹可以暂时为空。重命名会同步更新其中的成果和代码片段。")}
        </p>
        <div className="bar">
          {selected && (
            <button
              type="button"
              className="danger"
              disabled={busy}
              onClick={() => void save(true)}
            >
              {uiText("删除文件夹")}
            </button>
          )}
          <div className="grow" />
          <button
            type="submit"
            className="primary"
            disabled={busy || !name.trim()}
          >
            {busy
              ? uiText("正在保存…")
              : selected
                ? uiText("保存名称")
                : uiText("创建文件夹")}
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
        uiText("批量导出成果"),
        async (stopped) => {
          let incomplete = 0;
          const encoded = await bundle(
            ids,
            rows,
            stopped,
            confirm,
            (affected) => {
              incomplete = affected;
            },
          );
          if (!encoded) return null;
          const saved = await api<boolean>("export", {
            name: uiText("LeysenaAI 成果"),
            ext: "zip",
            encoded,
          });
          if (!saved) return null;
          info(
            incomplete
              ? uiText(
                  "已导出可用内容。{0} 项成果因记录缺失或损坏，未能完整导出。",
                  incomplete,
                )
              : uiText("已导出所选成果"),
          );
        },
        true,
      );
    } catch (e) {
      info(feedback(String(e)));
    } finally {
      wait(false);
    }
  }
  return (
    <div className="bar wrap">
      <button onClick={() => select(ids.length ? [] : rows.map((x) => x.id))}>
        {ids.length
          ? uiText("取消选择 · ") + ids.length
          : uiText("全选已加载项")}
      </button>
      <input
        style={{ width: 145 }}
        maxLength={100}
        value={value}
        onChange={(e) => set(e.target.value)}
        placeholder={uiText("名称或文件夹")}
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
        {uiText("移动到文件夹")}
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
        {uiText("重命名")}
      </button>
      <button disabled={busy || !ids.length} onClick={download}>
        {busy ? uiText("正在打包…") : uiText("批量导出")}
      </button>
      <button disabled={!ids.length} onClick={() => apply({ trashed: !trash })}>
        {trash ? uiText("恢复") : uiText("移到回收站")}
      </button>
    </div>
  );
}

export async function bundle(
  ids: number[],
  rows: Task[],
  stopped: () => boolean,
  approve: (message: string) => Promise<boolean>,
  onIncomplete?: (affected: number) => void,
) {
  const { default: Zip } = await import("jszip");
  const zip = new Zip();
  const incomplete = new Set<number>();
  let allowed = false;
  for (const mid of ids) {
    if (stopped()) return null;
    const [task] = await api<Task[]>("result", { mid });
    if (!task) {
      incomplete.add(mid);
      continue;
    }
    const [edit] = await api<{ body: string }[]>("versions", { mid });
    const name =
      (task.title || rows.find((x) => x.id === mid)?.title || uiText("成果"))
        .replace(/[\u0000-\u001f\\/:*?"<>|]/g, "_")
        .slice(0, 60) +
      "-" +
      mid;
    if (
      task.tool === "compute" ||
      task.tool === "auto" ||
      task.tool === "image"
    ) {
      const [media] = await api<
        { media: string | null; downloads: string | null; profile: string }[]
      >("media", { mid });
      if (stopped()) return null;
      const files = storedDownloads(media?.downloads, media?.profile);
      const pictures = storedGeneratedPictures(media?.media);
      if (
        !media ||
        files.incomplete ||
        pictures.incomplete ||
        (task.tool === "image" && !pictures.items.length)
      )
        incomplete.add(mid);
      for (const [i, f] of files.slots.entries()) {
        if (!f) continue;
        const bytes = await readAnalysisFile(
          f,
          (request) => api<string | null>("download", request),
          async () => {
            if (!allowed) {
              allowed = await approve(
                uiText(
                  "所选成果中有分析文件缺少本地缓存。允许通过各文件关联的服务连接下载本次导出所需的未缓存文件并加入 ZIP？",
                ),
              );
            }
            return allowed;
          },
          stopped,
        );
        if (bytes === null || stopped()) return null;
        const { zipName } = analysisFileInfo(f.name);
        zip.file(name + "/" + (i + 1) + "-" + zipName, bytes, {
          base64: true,
        });
      }
      for (const [i, img] of pictures.slots.entries()) {
        if (!img) continue;
        if (stopped()) return null;
        zip.file(name + "-" + (i + 1) + "." + img.extension, img.data, {
          base64: true,
        });
      }
      if (task.tool === "image") continue;
    }
    if (task.tool === "snippet") {
      const suffix =
        task.filename?.match(/\.([a-z0-9]+(?:\.txt)?)$/i)?.[1] || "txt";
      zip.file(name + "." + suffix, edit?.body ?? task.body);
    } else if (task.original && !edit) {
      const suffix = task.original.match(/\.([a-z0-9]+)$/i)?.[1] || "bin";
      zip.file(name + "." + suffix, await api<string>("original", { mid }), {
        base64: true,
      });
    } else {
      const format = formats[task.workflow ?? 0] || "md";
      zip.file(
        name + "." + format,
        await (
          await import("./export")
        ).encode(edit?.body ?? task.body, format),
      );
    }
  }
  if (stopped()) return null;
  if (!Object.values(zip.files).some((entry) => !entry.dir))
    throw Error(
      uiText("所选成果中没有可导出的内容，请检查成果和附件是否仍然可用。"),
    );
  const encoded = await zip.generateAsync({ type: "base64" });
  if (stopped()) return null;
  if (incomplete.size) onIncomplete?.(incomplete.size);
  return encoded;
}
