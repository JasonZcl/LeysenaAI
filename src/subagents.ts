import { uiText } from "./language.ts";
export type SubagentState =
  | "queued"
  | "running"
  | "done"
  | "failed"
  | "stopped"
  | "interrupted"
  | "unknown";
export type Subagent = {
  id: number;
  mid: number;
  name: string;
  task: string;
  state: SubagentState;
  steps: number;
  currentStep: string;
  result: string;
  started: number;
  finished: number | null;
};
const text = (value: unknown) => (typeof value === "string" ? value : "");
const count = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : 0;
const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

export function subagents(value: unknown): Subagent[] {
  if (!Array.isArray(value)) return [];
  const ids = new Set<number>();
  return value
    .flatMap((item) => {
      const row = record(item);
      const id = count(row.id);
      if (!id || ids.has(id)) return [];
      ids.add(id);
      const state = [
        "queued",
        "running",
        "done",
        "failed",
        "stopped",
        "interrupted",
      ].includes(text(row.state))
        ? (row.state as SubagentState)
        : "unknown";
      return [
        {
          id,
          mid: count(row.mid),
          name: text(row.name) || uiText("子智能体 {0}", id),
          task: text(row.task),
          state,
          steps: count(row.steps),
          currentStep: text(row.currentStep),
          result: text(row.result),
          started: count(row.started),
          finished: row.finished == null ? null : count(row.finished) || null,
        },
      ];
    })
    .sort((a, b) => b.id - a.id);
}

export function subagentStatus(
  child: Pick<Subagent, "state" | "mid">,
  paused = false,
  runningMid?: number,
) {
  const state =
    child.state === "running" &&
    paused &&
    (runningMid == null || runningMid === child.mid)
      ? "paused"
      : child.state;
  const labels = {
    queued: uiText("排队中"),
    running: uiText("运行中"),
    paused: uiText("已暂停"),
    done: uiText("已完成"),
    failed: uiText("失败"),
    stopped: uiText("已停止"),
    interrupted: uiText("已中断"),
    unknown: uiText("状态未知"),
  };
  return { state, label: labels[state] } as const;
}

export function subagentCounts(
  children: readonly Subagent[],
  paused = false,
  runningMid?: number,
) {
  const counts = {
    total: children.length,
    queued: 0,
    running: 0,
    paused: 0,
    done: 0,
    failed: 0,
    stopped: 0,
    interrupted: 0,
    unknown: 0,
  };
  for (const child of children)
    counts[subagentStatus(child, paused, runningMid).state]++;
  return counts;
}

// Status totals describe one parent turn. Previous attempts stay accessible as
// history and must not contribute failures to the currently running task.
export function subagentRounds(
  children: readonly Subagent[],
  runningMid?: number,
) {
  const mid =
    runningMid ??
    children.reduce((latest, child) => Math.max(latest, child.mid), 0);
  return {
    mid,
    current: children.filter((child) => child.mid === mid),
    history: children.filter((child) => child.mid !== mid),
  };
}

export function subagentDisplayOrder(children: readonly Subagent[]) {
  const rank = (state: SubagentState) =>
    state === "running" ? 0 : state === "queued" ? 1 : 2;
  return [...children].sort(
    (a, b) => rank(a.state) - rank(b.state) || b.id - a.id,
  );
}

export function subagentResultPlaceholder(state: SubagentState) {
  return state === "queued"
    ? uiText("排队中，尚未开始。")
    : state === "running"
      ? uiText("尚未返回结果。")
      : state === "stopped"
        ? uiText("已停止，未返回结果。")
        : state === "failed"
          ? uiText("执行失败，未返回结果。")
          : state === "interrupted"
            ? uiText("执行中断，未返回结果。")
            : uiText("未保存结果文本。");
}

export function parseSubagentConcurrency(
  input: string,
): { value: number; error?: undefined } | { value?: undefined; error: string } {
  const text = input.trim();
  if (!text) return { value: 0 };
  const value = Number(text);
  if (
    !/^\d+$/.test(text) ||
    !Number.isInteger(value) ||
    value < 0 ||
    value > 2147483647
  )
    return { error: uiText("请输入 1～2147483647 的整数，或清空使用自动。") };
  return { value };
}

export function formatSubagentConcurrency(value: unknown) {
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value > 0 &&
    value <= 2147483647
    ? String(value)
    : "";
}

export function delegateTasks(input: unknown) {
  const tasks = record(input).tasks;
  if (!Array.isArray(tasks)) return [];
  return tasks.flatMap((item, index) => {
    const task = record(item);
    if (typeof task.task !== "string") return [];
    return [
      {
        name: text(task.name) || uiText("子任务 {0}", index + 1),
        task: task.task,
      },
    ];
  });
}

export function delegateChildren(input: unknown, output: unknown) {
  const tasks = delegateTasks(input);
  const assignments = new Map<string, string | null>();
  for (const task of tasks)
    assignments.set(task.name, assignments.has(task.name) ? null : task.task);
  return subagents(record(output).children).map((child) => {
    return {
      ...child,
      task: child.task || assignments.get(child.name) || "",
    };
  });
}
