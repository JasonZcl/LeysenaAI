import { feedback } from "./native-feedback";
import { uiText, language } from "./language";
import { useState } from "react";
import { Pin, Settings2, Trash2 } from "lucide-react";
import { api, type Task } from "./core";
import { confirm, Modal } from "./dialogs";

type Policy = {
  enabled: boolean;
  done: number;
  stopped: number;
  failed: number;
};

type CleanupSummary = {
  policy: Policy;
  eligible: number;
  last: { at: number; count: number; automatic: boolean } | null;
  lastAuto: number | null;
};

type Controls = {
  refresh: () => void;
  info: (message: string) => void;
};

const fields = [
  ["done", "已完成", 7],
  ["stopped", "已停止（取消）", 3],
  ["failed", "执行失败", 15],
] as const;

function samePolicy(a: Policy, b: Policy) {
  return a.enabled === b.enabled && fields.every(([key]) => a[key] === b[key]);
}

function validDays(value: number) {
  return Number.isInteger(value) && value >= 1 && value <= 3650;
}

export function TaskPinButton({
  task,
  refresh,
  info,
}: Controls & { task: Task }) {
  const [busy, setBusy] = useState(false);
  const pinned = !!task.pinned;
  const label = pinned ? uiText("取消置顶") : uiText("置顶任务");
  async function toggle() {
    if (busy) return;
    setBusy(true);
    try {
      await api("pinTask", {
        id: task.id,
        run: task.run ?? null,
        created: task.created,
        pinned: !pinned,
      });
      refresh();
      info(
        pinned
          ? uiText("已取消置顶，任务将按清理规则保留")
          : uiText("任务已置顶，不会被清理"),
      );
    } catch (error) {
      info(uiText("设置任务置顶失败：") + feedback(String(error)));
      refresh();
    } finally {
      setBusy(false);
    }
  }
  return (
    <button
      type="button"
      className="taskPinButton"
      aria-label={label}
      aria-pressed={pinned}
      title={pinned ? uiText("取消置顶") : uiText("置顶任务，永久保留")}
      disabled={busy}
      onClick={() => void toggle()}
    >
      <Pin aria-hidden="true" fill={pinned ? "currentColor" : "none"} />
    </button>
  );
}

