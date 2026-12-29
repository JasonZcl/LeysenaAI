import { feedback } from "./native-feedback";
import { uiText } from "./language";
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { listen } from "@tauri-apps/api/event";
import { ChildProgress } from "./ChildProgress";
import {
  Check,
  ChevronDown,
  ChevronRight,
  AlertCircle,
  Code2,
  Copy,
  Download,
  FileArchive,
  FileCode2,
  FolderOpen,
  LoaderCircle,
  Pause,
  RotateCcw,
  ShieldCheck,
  Terminal,
  UsersRound,
  Clock3,
  X,
} from "lucide-react";
import {
  summarizeProjectChanges,
  type ProjectStep as Step,
  type FileChange,
} from "./project-changes";
import { FileDiffBody, ProjectFiles } from "./project-files";
import { api, copy } from "./core";
import { projectCommandResult, projectStepOutput } from "./actions";
import {
  displayProjectPath,
  elapsedTime,
  projectRefresh,
  projectStatus,
  projectStepProblem,
  type ProjectProgress,
} from "./project-progress";
import { confirm } from "./dialogs";
import { PlainLinks } from "./web-links";
import { showTaskTab, showWebPreview } from "./browser-pane";
import { StitchExport, type StitchRequest } from "./stitch-export";
import { stitchProject } from "./web-url";
import {
  delegateChildren,
  delegateTasks,
  subagentStatus,
  subagentCounts,
  subagentDisplayOrder,
  subagentResultPlaceholder,
} from "./subagents";
import "./project-run.css";

type Run = {
  importProgress?: { id: string; status: string } | null;
  stitchProject?: string;
  project: string;
  root: string;
  mode: string;
  active: boolean;
  progress?: ProjectProgress | null;
  unchanged?: false;
  fromSeq?: number;
  // Overview responses include only the receipts required by file cards.
  overview?: { total: number; failures: number; childSteps: number };
  steps: Step[];
};
type ProgressUpdate = {
  active: true;
  progress: ProjectProgress;
  unchanged: true;
};
const states: Record<string, string> = {
  get waiting() {
    return uiText("等待批准");
  },
  get approved() {
    return uiText("已批准，等待继续");
  },
  get running() {
    return uiText("执行中");
  },
  get done() {
    return uiText("已完成");
  },
  get error() {
    return uiText("执行失败");
  },
  get denied() {
    return uiText("已拒绝");
  },
  get superseded() {
    return uiText("要求已更新，未执行");
  },
  get undone() {
    return uiText("已撤销");
  },
  get interrupted() {
    return uiText("已中断");
  },
};
const valueText = (value: unknown) =>
  value == null
    ? ""
    : typeof value === "string"
      ? value
      : JSON.stringify(value, null, 2);
