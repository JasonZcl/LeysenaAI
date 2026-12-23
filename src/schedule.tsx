import { api, type Job, type Draft, when, repeats } from "./core";
import { useState } from "react";
import { Modal } from "./views";
import { confirm } from "./dialogs";
import { bindingJobs, matchingJobs } from "./intent";
export { scheduleIntent } from "./intent";
export { scheduleDraft } from "./timing";
export function BindJobs({
  jobs,
  folder,
  chat,
  body,
  mode,
  close,
  done,
}: {
  jobs: Job[];
  folder: string;
  chat: string;
  body: string;
  mode: "list" | "bind" | "remove";
  close: () => void;
  done: (chat: string) => void;
}) {
  const [list] = useState(() =>
    mode === "remove" ? matchingJobs(jobs, chat, body) : jobs,
  );
  const [error, notice] = useState("");
  const [ids, pick] = useState(() =>
    (mode === "bind"
      ? bindingJobs(list, body)
      : mode === "remove" && list.length === 1
        ? list
        : []
    ).map((j) => j.id),
  );
  return (
    <Modal
      title={
        mode === "remove"
          ? "删除当前会话的计划"
          : mode === "list"
            ? "我的定时任务"
            : "绑定到当前会话"
      }
      close={close}
    >
      {list.length === 0 && (
        <small>没有符合条件的计划。可在定时任务页新建或管理。</small>
      )}
      {error && <small role="alert">{error}</small>}
      {list.map((j) => (
        <label className="check task" key={j.id}>
          <input
            type="checkbox"
            checked={ids.includes(j.id)}
            onChange={(e) =>
              pick(
                e.target.checked
                  ? [...ids, j.id]
                  : ids.filter((x) => x !== j.id),
              )
            }
          />
          <span>
            {j.name}
            <small>
              {repeats[j.repeat]} · {j.at ? when(j.at) : "已结束"}{" "}
              {j.delivery === chat && chat ? "已绑定" : ""}
            </small>
          </span>
        </label>
      ))}
      <div className="bar">
        <button onClick={() => pick(ids.length ? [] : list.map((j) => j.id))}>
          {ids.length ? "取消选择" : "全选"}
        </button>
        <div className="grow" />
        <button
          className="primary"
          disabled={!ids.length}
          onClick={async () => {
            if (
              mode === "remove" &&
              !(await confirm("删除所选计划，保留过去的投递记录？", {
                title: "删除计划",
                confirmLabel: "删除计划",
                tone: "danger",
              }))
            )
              return;
            try {
              const target = await api<string>("bindPlans", {
                id: chat,
                folder,
                ids,
                expected: Object.fromEntries(
                  list
                    .filter((j) => ids.includes(j.id))
                    .map((j) => [
                      j.id,
                      { name: j.name, delivery: j.delivery || "" },
                    ]),
                ),
                remove: mode === "remove",
              });
              done(target);
            } catch (e) {
              notice(String(e));
            }
          }}
        >
          {mode === "remove" ? "删除所选计划" : "绑定并接收结果"}
        </button>
      </div>
    </Modal>
  );
}
