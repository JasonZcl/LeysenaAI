export type ProjectProgress = {
  phase: "waiting" | "receiving" | "retry" | "processing";
  call: number;
  elapsedMs: number;
  idleMs?: number;
  repeatedReads?: boolean;
  receivedChars: number;
  retry: boolean;
  paused: boolean;
};

// Many children can report at once. Keep just one status request in flight
// and read once more after a burst so the last state is never lost.
export function projectRefresh(read: () => Promise<void>) {
  let current: Promise<void> | undefined;
  let again = false;
  let disposed = false;
  async function drain() {
    try {
      do {
        again = false;
        await read();
      } while (!disposed && again);
    } finally {
      current = undefined;
    }
  }
  return {
    request() {
      if (disposed) return Promise.resolve();
      if (current) again = true;
      return (current ??= drain());
    },
    idle: () => !current,
    dispose() {
      disposed = true;
    },
  };
}

// Windows extended paths must retain their original spelling in API requests.
export function displayProjectPath(root: string) {
  if (/^\\\\\?\\UNC\\/i.test(root)) return "\\\\" + root.slice(8);
  return root.replace(/^\\\\\?\\(?=[a-z]:\\)/i, "");
}

type StepStatus = { state: string; tool: string };
type Status = { label: string; metrics?: string[]; hint?: string };

export function elapsedTime(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return seconds + " 秒";
  const hours = Math.floor(seconds / 3600);
  return (
    (hours ? hours + " 小时 " : "") +
    (Math.floor(seconds / 60) % 60) +
    " 分 " +
    (seconds % 60) +
    " 秒"
  );
}

export function projectStatus(
  progress: ProjectProgress | null | undefined,
  step?: StepStatus,
): Status {
  const paused = progress?.paused;
  if (step?.state === "waiting")
    return {
      label: paused ? "已暂停后续步骤，等待你批准" : "有操作等待你批准",
    };
  if (step?.state === "approved")
    return { label: paused ? "已批准，等待继续" : "已批准，准备执行" };
  if (step?.state === "running") {
    if (step.tool === "run_command")
      return {
        label: paused ? "已暂停后续步骤，当前命令仍在运行" : "正在执行命令",
      };
    return { label: paused ? "已暂停后续步骤" : "正在执行项目操作" };
  }
  if (!progress?.call || progress.phase === "processing")
    return {
      label: paused
        ? "已暂停后续步骤"
        : progress?.call
          ? "正在处理模型回复"
          : "正在准备项目任务",
    };

  const retry = progress.retry || progress.phase === "retry";
  const label =
    progress.phase === "receiving"
      ? retry
        ? "正在接收格式更正后的回复"
        : "正在接收模型回复"
      : retry
        ? "回复格式有误，正在请求模型更正"
        : "等待模型回复";
  const metrics = [
    "第 " + progress.call + " 次调用",
    "本次已用 " + elapsedTime(progress.elapsedMs),
    "已接收 " + progress.receivedChars.toLocaleString("zh-CN") + " 字符",
  ];
  const idle =
    progress.idleMs ?? (progress.receivedChars ? 0 : progress.elapsedMs);
  const hint = paused
    ? undefined
    : idle >= 30_000
      ? progress.receivedChars
        ? `已连续 ${elapsedTime(idle)} 没有收到新内容。可以继续等待、在输入框补充要求或停止生成。`
        : "模型暂未返回文字。可继续等待，或点击输入框右侧的“停止生成”结束本轮。"
      : progress.repeatedReads
        ? "连续检查得到相同结果，已提醒模型换个方法或总结现有发现。"
        : undefined;
  return {
    label: paused ? "已暂停后续步骤，当前请求仍在进行" : label,
    metrics,
    hint,
  };
}

export function projectStepProblem(value: unknown) {
  const result = (value ?? {}) as Record<string, unknown>;
  if (result.timed_out === true) return "命令超时，已停止";
  if (typeof result.error === "string") {
    const message = result.error.trim().split(/\r?\n/, 1)[0];
    if (message && !/^[\[{]/.test(message)) return message;
  }
  if (typeof result.exit_code === "number")
    return "命令退出码 " + result.exit_code;
  return "展开查看失败原因";
}