function TextOutput({
  value,
  links = false,
}: {
  value: unknown;
  links?: boolean;
}) {
  const [full, setFull] = useState(false);
  const text = valueText(value);
  const visible = full ? text : text.slice(0, 80000);
  return text ? (
    <>
      <pre className="projectRunOutput">
        {links ? <PlainLinks body={visible} /> : visible}
        {!full && text.length > 80000 ? uiText("\n…还有更多内容") : ""}
      </pre>
      {text.length > 80000 && (
        <button
          type="button"
          className="projectRunExpand"
          onClick={() => setFull(!full)}
        >
          {full
            ? uiText("收起长内容")
            : uiText("显示全部内容（{0} 字符）", text.length.toLocaleString())}
        </button>
      )}
    </>
  ) : null;
}
function DelegateResult({
  result,
  kind = "result",
}: {
  result: string;
  kind?: "task" | "result";
}) {
  const [open, expand] = useState(false);
  return (
    <details
      className="projectDelegateResult"
      data-delegate-detail={kind}
      onToggle={(event) => expand(event.currentTarget.open)}
    >
      <summary>
        <ChevronRight aria-hidden="true" />
        {kind === "task" ? uiText("查看分工") : uiText("查看结果")}
      </summary>
      {open && <TextOutput value={result} />}
    </details>
  );
}
function DelegateOutput({
  step,
  output,
  paused,
}: {
  step: Step;
  output: unknown;
  paused: boolean;
}) {
  const [limit, show] = useState(6);
  const tasks = delegateTasks(step.input);
  const children = subagentDisplayOrder(delegateChildren(step.input, output));
  const counts = subagentCounts(children, paused);
  const total = children.length || tasks.length;
  return (
    <div className="projectDelegate" data-delegate-children>
      {!children.length && tasks.length > 0 && step.state === "running" && (
        <p className="projectRunHint">
          {uiText("正在启动")} {tasks.length} {uiText("项分工…")}
        </p>
      )}
      {children.length > 0 && (
        <div className="projectDelegateCounts">
          {counts.done > 0 && (
            <span>
              {uiText("已完成")} {counts.done}
            </span>
          )}
          {counts.failed > 0 && (
            <span>
              {uiText("失败")} {counts.failed}
            </span>
          )}
          {counts.running > 0 && (
            <span data-delegate-count="running">
              {uiText("运行中")} {counts.running}
            </span>
          )}
          {counts.queued > 0 && (
            <span data-delegate-count="queued">
              {uiText("排队中")} {counts.queued}
            </span>
          )}
          {counts.paused > 0 && (
            <span>
              {uiText("已暂停")} {counts.paused}
            </span>
          )}
          <span>
            {uiText("共")} {counts.total} {uiText("项")}
          </span>
        </div>
      )}
      <div className="projectDelegateRows">
        {children.length
          ? children.slice(0, limit).map((child) => {
              const status = subagentStatus(child, paused);
              return (
                <section
                  key={child.id}
                  data-delegate-child={child.id}
                  data-state={status.state}
                >
                  <div className="projectDelegateHeading">
                    {child.state === "queued" ? (
                      <Clock3 aria-hidden="true" />
                    ) : (
                      <UsersRound aria-hidden="true" />
                    )}
                    <strong>{child.name}</strong>
                    <small>
                      {status.label} · {child.steps} {uiText("步")}
                    </small>
                  </div>
                  {status.state === "running" && !!child.mid && (
                    <ChildProgress mid={child.mid} id={child.id} />
                  )}
                  {child.currentStep && (
                    <p
                      className="projectDelegateCurrent"
                      title={child.currentStep}
                    >
                      {child.currentStep}
                    </p>
                  )}
                  {child.task && (
                    <DelegateResult result={child.task} kind="task" />
                  )}
                  {child.result ? (
                    <DelegateResult result={child.result} />
                  ) : !child.currentStep || child.state !== "running" ? (
                    <small className="projectRunHint">
                      {subagentResultPlaceholder(child.state)}
                    </small>
                  ) : null}
                </section>
              );
            })
          : tasks.slice(0, limit).map((task, index) => (
              <section key={index} data-delegate-child={`pending-${index}`}>
                <div className="projectDelegateHeading">
                  <UsersRound aria-hidden="true" />
                  <strong>{task.name}</strong>
                </div>
                <DelegateResult result={task.task} kind="task" />
              </section>
            ))}
      </div>
      {limit < total && (
        <button
          className="projectRunExpand"
          data-delegate-more
          onClick={() => show((n) => n + 20)}
        >
          {uiText("再显示")} {Math.min(20, total - limit)} {uiText("项 · 共")}{" "}
          {total} {uiText("项")}
        </button>
      )}
      {limit > 6 && (
        <button className="projectRunExpand" onClick={() => show(6)}>
          {uiText("收起列表")}
        </button>
      )}
      {!children.length && output != null && <TextOutput value={output} />}
      {!children.length && !tasks.length && output == null && (
        <p className="projectRunHint">{uiText("尚无子任务记录。")}</p>
      )}
    </div>
  );
}
function CommandPreview({ command }: { command: unknown }) {
  const [status, setStatus] = useState<
    "idle" | "copying" | "copied" | "failed"
  >("idle");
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
        <span>{uiText("终端命令")}</span>
        {typeof command === "string" && command.length > 0 && (
          <button
            type="button"
            className="projectRunCopy"
            data-status={status}
            disabled={status === "copying"}
            onClick={() => void copyCommand()}
            title={uiText("复制完整命令到剪贴板")}
          >
            {status === "copied" ? (
              <Check aria-hidden="true" />
            ) : (
              <Copy aria-hidden="true" />
            )}
            <span aria-live="polite">
              {status === "copied"
                ? uiText("已复制")
                : status === "failed"
                  ? uiText("复制失败，重试")
                  : status === "copying"
                    ? uiText("复制中…")
                    : uiText("复制命令")}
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
      <TextOutput value={result.text} links />
      {result.error && (
        <p className="projectRunCommandError">{feedback(result.error)}</p>
      )}
      {result.message && (
        <p className="projectRunHint">{feedback(result.message)}</p>
      )}
      <div className="projectRunCommandStatus">
        {result.exitCode !== undefined && (
          <span data-failed={result.exitCode !== 0}>
            {result.exitCode === null
              ? uiText("未返回退出码")
              : uiText("退出码 {0}", result.exitCode)}
          </span>
        )}
        {result.durationMs !== undefined && (
          <span>
            {uiText("用时")} {(result.durationMs / 1000).toFixed(1)}{" "}
            {uiText("秒")}
          </span>
        )}
        {result.timedOut && (
          <span data-failed>{uiText("已超时并停止命令")}</span>
        )}
        {result.cancelled && <span>{uiText("命令已停止")}</span>}
      </div>
      {result.truncated && (
        <p className="projectRunHint">
          {uiText("输出超过保存上限，后续内容已截断。")}
        </p>
      )}
      {!result.text && result.exitCode !== undefined && !result.error && (
        <p className="projectRunHint">{uiText("命令没有输出文本。")}</p>
      )}
    </div>
  );
}
function FileOutput({ step, value }: { step: Step; value: unknown }) {
  const data = (value ?? {}) as Record<string, unknown>;
  const path = String(step.input?.path || ".");
  const reading = step.tool === "read_file";
  if (step.tool === "read_reports") {
    return typeof data.count === "number" ? (
      <p className="projectRunHint">
        {uiText("已读取第")} {String(data.page)} / {String(data.pages)}{" "}
        {uiText("页，共")} {data.count}{" "}
        {uiText("份报告。可在本批分工记录中查看详情。")}
      </p>
    ) : (
      <TextOutput value={value} />
    );
  }
  if (step.tool === "artifacts") {
    const labels: Record<string, string> = {
      import: uiText("已选择本地 ZIP"),
      extract: uiText("解压到新目录"),
      index: uiText("生成离线目录页"),
      verify: uiText("检查 HTML 页面"),
      zip: uiText("打包为 ZIP"),
    };
    return (
      <>
        <small>
          {labels[String(step.input.op)]} · {path}
        </small>
        {step.state === "waiting" ? (
          <p className="projectRunHint">
            {uiText("仅在本次会话的网页导出目录内生成新文件，保留原件。")}
          </p>
        ) : (
          <TextOutput value={value} />
        )}
      </>
    );
  }
  const heading =
    step.tool === "search"
      ? uiText("在 {0} 中搜索「{1}」", path, String(step.input?.query ?? ""))
      : step.tool === "list_files"
        ? path === "."
          ? uiText("项目文件")
          : path
        : path;
  let body = "";
  if (reading && typeof data.content === "string") {
    body =
      data.content ||
      (data.total_lines === 0 ? uiText("空文件") : uiText("此范围内没有内容"));
  } else if (Array.isArray(data.files)) {
    body = data.files.join("\n") || uiText("未找到可读取的文件");
  } else if (Array.isArray(data.matches)) {
    body =
      data.matches
        .map((match) => `${match.path}:${match.line}  ${match.text}`)
        .join("\n") || uiText("未找到匹配项");
  }
  return (
    <>
      {!step.changes?.length && <small>{heading}</small>}
      {reading &&
        typeof data.total_lines === "number" &&
        data.total_lines > 0 && (
          <small>
            {" "}
            {uiText("· 从第")} {String(data.start_line)} {uiText("行起，共")}{" "}
            {data.total_lines} {uiText("行")}
            {data.fully_read === false && uiText(" · 部分读取")}
          </small>
        )}
      {body && <TextOutput value={body} />}
      {typeof data.error === "string" && (
        <p className="projectRunCommandError">{feedback(data.error)}</p>
      )}
      {typeof data.message === "string" && (
        <p className="projectRunHint">{feedback(data.message)}</p>
      )}
      {data.truncated === true && (
        <p className="projectRunHint">{uiText("本次只显示部分结果。")}</p>
      )}
    </>
  );
}
function FileDiff({ change }: { change: FileChange }) {
  const [open, setOpen] = useState(false);
  const kind =
    change.before == null ? "add" : change.after == null ? "del" : "edit";
  return (
    <details
      className="projectRunDiff"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>
        <ChevronDown aria-hidden="true" />
        <b className="projectRunDiffPath">{change.path}</b>
        <span className="projectRunDiffKind" data-kind={kind}>
          {kind === "add"
            ? uiText("新增")
            : kind === "del"
              ? uiText("删除")
              : uiText("修改")}
        </span>
        <span className="projectRunDiffToggle">
          {open ? uiText("收起差异") : uiText("展开差异")}
        </span>
      </summary>
      {open && <FileDiffBody change={change} />}
    </details>
  );
}

type RunView = {
  expanded: boolean;
  allDetails?: boolean;
  details: Record<number, boolean>;
};
// Virtuoso recycles message rows. Cache disclosure choices, never source text.
const recentViews = new Map<number, RunView>();

function RunTime({
  created,
  elapsed,
  active,
}: {
  created?: number;
  elapsed?: number | null;
  active: boolean;
}) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!active || !created) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active, created]);
  const duration = active && created ? now - created : elapsed;
  if (duration == null) return null;
  return (
    <span className="projectRunDuration">
      {active ? uiText("总用时") : uiText("用时")} {elapsedTime(duration)}
    </span>
  );
}

