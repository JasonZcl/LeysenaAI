import { api, type Job, type Draft, when, repeats } from "./core";
import { useState } from "react";
import { Modal } from "./views";
import { confirm } from "@tauri-apps/plugin-dialog";
import { matchingJobs } from "./intent";
export { scheduleIntent } from "./intent";
function number(raw: string) {
  if (!raw) return 0;
  if (/^\d+$/.test(raw)) return Number(raw);
  const digits = "零一二三四五六七八九";
  raw = raw.replace("两", "二");
  if (raw.includes("十")) {
    const [a, b] = raw.split("十");
    return (a ? digits.indexOf(a) : 1) * 10 + (b ? digits.indexOf(b) : 0);
  }
  return Math.max(0, digits.indexOf(raw));
}
export function scheduleDraft(
  d: Draft,
  model: string,
  chat: string,
  now = new Date(),
): Job {
  const b = d.body.trim();
  const interval = b.match(
    /每(?:隔)?\s*(\d+|[一二三四五六七八九十两]+)\s*(分钟|小时)/,
  );
  const repeat = interval
    ? "interval"
    : /工作日/.test(b)
      ? "weekdays"
      : /每周/.test(b)
        ? "weekly"
        : /每天|每日/.test(b)
          ? "daily"
          : "once";
  const minutes = interval
    ? Math.max(1, number(interval[1])) * (interval[2] === "小时" ? 60 : 1)
    : 5;
  const clock = b.match(
    /(上午|下午|晚上|早上|中午)?\s*(\d{1,2}|[一二三四五六七八九十两]+)\s*(?:点|:|：)(\d\d?|半)?/,
  );
  const t = new Date(now);
  let hr = clock ? number(clock[2]) : 9;
  if (clock?.[1] && ["下午", "晚上", "中午"].includes(clock[1]) && hr < 12)
    hr += 12;
  t.setHours(hr, clock?.[3] === "半" ? 30 : Number(clock?.[3] || 0), 0, 0);
  const week = b.match(/(?:每周|下周)([一二三四五六日天])/);
  if (week) {
    const target = "日一二三四五六".indexOf(week[1].replace("天", "日"));
    const diff = (7 + target - t.getDay()) % 7;
    t.setDate(t.getDate() + (diff || (+t <= +now ? 7 : 0)));
  } else if (+t <= +now || b.includes("明天")) t.setDate(t.getDate() + 1);
  if (repeat === "weekdays")
    while ([6, 0].includes(t.getDay())) t.setDate(t.getDate() + 1);
  const prompt = b
    .replace(
      /^(?:请|帮我|请帮我)?(?:创建|新增|添加|设置|安排)?(?:一个)?(?:定时任务|定时提醒)?[：:,，\s]*/,
      "",
    )
    .replace(interval?.[0] || "", "")
    .replace(/^(每天|每日|每个工作日|工作日|每周[一二三四五六日天]|明天)/, "")
    .replace(clock?.[0] || "", "")
    .replace(/^[，,：:\s]+/, "");
  return {
    id: "",
    name: prompt.slice(0, 32) || "定时任务",
    at: interval ? +now + minutes * 60000 : +t,
    prompt,
    profile: model,
    repeat,
    minutes,
    delivery: chat,
    workflow: d.workflow,
    tool: d.tool === "search" ? "search" : "",
    enabled: 1,
    last_chat: "",
  };
}
export function BindJobs({
  jobs,
  chat,
  body,
  mode,
  close,
  done,
}: {
  jobs: Job[];
  chat: string;
  body: string;
  mode: "list" | "bind" | "remove";
  close: () => void;
  done: (chat: string) => void;
}) {
  const list = mode === "remove" ? matchingJobs(jobs, chat, body) : jobs;
  const [error, notice] = useState("");
  const [ids, pick] = useState(
    list
      .filter((j) =>
        mode === "remove"
          ? list.length === 1
          : body.includes(j.name) || list.length === 1 || body.includes("全部"),
      )
      .map((j) => j.id),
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
              {repeats[j.repeat]} · {when(j.at)}{" "}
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
              !(await confirm("删除所选计划，保留过去的投递记录？"))
            )
              return;
            try {
              const target = await api<string>("bindPlans", {
                id: chat,
                ids,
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
