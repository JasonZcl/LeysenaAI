import { useEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import {
  Check,
  ChevronDown,
  Code2,
  Copy,
  LoaderCircle,
  Pause,
  RotateCcw,
  ShieldCheck,
  Terminal,
  X,
} from "lucide-react";
import { diffLines } from "diff";
import { api, copy } from "./core";
import { projectCommandResult, projectStepOutput } from "./actions";
import {
  displayProjectPath,
  projectStatus,
  projectStepProblem,
  type ProjectProgress,
} from "./project-progress";
import { confirm } from "./dialogs";
import "./project-run.css";

type FileChange = { path: string; before: string | null; after: string | null };
type Step = {
  id: number;
  seq: number;
  title: string;
  tool: string;
  state: string;
  input: Record<string, unknown>;
  output: unknown;
  changes?: FileChange[];
  canUndo?: boolean;
};
type Run = {
  project: string;
  root: string;
  mode: string;
  active: boolean;
  progress?: ProjectProgress | null;
  unchanged?: false;
  steps: Step[];
};
type ProgressUpdate = {
  active: true;
  progress: ProjectProgress;
  unchanged: true;
};
const states: Record<string, string> = {
  waiting: "等待批准",
  approved: "已批准，等待继续",
  running: "执行中",
  done: "已完成",
  error: "执行失败",
  denied: "已拒绝",
  undone: "已撤销",
  interrupted: "已中断",
};
const valueText = (value: unknown) =>
  value == null
    ? ""
    : typeof value === "string"
      ? value
      : JSON.stringify(value, null, 2);
function TextOutput({ value }: { value: unknown }) {
  const [full, setFull] = useState(false);
  const text = valueText(value);
  return text ? (
    <>
      <pre className="projectRunOutput">
        {full ? text : text.slice(0, 80000)}
        {!full && text.length > 80000 ? "\n…还有更多内容" : ""}
      </pre>
      {text.length > 80000 && (
        <button
          type="button"
          className="projectRunExpand"
          onClick={() => setFull(!full)}
        >
          {full
            ? "收起长内容"
            : `显示全部内容（${text.length.toLocaleString()} 字符）`}
        </button>
      )}
    </>
  ) : null;
}
function CommandPreview({ command }: { command: unknown }) {
  const [status, setStatus] = useState<"idle" | "copying" | "copied" | "failed">("idle");
  useEffect(() => {
    if (status !== "copied" && status !== "failed") return;
    const timer = window.setTimeout(() => setStatus("idle"), 2500);
    return () => window.clearTimeout(timer);
  }, [status]);

  async function copyCommand() {
    if (typeof command !== "string" || !command || status === "copying") return;
    setStatus("copying");
    try {
      await copy(command);
      setStatus("copied");
    } catch {
      setStatus("failed");
    }
  }

  return (
    <div className="projectRunCommand">
      <div className="projectRunCommandBar">
        <span>终端命令</span>
        {typeof command === "string" && command.length > 0 && (
          <button
            type="button"
            className="projectRunCopy"
            data-status={status}
            disabled={status === "copying"}
            onClick={() => void copyCommand()}
            title="复制完整命令到剪贴板"
          >
            {status === "copied" ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
            <span aria-live="polite">
              {status === "copied"
                ? "已复制"
                : status === "failed"
                  ? "复制失败，重试"
                  : status === "copying"
                    ? "复制中…"
                    : "复制命令"}
            </span>
          </button>
        )}
      </div>
      <TextOutput value={command} />
    </div>
  );
}
function CommandOutput({ value }: { value: unknown }) {
  const result = projectCommandResult(value);
  return (
    <div className="projectRunCommandResult">
      <TextOutput value={result.text} />
      {result.error && <p className="projectRunCommandError">{result.error}</p>}
      {result.message && <p className="projectRunHint">{result.message}</p>}
      <div className="projectRunCommandStatus">
        {result.exitCode !== undefined && (
          <span data-failed={result.exitCode !== 0}>
            {result.exitCode === null
              ? "未返回退出码"
              : `退出码 ${result.exitCode}`}
          </span>
        )}
        {result.durationMs !== undefined && (
          <span>用时 {(result.durationMs / 1000).toFixed(1)} 秒</span>
        )}
        {result.timedOut && <span data-failed>已超时并停止命令</span>}
        {result.cancelled && <span>命令已停止</span>}
      </div>
      {result.truncated && (
        <p className="projectRunHint">输出超过保存上限，后续内容已截断。</p>
      )}
      {!result.text && result.exitCode !== undefined && !result.error && (
        <p className="projectRunHint">命令没有输出文本。</p>
      )}
    </div>
  );
}
function FileOutput({ step, value }: { step: Step; value: unknown }) {
  const data = (value ?? {}) as Record<string, unknown>;
  const path = String(step.input?.path || ".");
  const reading = step.tool === "read_file";
  const heading =
    step.tool === "search"
      ? `在 ${path} 中搜索「${String(step.input?.query ?? "")}」`
      : step.tool === "list_files"
        ? path === "."
          ? "项目文件"
          : path
        : path;
  let body = "";
  if (reading && typeof data.content === "string") {
    body =
      data.content || (data.total_lines === 0 ? "空文件" : "此范围内没有内容");
  } else if (Array.isArray(data.files)) {
    body = data.files.join("\n") || "未找到可读取的文件";
  } else if (Array.isArray(data.matches)) {
    body =
      data.matches
        .map((match) => `${match.path}:${match.line}  ${match.text}`)
        .join("\n") || "未找到匹配项";
  }
  return (
    <>
      {!step.changes?.length && <small>{heading}</small>}
      {reading &&
        typeof data.total_lines === "number" &&
        data.total_lines > 0 && (
          <small>
            {" "}
            · 从第 {String(data.start_line)} 行起，共 {data.total_lines} 行
            {data.fully_read === false && " · 部分读取"}
          </small>
        )}
      {body && <TextOutput value={body} />}
      {typeof data.error === "string" && (
        <p className="projectRunCommandError">{data.error}</p>
      )}
      {typeof data.message === "string" && (
        <p className="projectRunHint">{data.message}</p>
      )}
      {data.truncated === true && (
        <p className="projectRunHint">本次只显示部分结果。</p>
      )}
    </>
  );
}
function FileDiff({ change }: { change: FileChange }) {
  const [open, setOpen] = useState(false);
  const kind = change.before == null ? "add" : change.after == null ? "del" : "edit";
  return (
    <details
      className="projectRunDiff"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>
        <ChevronDown aria-hidden="true" />
        <b className="projectRunDiffPath">{change.path}</b>
        <span className="projectRunDiffKind" data-kind={kind}>
          {kind === "add" ? "新增" : kind === "del" ? "删除" : "修改"}
        </span>
        <span className="projectRunDiffToggle">
          {open ? "收起差异" : "展开差异"}
        </span>
      </summary>
      {open && <FileDiffBody change={change} />}
    </details>
  );
}

function FileDiffBody({ change }: { change: FileChange }) {
  const before = change.before ?? "",
    after = change.after ?? "";
  const parts = useMemo(
    () =>
      before.length + after.length < 300000
        ? diffLines(before, after, { timeout: 120 })
        : undefined,
    [before, after],
  );
  if (before === after) {
    return (
      <p className="projectRunHint">
        {change.before == null
          ? "新增空文件"
          : change.after == null
            ? "删除空文件"
            : "文件内容没有变化"}
      </p>
    );
  }
  return parts ? (
    <pre className="patch">
      {parts.map((part, index) => (
        <span
          key={index}
          className={part.added ? "add" : part.removed ? "del" : ""}
        >
          {part.value}
        </span>
      ))}
    </pre>
  ) : (
    <div className="projectRunFullFiles">
      <small>文件较大或差异计算超时，按修改前后展示</small>
      <details>
        <summary>修改前</summary>
        <TextOutput value={change.before == null ? "（文件不存在）" : before || "（空文件）"} />
      </details>
      <details>
        <summary>修改后</summary>
        <TextOutput value={change.after == null ? "（文件不存在）" : after || "（空文件）"} />
      </details>
    </div>
  );
}

export function ProjectRun({ mid, state }: { mid: number; state: string }) {
  const [run, setRun] = useState<Run>();
  const [expanded, setExpanded] = useState(false);
  const [error, setError] = useState("");
  const [pending, setPending] = useState<number>();
  const reload = useRef<() => Promise<void>>(async () => {});
  const lock = useRef(false);
  useEffect(() => {
    let alive = true,
      active = state === "running",
      seq = 0,
      reading = 0;
    let unlisten: (() => void) | undefined;
    // Keep the previous file previews local to this task while polling a call.
    let previous: Run | undefined;
    const read = async () => {
      const request = ++seq;
      reading++;
      try {
        const next = await api<Run | ProgressUpdate | null>("agentStatus", {
          mid,
          knownCall: previous?.progress?.call,
        });
        if (!alive || request !== seq) return;
        if (!next) throw Error("这条消息没有可用的项目操作记录。");
        if (next.unchanged) {
          if (!previous || previous.progress?.call !== next.progress.call) {
            previous = undefined;
            throw Error("项目进度已变化，请重新读取。");
          }
          previous = {
            ...previous,
            active: next.active,
            progress: next.progress,
          };
        } else {
          previous = next;
        }
        active = previous.active;
        setRun(previous);
        setError("");
      } catch (reason) {
        if (alive && request === seq) setError(String(reason));
      } finally {
        reading--;
      }
    };
    reload.current = read;
    void read();
    void listen<{ mid: number }>("agent-event", ({ payload }) => {
      if (payload.mid === mid) void read();
    })
      .then((off) => {
        if (alive) unlisten = off;
        else off();
      })
      .catch((reason) => {
        if (alive) setError(String(reason));
      });
    const timer = window.setInterval(() => {
      if (active && !reading) void read();
    }, 2000);
    return () => {
      alive = false;
      seq++;
      unlisten?.();
      window.clearInterval(timer);
    };
  }, [mid, state]);

  async function act(step: Step, allow?: boolean) {
    if (lock.current) return;
    lock.current = true;
    setPending(step.id);
    setError("");
    try {
      if (allow === undefined) {
        const recovery = step.state === "interrupted" || step.state === "error";
        if (
          !(await confirm(
            `${recovery ? "这一步曾中断或失败，将先核对实际文件，再尝试恢复操作前的内容。" : "将恢复这一步修改前的文件内容；本步新建的文件会被删除，删除的文件会被恢复。"}\n\n涉及文件：\n${(step.changes || []).map((change) => change.path).join("\n")}\n\n如文件在此后又被修改，将拒绝撤销，请先撤销后续相关步骤或手动检查。终端命令产生的改动不包含在此操作中。`,
            {
              title: recovery ? "核对并恢复文件" : "撤销文件改动",
              confirmLabel: recovery ? "核对并恢复" : "确认撤销",
            },
          ))
        )
          return;
        await api("agentUndo", { mid, step: step.id });
      } else await api("agentApprove", { mid, step: step.id, allow });
      await reload.current();
    } catch (reason) {
      setError(String(reason));
    } finally {
      lock.current = false;
      setPending(undefined);
    }
  }
  const steps = run?.steps || [];
  const active = state === "running" && (run?.active ?? true);
  const last = steps.at(-1);
  const waiting = active && last?.state === "waiting";
  const progress = active ? run?.progress : null;
  const status = active ? projectStatus(progress, last) : null;
  const root = displayProjectPath(run?.root || "");
  const visible = expanded ? steps : steps.slice(-4);
  return (
    <section
      className="projectRun"
      aria-label="项目编程运行记录"
      data-agent-mid={mid}
    >
      <header className="projectRunHeader">
        {waiting ? (
          <ShieldCheck />
        ) : progress?.paused ? (
          <Pause />
        ) : active ? (
          <LoaderCircle className="projectRunSpinner" />
        ) : (
          <Code2 />
        )}
        <div>
          <b>项目编程</b>
          <small role="status" data-agent-phase={progress?.phase}>
            {status?.label ??
              (state === "stopped"
                ? "任务已停止"
                : state === "failed"
                  ? "任务未完成"
                  : "本轮操作记录")}
          </small>
          {status?.metrics && (
            <div className="projectRunProgress" aria-label="当前模型请求">
              {status.metrics.map((metric) => (
                <span key={metric}>{metric}</span>
              ))}
            </div>
          )}
          {status?.hint && (
            <small className="projectRunWaitHint">{status.hint}</small>
          )}
        </div>
        <span>{steps.length ? `${steps.length} 步` : ""}</span>
      </header>
      {root && (
        <div className="projectRunRoot" title={root}>
          {root}
        </div>
      )}
      {!active && !steps.length && !error && (
        <p className="projectRunEmpty">本轮没有执行项目操作。</p>
      )}
      {steps.length > 4 && (
        <button
          type="button"
          className="projectRunExpand"
          onClick={() => setExpanded(!expanded)}
        >
          <ChevronDown />
          {expanded ? "只显示最近步骤" : `展开全部 ${steps.length} 步`}
        </button>
      )}
      {visible.map((step) => {
        const command =
          step.tool === "run_command" ||
          typeof step.input?.command === "string";
        const changes = step.changes || [];
        const output = projectStepOutput(step.output);
        const problem =
          step.state === "error" ? projectStepProblem(output) : "";
        return (
          <details
            className="projectRunStep"
            data-agent-step={step.id}
            data-state={step.state}
            key={step.id}
            open={
              step.state === "waiting" ||
              step.state === "approved" ||
              step.state === "running"
            }
          >
            <summary>
              {command ? (
                <Terminal />
              ) : step.state === "done" ? (
                <Check />
              ) : (
                <Code2 />
              )}
              <span>
                {step.title || step.tool}
                {problem && (
                  <span className="projectRunProblem">
                    {!command &&
                    typeof step.input?.path === "string" &&
                    step.input.path
                      ? displayProjectPath(step.input.path) + " · "
                      : ""}
                    {problem}
                  </span>
                )}
              </span>
              <small>{states[step.state] || step.state}</small>
            </summary>
            <div className="projectRunStepBody">
              {command ? (
                <>
                  <small>
                    {step.input?.cwd && step.input.cwd !== "."
                      ? `项目子目录 ${String(step.input.cwd)}`
                      : "项目根目录"}{" "}
                    · 超时 {String(step.input?.timeout_secs ?? 120)} 秒
                  </small>
                  <CommandPreview command={step.input?.command} />
                  {step.state === "waiting" && (
                    <p className="projectRunHint">
                      命令可访问本机账号有权访问的文件，输出会发送给模型。命令造成的改动无法一键撤销。
                    </p>
                  )}
                </>
              ) : (
                <FileOutput step={step} value={output} />
              )}
              {changes.map((change, index) => (
                <FileDiff key={`${change.path}-${index}`} change={change} />
              ))}
              {command && output != null && <CommandOutput value={output} />}
              {step.state === "waiting" && active && (
                <div className="projectRunActions">
                  <button
                    type="button"
                    disabled={pending !== undefined}
                    onClick={() => void act(step, false)}
                  >
                    <X />
                    拒绝
                  </button>
                  <button
                    type="button"
                    className="primary"
                    disabled={pending !== undefined}
                    onClick={() => void act(step, true)}
                  >
                    <ShieldCheck />
                    {pending === step.id
                      ? "正在提交…"
                      : command
                        ? "允许本次命令"
                        : "允许本次修改"}
                  </button>
                </div>
              )}
              {!active && step.canUndo === true && !command && (
                <div className="projectRunActions">
                  <button
                    type="button"
                    className="outline"
                    disabled={pending !== undefined}
                    onClick={() => void act(step)}
                  >
                    <RotateCcw />
                    {pending === step.id
                      ? "正在撤销…"
                      : step.state === "done"
                        ? "撤销此步文件改动"
                        : "核对并恢复文件"}
                  </button>
                </div>
              )}
            </div>
          </details>
        );
      })}
      {error && (
        <div className="projectRunError" role="alert">
          <span>{error}</span>
          <button type="button" onClick={() => void reload.current()}>
            重新读取
          </button>
        </div>
      )}
    </section>
  );
}