type ProjectRunProps = {
  mid: number;
  state: string;
  created?: number;
  elapsed?: number | null;
  children?: ReactNode;
};

function WebFiles({
  mid,
  steps,
  refresh,
  stitchProject,
  importing,
  setRecovering,
}: {
  mid: number;
  steps: Step[];
  refresh: () => Promise<void>;
  stitchProject?: string;
  importing: boolean;
  setRecovering: (value: boolean) => void;
}) {
  const [actionFeedback, setFeedback] = useState("");
  const [busy, setPending] = useState(false);
  const pending = busy || importing;
  const view = useRef<HTMLElement>(null);
  const [all, setAll] = useState(false);
  const files = new Map<string, string>();
  let checked = "";
  const galleries = new Set<string>();
  const local = new Set<string>();
  const browserTask =
    !!stitchProject ||
    steps.some(
      (s) =>
        (s.tool === "browser" &&
          s.input.op !== "open_external" &&
          s.input.op !== "open_chrome") ||
        (s.tool === "artifacts" && s.input.op === "import"),
    );
  for (const step of steps) {
    const output = step.output as {
      path?: string;
      fromStitch?: boolean;
      fromChrome?: boolean;
      localImport?: boolean;
      gallery?: string;
      bundle?: string;
      source?: string;
      loaded?: number;
      pageCount?: number;
      browser?: { loaded?: number; total?: number };
    } | null;
    if (step.tool === "artifacts" && step.input.op === "verify") {
      const browser = output?.browser;
      if (typeof browser?.loaded === "number")
        checked =
          uiText("静态页面已加载 ") + browser.loaded + " / " + browser.total;
    }
    if (step.state !== "done") continue;
    if (
      step.tool === "artifacts" &&
      step.input.op === "import" &&
      output?.localImport &&
      output.source &&
      output.bundle &&
      output.gallery
    ) {
      checked =
        (output.fromChrome
          ? "Chrome · Stitch"
          : output.fromStitch
            ? "Stitch"
            : uiText("本地导入")) +
        uiText(" · 静态页面已加载 ") +
        output.loaded +
        " / " +
        output.pageCount;
      files.set(
        output.source,
        output.fromChrome
          ? uiText("Stitch 原始下载")
          : output.fromStitch
            ? uiText("Stitch 页面文件")
            : uiText("导入的原包"),
      );
      files.set(output.bundle, uiText("网页源码包"));
      files.set(output.gallery, uiText("单文件离线预览"));
      galleries.add(output.gallery);
      for (const file of [output.source, output.gallery, output.bundle])
        local.add(file);
    }
    if (step.tool === "browser" && output?.path)
      files.set(
        output.path,
        step.input.op === "save_html" ? uiText("网页副本") : uiText("原始下载"),
      );
    if (
      step.tool === "artifacts" &&
      output?.path &&
      ["zip", "index"].includes(String(step.input.op))
    ) {
      const gallery = step.input.op === "index";
      if (gallery) galleries.add(output.path);
      files.set(
        output.path,
        gallery ? uiText("单文件离线预览") : uiText("网页源码包"),
      );
    }
    if (
      step.tool === "write_file" &&
      typeof step.input?.path === "string" &&
      /\.html?$/i.test(step.input.path)
    )
      files.set(step.input.path, uiText("HTML 页面"));
  }
  if (
    !browserTask &&
    !files.size &&
    !checked &&
    !steps.some((s) => s.tool === "artifacts" && s.state === "done")
  )
    return null;
  async function importZip(stitch?: StitchRequest) {
    if (pending) return;
    setPending(true);
    setRecovering(true);
    setFeedback(
      stitch?.useChrome
        ? uiText("正在使用已登录的 Chrome 全选导出。请保留 Stitch 项目标签页。")
        : stitch
          ? uiText("正在从 Stitch 读取页面，完成后会在本机验证。")
          : uiText("选择网站导出的 ZIP 后，将在本机解压、验证并打包。"),
    );
    try {
      const result = await api<{
        gallery: string;
        pageCount: number;
        loaded: number;
      } | null>(
        stitch?.useChrome
          ? "exportStitchChrome"
          : stitch
            ? "exportStitch"
            : "importWebZip",
        { mid, ...stitch },
      );
      if (!result) {
        setFeedback("");
        return;
      }
      await refresh();
      setFeedback(
        uiText("已导入 ") +
          result.pageCount +
          uiText(" 页，静态检查已加载 ") +
          result.loaded +
          uiText(" 页。"),
      );
      if (view.current?.isConnected && !view.current.closest("[inert]")) {
        showWebPreview({
          mid,
          path: result.gallery,
          gallery: true,
          local: true,
        });
      }
    } catch (error) {
      setFeedback(feedback(String(error)));
    } finally {
      setRecovering(false);
      setPending(false);
    }
  }
  async function deliver(path?: string) {
    setFeedback("");
    setPending(true);
    try {
      const saved = await api<boolean | null>(
        path ? "saveWebFile" : "webTaskFolder",
        {
          mid,
          path,
          gallery: !!path && galleries.has(path),
          local: path ? local.has(path) : !!local.size,
        },
      );
      if (saved) setFeedback(uiText("文件已保存"));
    } catch (error) {
      setFeedback(feedback(String(error)));
    } finally {
      setPending(false);
    }
  }
  const rows = Array.from(files).reverse();
  return (
    <section
      className="webFiles"
      aria-label={uiText("网页导出成果")}
      ref={view}
    >
      <header>
        <strong>{uiText("网页成果")}</strong>
        <small>{checked}</small>
        {files.size > 0 && (
          <button disabled={pending} onClick={() => void deliver()}>
            <FolderOpen />
            {uiText("打开目录")}
          </button>
        )}
        {stitchProject && browserTask && (
          <StitchExport
            projectId={stitchProject}
            pending={pending}
            submit={importZip}
          />
        )}
        {browserTask && (
          <button
            disabled={pending}
            title={uiText("在本机解压并验证，不发送给模型")}
            onClick={() => void importZip()}
          >
            <FileArchive />
            {uiText("导入网站 ZIP")}
          </button>
        )}
      </header>
      {!files.size && (
        <p className="webImportNote">
          {uiText(
            "还没有导出文件。已有网站导出的 ZIP 时，可以在本机生成预览和源码包，无需重新登录。",
          )}
        </p>
      )}
      {rows.slice(0, all ? rows.length : 4).map(([path, label]) => (
        <div key={path}>
          {/\.zip$/i.test(path) ? <FileArchive /> : <FileCode2 />}
          <span title={path}>
            <bdi>
              {galleries.has(path) ? "页面总览.html" : path.split("/").pop()}
            </bdi>
            <small>{label}</small>
          </span>
          {/\.html?$/i.test(path) && (
            <button
              disabled={pending}
              title={uiText("在右侧打开离线预览")}
              onClick={() =>
                showWebPreview({
                  mid,
                  path,
                  gallery: galleries.has(path),
                  local: local.has(path),
                })
              }
            >
              {uiText("预览")}
            </button>
          )}
          <button
            disabled={pending}
            title={uiText("另存 ") + path}
            onClick={() => void deliver(path)}
          >
            <Download />
            {uiText("另存为")}
          </button>
        </div>
      ))}
      {rows.length > 4 && (
        <button onClick={() => setAll(!all)}>
          {all
            ? uiText("收起")
            : uiText("查看全部 ") + rows.length + uiText(" 个文件")}
        </button>
      )}
      {!importing && actionFeedback && <p role="status">{actionFeedback}</p>}
    </section>
  );
}