export function TaskCleanupButton({ refresh, info }: Controls) {
  const [summary, setSummary] = useState<CleanupSummary | null>(null);
  const [draft, setDraft] = useState<Policy | null>(null);
  const [busy, setBusy] = useState(false);
  const dirty = !!draft && !!summary && !samePolicy(draft, summary.policy);
  const valid = !!draft && fields.every(([key]) => validDays(draft[key]));

  function update(value: CleanupSummary) {
    setSummary(value);
    setDraft(value.policy);
  }

  function close() {
    if (busy) return;
    setSummary(null);
    setDraft(null);
  }

  async function open() {
    if (busy) return;
    setBusy(true);
    try {
      update(await api<CleanupSummary>("taskCleanup"));
    } catch (error) {
      info(uiText("读取任务清理设置失败：") + feedback(String(error)));
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    if (busy || !draft || !valid || !dirty) return;
    setBusy(true);
    try {
      const result = await api<CleanupSummary>("saveTaskCleanup", {
        policy: draft,
      });
      update(result);
      info(uiText("任务清理规则已保存"));
    } catch (error) {
      info(uiText("保存任务清理设置失败：") + feedback(String(error)));
    } finally {
      setBusy(false);
    }
  }

  async function clean() {
    if (busy || !draft || dirty || !valid) return;
    setBusy(true);
    try {
      // Refresh the preview immediately before asking for confirmation.
      const current = await api<CleanupSummary>("taskCleanup");
      update(current);
      if (!samePolicy(draft, current.policy)) {
        info(uiText("清理规则已更新，请重新核对后再清理"));
        return;
      }
      if (!current.eligible) {
        info(uiText("目前没有符合清理条件的任务"));
        return;
      }
      const accepted = await confirm(
        uiText(
          "当前有 {0} 条任务已超过保留期限。将按已保存的规则清理整个任务中心，不受当前搜索和筛选条件限制。\n\n置顶及未结束的任务会保留。不会删除聊天记录、成果文件、项目源码或定时任务运行历史。",
          current.eligible,
        ),
        {
          title: uiText("清理过期任务？"),
          confirmLabel: uiText("确认清理"),
          cancelLabel: uiText("取消"),
          tone: "danger",
        },
      );
      if (!accepted) return;
      const result = await api<CleanupSummary>("cleanTasks", {
        policy: current.policy,
      });
      update(result);
      refresh();
      info(uiText("已清理 {0} 条过期任务", result.last?.count ?? 0));
    } catch (error) {
      info(uiText("清理任务失败：") + feedback(String(error)));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button
        type="button"
        disabled={busy}
        onClick={() => void open()}
        title={uiText("设置任务保留时间或手动清理过期任务")}
      >
        <Settings2 aria-hidden="true" />
        {uiText("清理设置")}
      </button>
      {summary && draft && (
        <Modal
          title={uiText("任务清理设置")}
          close={close}
          className="taskCleanupDialog"
        >
          <div className="taskCleanupContent">
            <label className="taskCleanupToggle">
              <input
                type="checkbox"
                checked={draft.enabled}
                disabled={busy}
                onChange={(event) =>
                  setDraft({ ...draft, enabled: event.currentTarget.checked })
                }
              />
              <span>
                <b>{uiText("自动清理过期任务")}</b>
                <small>
                  {uiText("每 24 小时清理一次，应用启动时检查是否需要补清理。")}
                </small>
              </span>
            </label>
            <div className="taskCleanupRules">
              <div className="taskCleanupHeading">
                <b>{uiText("任务保留时间")}</b>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    setDraft({ ...draft, done: 7, stopped: 3, failed: 15 })
                  }
                >
                  {uiText("恢复默认天数")}
                </button>
              </div>
              {fields.map(([key, label, defaultDays]) => (
                <label key={key} className="taskCleanupRule">
                  <span>{uiText(label)}</span>
                  <input
                    type="number"
                    min={1}
                    max={3650}
                    step={1}
                    required
                    aria-label={uiText("{0}保留天数", uiText(label))}
                    aria-invalid={!validDays(draft[key])}
                    value={draft[key] || ""}
                    placeholder={String(defaultDays)}
                    disabled={busy}
                    onChange={(event) =>
                      setDraft({
                        ...draft,
                        [key]: Number(event.currentTarget.value),
                      })
                    }
                  />
                  <span>{uiText("天")}</span>
                </label>
              ))}
              {!valid && (
                <small className="taskCleanupError" role="alert">
                  {uiText("保留时间必须是 1 至 3650 天的整数。")}
                </small>
              )}
            </div>
            <div className="taskCleanupNotice">
              <b>{uiText("以下任务不会被清理")}</b>
              <p>
                {uiText(
                  "已置顶、进行中、等待中、已暂停、部分完成和已跳过的任务。",
                )}
              </p>
              <p>
                {uiText(
                  "只从任务中心移除过期记录，不删除聊天记录、成果文件、项目源码和定时任务运行历史。",
                )}
              </p>
            </div>
            <div className="taskCleanupStatus" aria-live="polite">
              <b>
                {dirty
                  ? uiText("保存规则后重新计算过期数量")
                  : uiText("当前可清理 {0} 条任务", summary.eligible)}
              </b>
              <small>
                {summary.last
                  ? uiText(
                      "上次{0}清理：{1} · {2} 条",
                      summary.last.automatic ? uiText("自动") : uiText("手动"),
                      new Date(summary.last.at).toLocaleString(language(), {
                        hour12: false,
                      }),
                      summary.last.count,
                    )
                  : uiText("尚未执行清理")}
              </small>
            </div>
          </div>
          <footer className="taskCleanupActions">
            <button
              type="button"
              disabled={busy || dirty || !valid}
              title={
                dirty
                  ? uiText("请先保存清理规则")
                  : uiText("检查并清理已过期的任务")
              }
              onClick={() => void clean()}
            >
              <Trash2 aria-hidden="true" />
              {uiText("立即清理")}
            </button>
            <div className="grow" />
            <button type="button" disabled={busy} onClick={close}>
              {uiText("关闭")}
            </button>
            <button
              type="button"
              className="primary"
              disabled={busy || !dirty || !valid}
              onClick={() => void save()}
            >
              {uiText("保存设置")}
            </button>
          </footer>
        </Modal>
      )}
    </>
  );
}