export function ProjectRun({
  mid,
  state,
  created,
  elapsed,
  children,
}: ProjectRunProps) {
  const [run, setRun] = useState<Run | null>();
  const [recovering, setRecovering] = useState(false);
  const watchImport = recovering || !!run?.importProgress;
  const [view, setView] = useState<RunView>(
    () => recentViews.get(mid) || { expanded: false, details: {} },
  );
  const { expanded, details } = view;
  const summaryOnly = state !== "running" && !expanded;
  const panelId = useId();
  const [undoError, setUndoError] = useState("");
  useEffect(() => {
    recentViews.delete(mid);
    recentViews.set(mid, view);
    if (recentViews.size > 80)
      recentViews.delete(recentViews.keys().next().value!);
  }, [mid, view]);
  const [error, setError] = useState("");
  const [pending, setPending] = useState<number>();
  const reload = useRef<() => Promise<void>>(async () => {});
  const lock = useRef(false);
  useEffect(() => {
    let alive = true,
      active = state === "running";
    let eventTimer: number | undefined;
    let unlisten: (() => void) | undefined;
    // Keep the previous file previews local to this task while polling a call.
    let previous: Run | undefined;
    const refresh = projectRefresh(async () => {
      try {
        const next = await api<Run | ProgressUpdate | null>("agentStatus", {
          mid,
          summaryOnly,
          knownCall:
            previous?.steps.at(-1)?.input.op === "import"
              ? undefined
              : previous?.progress?.call,
          fromSeq: previous?.active ? previous.steps.at(-1)?.seq : undefined,
        });
        if (!alive) return;
        if (!next) {
          previous = undefined;
          active = false;
          setRun(null);
          setError("");
          return;
        }
        if (next.unchanged) {
          if (!previous || previous.progress?.call !== next.progress.call) {
            previous = undefined;
            throw Error(uiText("项目进度已变化，请重新读取。"));
          }
          previous = {
            ...previous,
            active: next.active,
            progress: next.progress,
          };
        } else if (next.fromSeq) {
          const last = previous?.steps.at(-1);
          if (
            !previous ||
            !last ||
            last.seq !== next.fromSeq ||
            next.steps[0]?.id !== last.id
          ) {
            previous = undefined;
            throw Error(uiText("执行记录已变化，请重新读取。"));
          }
          previous = {
            ...next,
            steps: previous.steps.slice(0, -1).concat(next.steps),
          };
        } else {
          previous = next;
        }
        active = previous.active;
        setRun(previous);
        setError("");
      } catch (reason) {
        if (alive) setError(feedback(String(reason)));
      }
    });
    reload.current = refresh.request;
    void refresh.request();
    // Observe a finished message only while a recovery export is running.
    // Do not register an event listener and a timer for every old message.
    if (state !== "running" && !watchImport) {
      return () => {
        alive = false;
        refresh.dispose();
      };
    }
    void listen<{ mid: number }>("agent-event", ({ payload }) => {
      if (!alive || payload.mid !== mid || eventTimer !== undefined) return;
      eventTimer = window.setTimeout(() => {
        eventTimer = undefined;
        void refresh.request();
      }, 100);
    })
      .then((off) => {
        if (alive) unlisten = off;
        else off();
      })
      .catch((reason) => {
        if (alive) setError(feedback(String(reason)));
      });
    const timer = window.setInterval(() => {
      if ((active || watchImport) && refresh.idle()) void refresh.request();
    }, 2000);
    return () => {
      alive = false;
      refresh.dispose();
      unlisten?.();
      window.clearTimeout(eventTimer);
      window.clearInterval(timer);
    };
  }, [mid, state, summaryOnly, watchImport]);

  async function act(
    step: Step,
    allow?: boolean,
    importZip = false,
    stitch?: StitchRequest,
  ) {
    if (lock.current) return;
    lock.current = true;
    setPending(step.id);
    setUndoError("");
    setError("");
    try {
      if (allow === undefined) {
        const recovery = step.state === "interrupted" || step.state === "error";
        if (
          !(await confirm(
            uiText(
              "{0}\n\n涉及文件：\n{1}\n\n如文件在此后又被修改，将拒绝撤销，请先撤销后续相关步骤或手动检查。终端命令产生的改动不包含在此操作中。",
              recovery
                ? uiText(
                    "这一步曾中断或失败，将先核对实际文件，再尝试恢复操作前的内容。",
                  )
                : uiText(
                    "将恢复这一步修改前的文件内容。本步新建的文件会被删除，删除的文件会被恢复。",
                  ),
              (step.changes || []).map((change) => change.path).join("\n"),
            ),
            {
              title: recovery
                ? uiText("核对并恢复文件")
                : uiText("撤销文件改动"),
              confirmLabel: recovery
                ? uiText("核对并恢复")
                : uiText("确认撤销"),
            },
          ))
        )
          return;
        await api("agentUndo", { mid, step: step.id });
      } else
        await api("agentApprove", {
          mid,
          step: step.id,
          allow,
          importZip,
          ...stitch,
        });
      await reload.current();
    } catch (reason) {
      setError(feedback(String(reason)));
    } finally {
      lock.current = false;
      setPending(undefined);
    }
  }

  const steps = run?.steps ?? [];
  const active = state === "running" && (run?.active ?? true);
  const last = steps.at(-1);
  const stepCount = run?.overview?.total ?? steps.length;
  const childSteps =
    run?.overview?.childSteps ??
    steps.reduce(
      (total, step) =>
        total +
        (step.tool === "delegate"
          ? delegateChildren(step.input, step.output).reduce(
              (sum, child) => sum + child.steps,
              0,
            )
          : 0),
      0,
    );
  const waiting = active && last?.state === "waiting";
  const progress = active ? run?.progress : null;
  const status = active ? projectStatus(progress, last) : null;
  const liveChildren =
    last?.tool === "delegate" && last.state === "running"
      ? delegateChildren(last.input, last.output)
      : [];
  const liveCounts = subagentCounts(liveChildren, !!progress?.paused);
  const delegateStatus =
    active && !progress?.paused && liveCounts.running > 0
      ? uiText("{0} 个子任务运行中", liveCounts.running)
      : null;
  const root = displayProjectPath(run?.root || "");
  const summary = useMemo(
    () => (run && !active ? summarizeProjectChanges(run.steps) : null),
    [run, active],
  );
  const canUndo = useMemo(() => {
    if (
      !summary?.stepIds.length ||
      summary.files.some((f) => f.patches?.length)
    )
      return false;
    const undoable = new Set(steps.filter((s) => s.canUndo).map((s) => s.id));
    return summary.stepIds.every((id) => undoable.has(id));
  }, [summary, steps]);
  const failures =
    run?.overview?.failures ??
    steps.filter(
      (step) => step.state === "error" || step.state === "interrupted",
    ).length;
  const needsRecovery = steps.some(
    (s) => s.canUndo && ["error", "interrupted"].includes(s.state),
  );
  const past = run?.overview ? [] : waiting ? steps.slice(0, -1) : steps;
  const isOpen = (step: Step) =>
    details[step.id] ??
    view.allDetails ??
    (step.state === "running" || step.state === "approved");
  const allOpen = past.length > 0 && past.every(isOpen);
  const visible = expanded ? past : active && !waiting ? past.slice(-1) : [];

  async function undoTurn() {
    if (!summary || !canUndo || lock.current || active) return;
    lock.current = true;
    setUndoError("");
    try {
      if (
        !(await confirm(
          uiText(
            "将恢复以下文件在本轮开始前的内容，包括删除本轮新建的文件。\n\n",
          ) +
            summary.files.map((file) => file.path).join("\n") +
            uiText(
              "\n\n如果文件后来又被修改，应用会拒绝撤销。终端命令造成的改动不会撤销。",
            ),
          {
            title: uiText("撤销本轮文件改动？"),
            confirmLabel: uiText("确认撤销"),
          },
        ))
      )
        return;
      setPending(-1);
      await api("agentUndoAll", { mid, steps: summary.stepIds });
      await reload.current();
    } catch (reason) {
      setUndoError(feedback(String(reason)));
      await reload.current();
    } finally {
      lock.current = false;
      setPending(undefined);
    }
  }

  function browserPanel(step: Step) {
    const names: Record<string, string> = {
      open: uiText("打开网页"),
      open_external: uiText("打开网页"),
      open_chrome: uiText("打开网页"),
      login: uiText("手动登录或验证"),
      download: uiText("下载文件"),
      save_html: uiText("保存静态网页"),
      tabs: uiText("列出标签页"),
      switch: uiText("切换标签页"),
      snapshot: uiText("读取页面"),
      click: uiText("点击元素"),
      fill: uiText("填写内容"),
      scroll: uiText("滚动页面"),
      back: uiText("返回上一页"),
      forward: uiText("前往下一页"),
      reload: uiText("刷新页面"),
      close: uiText("关闭标签页"),
    };
    const op = typeof step.input?.op === "string" ? step.input.op : "";
    const known = Object.prototype.hasOwnProperty.call(names, op);
    const name = known ? names[op] : uiText("浏览器操作");
    const external = op === "open_external" || op === "open_chrome";
    const opening = external || op === "open";
    const origin =
      typeof step.input?.origin === "string" ? step.input.origin : "";
    const waitingForReview = active && step.state === "waiting";
    const candidate = waitingForReview ? step.browserReview : undefined;
    const tabId =
      typeof step.input?.tabId === "number" ? step.input.tabId : undefined;
    // Approval must use the live native plan, not the model's description
    // or the redacted history receipt. External opens never own a WebView tab.
    const sameOrigin =
      !!origin &&
      candidate &&
      candidate.op !== "tabs" &&
      candidate.op !== "close" &&
      candidate.origin === origin;
    const correctTarget = external
      ? step.input?.tabId === undefined &&
        candidate?.tabId === undefined &&
        sameOrigin
      : op === "tabs" ||
        (tabId && candidate?.tabId === tabId && (op === "close" || sameOrigin));
    const review =
      known &&
      candidate?.tool === "browser" &&
      candidate.op === op &&
      correctTarget
        ? candidate
        : undefined;
    function matchesOpenUrl(raw: unknown) {
      if (typeof raw !== "string" || !origin) return false;
      try {
        const url = new URL(raw);
        return (
          (url.protocol === "https:" || url.protocol === "http:") &&
          !url.username &&
          !url.password &&
          url.origin === origin
        );
      } catch {
        return false;
      }
    }
    const target =
      review?.op === "click" ||
      review?.op === "download" ||
      review?.op === "fill"
        ? review.target
        : undefined;
    const openUrl =
      review?.op === "open" ||
      review?.op === "open_external" ||
      review?.op === "open_chrome"
        ? review.url
        : undefined;
    const ready = Boolean(
      review &&
      (!opening || matchesOpenUrl(openUrl)) &&
      (review.op !== "fill" || typeof review.text === "string") &&
      (review.op !== "scroll" ||
        review.direction === "up" ||
        review.direction === "down") &&
      ((review.op !== "click" &&
        review.op !== "fill" &&
        review.op !== "download") ||
        (target?.id &&
          target.label &&
          target.role &&
          (review.op !== "fill" || target.editable))),
    );
    const data = (step.output ?? {}) as Record<string, unknown>;
    const hints: Record<string, string> = {
      open_chrome: uiText(
        "仅把此地址交给正在运行的 Google Chrome，用现有登录环境打开。普通打开不会向 AI 提供页面内容。",
      ),
      open_external: uiText(
        "将在电脑的系统默认浏览器中打开此地址，可使用该浏览器已有的登录环境。不会创建 LeysenaAI 内置窗口，AI 无法读取或控制该页面。",
      ),
      open:
        review?.op === "open" && review.reuse
          ? uiText("将回到右侧已打开的任务标签页，保留当前页面和登录进度。")
          : uiText(
              "将在右侧浏览器访问此地址。同一会话中已打开的任务页会优先复用。",
            ),
      login: uiText(
        "请在右侧原标签页完成登录或验证，回到目标页面后再点继续。确认后会把当前可见页面的快照发送给本轮模型。请勿在聊天中发送密码或验证码。",
      ),
      download: uiText(
        "仅允许此元素触发一次下载，保存到本会话的独立目录。请核对站点和按钮，下载内容可由本轮模型读取。",
      ),
      save_html: uiText(
        "将当前独立页面的静态副本保存在本会话目录，不包含完整应用逻辑。",
      ),
      snapshot: uiText(
        "批准后，当前页面的标题、可见文字和交互元素将发送给本轮模型。请先检查页面是否包含个人信息或其他敏感内容。",
      ),
      fill: uiText(
        "网页可能立即接收输入内容。请勿批准填写密码、验证码、密钥或其他敏感信息。",
      ),
      click: uiText(
        "点击可能提交表单、发布内容或改变账号状态。请在右侧核对目标，网页操作不能通过文件撤销恢复。",
      ),
      close: uiText("仅关闭指定标签页，未保存的网页内容可能丢失。"),
      tabs: uiText(
        "将本轮标签页的编号、站点和活动状态发送给模型，不含网页正文和完整网址。",
      ),
    };
    const hint =
      hints[op] ?? uiText("仅允许本次浏览器操作。读取页面内容需要另行批准。");
    return {
      ready,
      name,
      body: (
        <div className="projectBrowserPanel" data-browser-op={op}>
          <div className="projectBrowserHeading">
            <ShieldCheck aria-hidden="true" />
            <strong>
              {op === "open_chrome"
                ? "Google Chrome"
                : external
                  ? uiText("系统默认浏览器")
                  : uiText("内置浏览器")}{" "}
              · {name}
              {!external && tabId ? " #" + tabId : ""}
            </strong>
            {waitingForReview && tabId && !opening && (
              <button type="button" onClick={() => showTaskTab(mid, tabId)}>
                {uiText("查看标签页")}
              </button>
            )}
          </div>
          {origin && (
            <div className="projectBrowserField">
              <small>
                {opening || op === "switch"
                  ? uiText("目标站点")
                  : uiText("当前站点")}
              </small>
              <bdi dir="ltr">{origin}</bdi>
            </div>
          )}
          {ready && openUrl && (
            <div className="projectBrowserField">
              <small>{uiText("完整访问地址")}</small>
              <pre className="projectRunOutput" dir="ltr">
                {openUrl}
              </pre>
            </div>
          )}
          {ready && target && (
            <div className="projectBrowserField">
              <small>
                {uiText("网页元素 #")}
                {target.id} · <bdi>{target.role}</bdi>
                {target.region && (
                  <>
                    {" "}
                    · <bdi>{target.region}</bdi>
                  </>
                )}
              </small>
              <strong>
                <bdi>{target.label}</bdi>
              </strong>
              {target.destination && (
                <small>
                  {uiText("链接目标：")}
                  <bdi dir="ltr">{target.destination}</bdi>
                </small>
              )}
            </div>
          )}
          {ready &&
            run?.mode === "web" &&
            run.stitchProject &&
            (op === "open" ||
              op === "login" ||
              op === "snapshot" ||
              (op === "open_chrome" &&
                typeof openUrl === "string" &&
                stitchProject(openUrl) === run.stitchProject)) && (
              <StitchExport
                chromeOnly={op === "open_chrome"}
                projectId={run.stitchProject}
                pending={pending !== undefined}
                submit={(request) => act(step, false, false, request)}
              />
            )}
          {ready &&
            run?.mode === "web" &&
            (op === "login" || (op === "open" && run.stitchProject)) && (
              <div className="webImportNote">
                {uiText(
                  "已有网站导出的 ZIP？选择后会改在本机生成预览和源码包，不发送给模型。",
                )}
                <button
                  type="button"
                  disabled={pending !== undefined}
                  onClick={() => void act(step, false, true)}
                >
                  {uiText("改用本地 ZIP")}
                </button>
              </div>
            )}
          {ready && review?.op === "fill" && (
            <div className="projectBrowserField">
              <small>{uiText("待填写内容")}</small>
              <pre className="projectRunOutput" dir="auto">
                {review.text === "" ? uiText("（清空输入框）") : review.text}
              </pre>
            </div>
          )}
          {ready && review?.op === "scroll" && (
            <small>
              {uiText("滚动方向：")}
              {review.direction === "up" ? uiText("向上") : uiText("向下")}
            </small>
          )}
          {waitingForReview &&
            (ready ? (
              <p className="projectRunHint">{hint}</p>
            ) : (
              <p className="projectRunCommandError" role="alert">
                {uiText(
                  "未获取到完整的浏览器审批详情，暂时无法批准。请等待刷新或拒绝本次操作。",
                )}
              </p>
            ))}
          {step.state === "done" && (op === "snapshot" || op === "login") && (
            <p className="projectRunHint">
              {uiText("已读取")}{" "}
              {typeof data.textChars === "number" ? data.textChars : 0}{" "}
              {uiText("个字符、")}
              {typeof data.elementCount === "number"
                ? data.elementCount
                : 0}{" "}
              {uiText("个交互元素")}
              {data.truncated === true ? uiText("（部分内容已截断）") : ""}
              {uiText("。 执行记录不保存网页正文。")}
            </p>
          )}
          {step.state === "done" && typeof data.path === "string" && (
            <p className="projectRunHint">
              {uiText("已保存到")} {data.path}
            </p>
          )}
          {step.state === "done" &&
            data.needs_snapshot === true &&
            !data.path && (
              <p className="projectRunHint">
                {uiText("已发出操作请求，页面实际结果需通过后续读取确认。")}
              </p>
            )}
          {typeof data.error === "string" && (
            <p className="projectRunCommandError">{feedback(data.error)}</p>
          )}
          {typeof data.message === "string" && (
            <p className="projectRunHint">{feedback(data.message)}</p>
          )}
        </div>
      ),
    };
  }

  function stepView(step: Step, position: number, pinned = false) {
    const open = pinned || isOpen(step);
    const toggle = pinned
      ? undefined
      : () =>
          setView((prev) => ({
            ...prev,
            details: { ...prev.details, [step.id]: !open },
          }));
    const browser = step.tool === "browser" ? browserPanel(step) : null;
    const delegate = step.tool === "delegate";
    const command =
      !browser &&
      !delegate &&
      (step.tool === "run_command" || typeof step.input?.command === "string");
    const changes = step.changes || [];
    const output = projectStepOutput(step.output);
    const problem = step.state === "error" ? projectStepProblem(output) : "";
    return (
      <div
        className="projectRunStep"
        data-agent-step={step.id}
        data-tool={step.tool}
        data-state={step.state}
        key={step.id}
        data-open={open}
      >
        <button
          type="button"
          className="projectStepToggle"
          onClick={toggle}
          aria-expanded={open}
          disabled={!toggle}
        >
          <span className="stepSeq">{position}</span>
          {step.state === "error" ? (
            <AlertCircle />
          ) : browser ? (
            <ShieldCheck />
          ) : delegate ? (
            <UsersRound />
          ) : command ? (
            <Terminal />
          ) : step.state === "done" ? (
            <Check />
          ) : (
            <Code2 />
          )}
          <span className="stepTitle">
            {step.title ||
              browser?.name ||
              (delegate ? uiText("子智能体协作") : step.tool)}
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
          {toggle && <ChevronRight aria-hidden="true" />}
        </button>
        {open && (
          <div className="projectRunStepBody">
            {browser ? (
              browser.body
            ) : delegate ? (
              <DelegateOutput
                step={step}
                output={output}
                paused={!!progress?.paused}
              />
            ) : command ? (
              <>
                <small>
                  {step.input?.cwd && step.input.cwd !== "."
                    ? uiText("项目子目录 {0}", String(step.input.cwd))
                    : uiText("项目根目录")}{" "}
                  {uiText("· 超时")} {String(step.input?.timeout_secs ?? 120)}{" "}
                  {uiText("秒")}
                </small>
                <CommandPreview command={step.input?.command} />
                {step.state === "waiting" && (
                  <p className="projectRunHint">
                    {uiText(
                      "命令可访问本机账号有权访问的文件，输出会发送给模型。命令造成的改动无法一键撤销。",
                    )}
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
                  {uiText("拒绝")}
                </button>
                <button
                  type="button"
                  className="primary"
                  disabled={
                    pending !== undefined ||
                    (browser !== null && !browser.ready)
                  }
                  onClick={() => void act(step, true)}
                >
                  <ShieldCheck />
                  {pending === step.id
                    ? uiText("正在提交…")
                    : browser
                      ? step.input.op === "login"
                        ? uiText("已完成登录，继续")
                        : uiText("允许本次{0}", browser.name)
                      : command
                        ? uiText("允许本次命令")
                        : delegate
                          ? uiText("允许本次分工")
                          : uiText("允许本次修改")}
                </button>
              </div>
            )}
            {!active && step.canUndo === true && !command && !delegate && (
              <div className="projectRunActions">
                <button
                  type="button"
                  className="outline"
                  disabled={pending !== undefined}
                  onClick={() => void act(step)}
                >
                  <RotateCcw />
                  {pending === step.id
                    ? uiText("正在撤销…")
                    : step.state === "done"
                      ? uiText("撤销此步文件改动")
                      : uiText("核对并恢复文件")}
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    );
  }
  if (run === null) return <>{children}</>;
  return (
    <>
      <section
        className="projectRun"
        aria-label={
          run?.mode === "web"
            ? uiText("网页任务运行记录")
            : uiText("项目编程运行记录")
        }
        data-agent-mid={mid}
        data-active={active}
      >
        <button
          type="button"
          className="projectRunToggle"
          aria-expanded={expanded}
          aria-controls={panelId}
          onClick={() =>
            setView((prev) => ({ ...prev, expanded: !prev.expanded }))
          }
          title={expanded ? uiText("收起执行记录") : uiText("展开执行记录")}
        >
          {waiting ? (
            <ShieldCheck />
          ) : progress?.paused ? (
            <Pause />
          ) : active ? (
            <LoaderCircle className="projectRunSpinner" />
          ) : null}
          {active && (
            <span
              className="projectLiveStatus"
              role="status"
              data-agent-phase={progress?.phase}
            >
              {progress?.phase === "waiting" &&
                !progress.paused &&
                !progress.retry &&
                status?.metrics && (
                  <img
                    className="projectWaitLogo"
                    src="/logo.png"
                    width={18}
                    height={18}
                    alt=""
                  />
                )}
              {delegateStatus || status?.label}
            </span>
          )}
          {!active && state !== "done" && state !== "running" && (
            <span>
              {state === "stopped" ? uiText("已停止") : uiText("未完成")}
            </span>
          )}
          <RunTime created={created} elapsed={elapsed} active={active} />
          {stepCount > 0 ? (
            <span>
              {stepCount} {uiText("步")}
              {childSteps > 0 && uiText(" · 子任务 {0} 步", childSteps)}
            </span>
          ) : (
            !active && (
              <span>{run ? uiText("未执行操作") : uiText("执行记录")}</span>
            )
          )}
          {!!failures && (
            <span className="projectFailures">
              {failures} {uiText("步异常")}
            </span>
          )}
          <ChevronRight aria-hidden="true" />
        </button>
        {active && status?.metrics && (
          <div
            className="projectRunProgress"
            aria-label={uiText("当前模型请求")}
          >
            {status.metrics.map((metric) => (
              <span key={metric}>{metric}</span>
            ))}
          </div>
        )}
        {status?.hint && (
          <small className="projectRunWaitHint">{status.hint}</small>
        )}
        <div id={panelId} className="projectTimeline" data-expanded={expanded}>
          {expanded && (
            <div className="projectRunToolbar">
              <div className="projectRunRoot" title={root}>
                {root}
              </div>
              {past.length > 0 && (
                <button
                  type="button"
                  className="projectDetailsToggle"
                  onClick={() =>
                    setView((prev) => ({
                      ...prev,
                      allDetails: !allOpen,
                      details: {},
                    }))
                  }
                >
                  {allOpen ? uiText("收起全部详情") : uiText("展开全部详情")}
                </button>
              )}
            </div>
          )}
          {expanded &&
            !error &&
            (!run || run.overview ? (
              <small className="projectRunEmpty" role="status">
                {uiText("正在读取执行记录…")}
              </small>
            ) : (
              !steps.length && (
                <small className="projectRunEmpty">
                  {uiText("本轮尚无项目操作。")}
                </small>
              )
            ))}
          {visible.length > 0 && (
            <div
              className="projectRunSteps"
              key={expanded ? "history" : "latest"}
              tabIndex={expanded ? 0 : undefined}
              aria-label={
                expanded ? uiText("全部执行步骤") : uiText("最近一步")
              }
            >
              {visible.map((step, index) =>
                stepView(step, expanded ? index + 1 : steps.length),
              )}
            </div>
          )}
        </div>
        {waiting && last && (
          <div className="projectApproval">
            {stepView(last, steps.length, true)}
          </div>
        )}
        {needsRecovery && !expanded && (
          <button
            className="projectRecovery"
            onClick={() =>
              setView({
                expanded: true,
                details: Object.fromEntries(
                  steps
                    .filter((s) => s.canUndo && s.state !== "done")
                    .map((s) => [s.id, true]),
                ),
              })
            }
          >
            {uiText("有中断的写入，核对并恢复文件")}
          </button>
        )}
        {error && (
          <div className="projectRunError" role="alert">
            <span>{error}</span>
            <button type="button" onClick={() => void reload.current()}>
              {uiText("重新读取")}
            </button>
          </div>
        )}
      </section>
      {children}
      {run?.importProgress && (
        <div className="webImportProgress">
          <span role="status">{feedback(run.importProgress.status)}</span>
          <button
            type="button"
            onClick={() =>
              void api("cancelWebImport", {
                mid,
                jobId: run.importProgress?.id,
              }).catch((e) => setError(feedback(String(e))))
            }
          >
            {uiText("停止导出")}
          </button>
        </div>
      )}
      {!active && run?.mode === "web" && (
        <WebFiles
          mid={mid}
          steps={steps}
          stitchProject={run.stitchProject}
          importing={!!run.importProgress}
          setRecovering={setRecovering}
          refresh={() => reload.current()}
        />
      )}
      {summary && (
        <ProjectFiles
          summary={summary}
          canUndo={canUndo && !needsRecovery}
          pending={pending !== undefined}
          onUndo={() => void undoTurn()}
          error={undoError}
        />
      )}
      {summary &&
        !summary.stepIds.length &&
        steps.some((s) => s.state === "undone") && (
          <small className="projectReverted">
            <RotateCcw />
            {uiText("本轮文件改动已撤销")}
          </small>
        )}
    </>
  );
}
