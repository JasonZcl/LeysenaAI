import { uiText } from "./language";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { listen } from "@tauri-apps/api/event";
import {
  Check,
  CheckCircle2,
  ChevronRight,
  CircleDashed,
  Copy,
  FileText,
  GitBranch,
  Image as ImageIcon,
  ListFilter,
  MessageSquareDiff,
  Plus,
  RefreshCw,
  Settings2,
  X,
  UsersRound,
  Clock3,
} from "lucide-react";
import {
  api,
  copy,
  labels,
  type Attachment,
  type Folder,
  type Picture,
} from "./core";
import {
  storedFiles,
  storedPictures,
  type StoredAttachments,
} from "./stored-attachments";
import { ChangeNumbers, ChangeReview, ReviewPath } from "./change-review";
import { reviewCounts, type GitSummary, type ReviewScope } from "./review-data";
import { createSummaryQuery, type SummaryState } from "./summary-query";
import {
  subagents,
  subagentStatus,
  subagentCounts,
  subagentRounds,
  subagentDisplayOrder,
  subagentResultPlaceholder,
  type Subagent,
} from "./subagents";
import "./chat-summary.css";
import { ChildProgress } from "./ChildProgress";

type Source = {
  mid: number;
  kind: "image" | "file";
  ordinal: number;
  name: string;
};
type PathEntry = { path: string; mid: number };
type ProjectTask = {
  mid: number;
  state: string;
  title: string;
  steps: number;
  finished: number;
  currentStep: string | null;
  stepState: string | null;
};
type Activity = {
  runs: ProjectTask[];
  paths: PathEntry[];
  changes: PathEntry[];
  children?: Subagent[];
};
type Preview = { pictures: Picture[]; files: Attachment[] };
type SummaryProps = {
  id: string;
  project?: Folder;
  lastMid?: number;
  runningMid?: number;
  paused: boolean;
  onAddSource: () => void;
  onPreview: (preview: Preview) => void;
  onOpenReview?: () => void;
};

const sections = [
  { id: "changes", label: "更改" },
  { id: "agents", label: "项目任务" },
  { id: "children", label: "子智能体" },
  { id: "sources", label: "来源" },
] as const;
type SectionId = (typeof sections)[number]["id"];
const visibilityKey = "leysena.chatSummary.hidden";

function preference(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function savePreference(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // A storage restriction must not prevent using the panel.
  }
}
function initialHidden(): SectionId[] {
  try {
    const stored: unknown = JSON.parse(preference(visibilityKey) || "[]");
    if (Array.isArray(stored)) {
      return sections.map((s) => s.id).filter((id) => stored.includes(id));
    }
  } catch {
    // Ignore malformed preferences from an earlier installation.
  }
  return [];
}

type Selection = { scope: ReviewScope; path?: string };
export function useChatSummary(props: SummaryProps) {
  const key = JSON.stringify([
    props.id,
    props.project?.id,
    props.project?.root,
  ]);
  const [popup, setPopup] = useState<string>();
  const [review, select] = useState<Selection & { key: string }>();
  const trigger = useRef<HTMLButtonElement>(null);
  const anchor = useRef<HTMLDivElement>(null);
  const open = popup === key;
  const selected = review?.key === key ? review : undefined;
  useEffect(() => {
    setPopup((previous) => (previous === key ? previous : undefined));
    select((previous) => (previous?.key === key ? previous : undefined));
  }, [key]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      if (
        event.target instanceof Node &&
        !anchor.current?.contains(event.target)
      )
        setPopup(undefined);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      setPopup(undefined);
      trigger.current?.focus({ preventScroll: true });
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", escape, true);
    };
  }, [open]);
  const close = () => {
    setPopup(undefined);
    trigger.current?.focus({ preventScroll: true });
  };
  return {
    dismissReview: () => select(undefined),
    button: (
      <div ref={anchor} className="chatSummaryAnchor">
        <button
          ref={trigger}
          className="chatSummaryTrigger"
          type="button"
          aria-label={open ? uiText("收起摘要") : uiText("展开摘要")}
          title={uiText("会话摘要与更改")}
          aria-expanded={open}
          aria-haspopup="dialog"
          aria-controls={open ? "chat-summary" : undefined}
          onClick={() => {
            if (!open) select(undefined);
            setPopup(open ? undefined : key);
          }}
        >
          <ListFilter aria-hidden="true" />
        </button>
      </div>
    ),
    panel:
      open || selected ? (
        <ChatSummary
          key={key}
          {...props}
          mount={open ? anchor.current : null}
          selected={selected}
          close={close}
          choose={(scope, path) => {
            props.onOpenReview?.();
            setPopup(undefined);
            select({ key, scope, path });
          }}
          closeReview={() => {
            select(undefined);
            close();
          }}
        />
      ) : null,
  };
}

function useSummaryQuery<T>(op: string, id: string, revision: string) {
  const [result, setResult] = useState<SummaryState<T>>({});
  const request = useRef<(() => Promise<void>) | undefined>(undefined);
  useEffect(() => {
    if (!id) {
      setResult({});
      return;
    }
    const query = createSummaryQuery(() => api<T>(op, { id }), setResult);
    request.current = query.refresh;
    return () => {
      query.close();
      request.current = undefined;
    };
  }, [op, id]);
  useEffect(() => {
    void request.current?.();
  }, [op, id, revision]);
  return result;
}

function SmallList<T>({
  items,
  render,
  limit = 3,
}: {
  items: T[];
  render: (item: T) => React.ReactNode;
  limit?: number;
}) {
  const [all, expand] = useState(false);
  return (
    <>
      {(all ? items : items.slice(0, limit)).map(render)}
      {items.length > limit && (
        <button
          className="summaryMore"
          aria-expanded={all}
          onClick={() => expand(!all)}
        >
          <ChevronRight />
          {all
            ? uiText("收起")
            : uiText("查看全部 ") + items.length + uiText(" 项")}
        </button>
      )}
    </>
  );
}

function SourcePath({
  path,
  onOpen,
}: {
  path: string;
  onOpen?: (path: string) => void;
}) {
  const [state, mark] = useState("");
  useEffect(() => {
    if (!state) return;
    const id = window.setTimeout(() => mark(""), 1800);
    return () => clearTimeout(id);
  }, [state]);
  return (
    <button
      className="summaryRow summaryReference"
      title={onOpen ? uiText("查看更改 ") + path : uiText("复制路径 ") + path}
      onClick={() =>
        onOpen
          ? onOpen(path)
          : void copy(path).then(
              () => mark(uiText("已复制")),
              () => mark(uiText("复制失败")),
            )
      }
    >
      <ReviewPath path={path} />
      {state ? (
        <small role="status">{state}</small>
      ) : onOpen ? (
        <ChevronRight />
      ) : (
        <Copy />
      )}
    </button>
  );
}

function TaskRow({ run, paused }: { run: ProjectTask; paused: boolean }) {
  const waiting = run.state === "running" && run.stepState === "waiting";
  const state = paused ? "paused" : waiting ? "waiting" : run.state;
  const status =
    waiting && !paused ? uiText("等待审批") : labels[state] || state;
  return (
    <div className="chatSummaryTask" data-state={state}>
      <div className="chatSummaryTaskTitle">
        <span className="chatSummaryDot" />
        <span title={run.title}>{run.title || uiText("项目任务")}</span>
        <small>{status}</small>
      </div>
      {run.currentStep && (
        <div className="chatSummaryStep" title={run.currentStep}>
          {run.stepState === "superseded" && uiText("已跳过 · ")}
          {run.currentStep}
        </div>
      )}
      <small className="chatSummaryStepCount">
        {run.steps
          ? uiText("已结束 {0} 步 · 已记录 {1} 步", run.finished, run.steps)
          : run.state === "running"
            ? uiText("正在准备项目操作")
            : uiText("没有项目操作记录")}
      </small>
    </div>
  );
}

function ChildText({ text, kind }: { text: string; kind: "task" | "result" }) {
  const [full, expand] = useState(false);
  const limit = 6000;
  return (
    <>
      <pre
        data-child-task={kind === "task" || undefined}
        data-child-result={kind === "result" || undefined}
        dir="auto"
      >
        {full ? text : text.slice(0, limit)}
        {!full && text.length > limit && "\n…"}
      </pre>
      {text.length > limit && (
        <button className="summaryMore" onClick={() => expand(!full)}>
          {full
            ? uiText("收起长内容")
            : kind === "result"
              ? uiText("显示完整结果")
              : uiText("显示完整分工")}
        </button>
      )}
    </>
  );
}

function ChildRow({
  child,
  paused,
  runningMid,
}: {
  child: Subagent;
  paused: boolean;
  runningMid?: number;
}) {
  const [open, setOpen] = useState(false);
  const status = subagentStatus(child, paused, runningMid);
  return (
    <details
      className="summaryChild"
      data-child-id={child.id}
      data-state={status.state}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>
        <span className="summaryChildIndicator" aria-hidden="true">
          {status.state === "queued" ? (
            <Clock3 className="summaryChildQueue" />
          ) : (
            <span className="summaryChildDot" />
          )}
        </span>
        <span className="summaryChildName">
          <strong title={child.name}>{child.name}</strong>
          {status.state === "running" && !!child.mid && (
            <ChildProgress mid={child.mid} id={child.id} />
          )}
          <span title={child.currentStep || child.task}>
            {child.currentStep || child.task || uiText("暂无分工说明")}
          </span>
        </span>
        <span className="summaryChildMeta">
          <span>{status.label}</span>
          <small>
            {child.steps} {uiText("步")}
          </small>
        </span>
        <ChevronRight aria-hidden="true" />
      </summary>
      {open && (
        <div className="summaryChildBody">
          <small>{uiText("分工")}</small>
          <ChildText
            text={child.task || uiText("未记录分工描述。")}
            kind="task"
          />
          <small>{uiText("结果")}</small>
          <ChildText
            text={child.result || subagentResultPlaceholder(child.state)}
            kind="result"
          />
        </div>
      )}
    </details>
  );
}

function ChildList({
  children,
  paused,
  runningMid,
}: {
  children: Subagent[];
  paused: boolean;
  runningMid?: number;
}) {
  const [limit, show] = useState(6);
  const ordered = useMemo(() => subagentDisplayOrder(children), [children]);
  return (
    <>
      <div className="summaryChildrenList" data-subagents-list>
        {ordered.slice(0, limit).map((child) => (
          <ChildRow
            key={child.id}
            child={child}
            paused={paused}
            runningMid={runningMid}
          />
        ))}
      </div>
      {limit < ordered.length && (
        <button
          className="summaryMore"
          data-subagents-more
          onClick={() => show((n) => n + 20)}
        >
          {uiText("再显示")} {Math.min(20, ordered.length - limit)}{" "}
          {uiText("项 · 共")} {ordered.length} {uiText("项")}
        </button>
      )}
      {limit > 6 && (
        <button
          className="summaryMore"
          data-subagents-collapse
          onClick={() => show(6)}
        >
          {uiText("收起列表")}
        </button>
      )}
    </>
  );
}

function ChatSummary({
  id,
  project,
  lastMid,
  runningMid,
  paused,
  onAddSource,
  onPreview,
  close,
  closeReview,
  mount,
  selected,
  choose,
}: SummaryProps & {
  mount: HTMLElement | null;
  selected?: Selection;
  choose: (scope: ReviewScope, path?: string) => void;
  close: () => void;
  closeReview: () => void;
}) {
  const [hidden, setHidden] = useState<SectionId[]>(initialHidden);
  const [settings, setSettings] = useState(false);
  const [childHistory, showChildHistory] = useState(false);
  const [revision, refresh] = useState(0);
  const [stepRevision, refreshSteps] = useState(0);
  const [gitRevision, refreshGit] = useState(0);
  const [previewError, setPreviewError] = useState(false);
  const [opening, setOpening] = useState("");
  const previewRequest = useRef(0);
  const visible = (key: SectionId) => !hidden.includes(key);
  const bound = project?.kind === "project" && !!project.root;
  const showGit = bound && (!!selected || visible("changes"));
  const activityId =
    visible("children") ||
    (project?.kind === "project" &&
      (!!selected || hidden.length < sections.length))
      ? id
      : "";
  const attachments = useSummaryQuery<Source[]>(
    "summaryAttachments",
    mount && visible("sources") ? id : "",
    String([lastMid, revision]),
  );
  const activity = useSummaryQuery<Activity>(
    "summaryActivity",
    activityId,
    String([lastMid, runningMid, revision, stepRevision]),
  );
  const git = useSummaryQuery<GitSummary | null>(
    "summaryGit",
    showGit && project ? project.id : "",
    String([runningMid, revision, gitRevision]),
  );
  const runs = activity.data?.runs ?? [];
  const changes = activity.data?.changes ?? [];
  const paths = activity.data?.paths ?? [];
  const children = useMemo(
    () => subagents(activity.data?.children),
    [activity.data?.children],
  );
  const childRounds = useMemo(
    () => subagentRounds(children, runningMid),
    [children, runningMid],
  );
  const childCounts = useMemo(
    () => subagentCounts(childRounds.current, paused, runningMid),
    [childRounds, paused, runningMid],
  );
  const sources = attachments.data ?? [];
  const sourceCount = sources.length + paths.length;
  const observedRuns = useRef(new Set<number>());
  useEffect(() => {
    if (mount)
      mount
        .querySelector<HTMLElement>("#chat-summary")
        ?.focus({ preventScroll: true });
    else setSettings(false);
  }, [mount]);
  useEffect(() => {
    observedRuns.current = new Set([
      ...(activity.data?.runs.map((r) => r.mid) ?? []),
      ...children.map((child) => child.mid),
    ]);
  }, [activity.data, children]);

  useEffect(() => {
    return () => {
      previewRequest.current += 1;
    };
  }, []);

  useEffect(() => {
    if (!showGit) return;
    const focus = () => refreshGit((n) => n + 1);
    window.addEventListener("focus", focus);
    return () => window.removeEventListener("focus", focus);
  }, [showGit]);

  useEffect(() => {
    if (!activityId) return;
    let disposed = false;
    let off: (() => void) | undefined;
    let timer: number | undefined;
    let gitTimer: number | undefined;
    void listen<{ mid: number }>("agent-event", ({ payload }) => {
      if (
        disposed ||
        (payload.mid !== runningMid &&
          payload.mid !== lastMid &&
          !observedRuns.current.has(payload.mid))
      )
        return;
      if (timer !== undefined) return;
      timer = window.setTimeout(() => {
        timer = undefined;
        if (disposed) return;
        refreshSteps((n) => n + 1);
        if (!runningMid) refreshGit((n) => n + 1);
        else if (gitTimer === undefined) {
          // Coalesce step events during a long run, including changes made
          // by commands outside the file tools. Never poll a closed panel.
          gitTimer = window.setTimeout(() => {
            gitTimer = undefined;
            if (!disposed) refreshGit((n) => n + 1);
          }, 5500);
        }
      }, 350);
    }).then(
      (unlisten) => {
        if (disposed) unlisten();
        else off = unlisten;
      },
      () => {
        // The explicit refresh control remains available without events.
      },
    );
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      window.clearTimeout(gitTimer);
      off?.();
    };
  }, [activityId, runningMid, lastMid]);

  function toggleSection(key: SectionId) {
    const next = hidden.includes(key)
      ? hidden.filter((item) => item !== key)
      : [...hidden, key];
    setHidden(next);
    savePreference(visibilityKey, JSON.stringify(next));
  }

  async function preview(source: Source) {
    const token = ++previewRequest.current;
    setPreviewError(false);
    setOpening(`${source.mid}:${source.kind}:${source.ordinal}`);
    try {
      const [row] = await api<StoredAttachments[]>("attachments", {
        mid: source.mid,
      });
      if (token !== previewRequest.current) return;
      if (!row) throw new Error(uiText("附件已不存在"));
      if (source.kind === "image") {
        const picture = storedPictures(row.images).slots[source.ordinal];
        if (!picture) throw new Error(uiText("图片已损坏或不存在"));
        close();
        onPreview({ pictures: [picture], files: [] });
      } else {
        const file = storedFiles(row.files).slots[source.ordinal];
        if (!file) throw new Error(uiText("附件已损坏或不存在"));
        close();
        onPreview({ pictures: [], files: [file] });
      }
    } catch {
      if (token === previewRequest.current) setPreviewError(true);
    } finally {
      if (token === previewRequest.current) setOpening("");
    }
  }

  const refreshed = String([revision, gitRevision, runningMid]);
  const working = runs.filter((run) => run.state === "running").length;
  const completed = runs.filter((run) => run.state === "done").length;
  const failed = runs.filter((run) => run.state === "failed").length;
  const reload = () => refresh((value) => value + 1);
  const loading = git.loading || activity.loading || attachments.loading;
  const popover = (
    <section
      className="chatSummaryPopup"
      id="chat-summary"
      role="dialog"
      tabIndex={-1}
      aria-label={uiText("会话摘要")}
    >
      <div className="summaryBar">
        <strong>{settings ? uiText("显示内容") : uiText("会话摘要")}</strong>
        <div className="grow" />
        <button
          aria-label={uiText("刷新摘要")}
          title={uiText("刷新摘要")}
          aria-busy={loading}
          disabled={loading}
          onClick={reload}
        >
          <RefreshCw />
        </button>
        <button
          title={uiText("配置显示内容")}
          aria-label={uiText("配置显示内容")}
          aria-pressed={settings}
          onClick={() => setSettings(!settings)}
        >
          <Settings2 />
        </button>
        <button
          title={uiText("收起摘要")}
          aria-label={uiText("收起摘要")}
          onClick={close}
        >
          <X />
        </button>
      </div>
      <div className="summaryBody">
        {settings ? (
          <div className="summaryOptions">
            {sections.map(({ id: key, label }) => (
              <button
                key={key}
                data-summary-option={key}
                className="summaryRow"
                role="checkbox"
                aria-checked={visible(key)}
                onClick={() => toggleSection(key)}
              >
                <span>{uiText(label)}</span>
                <span className="summaryCheck">
                  {visible(key) && <Check />}
                </span>
              </button>
            ))}
            <button className="summaryMore" onClick={() => setSettings(false)}>
              {uiText("返回摘要")}
            </button>
          </div>
        ) : (
          <>
            {!sections.some((s) => visible(s.id)) && (
              <button className="summaryMore" onClick={() => setSettings(true)}>
                {uiText("选择需要显示的内容")}
              </button>
            )}
            {visible("changes") && project?.kind === "project" && (
              <div className="summaryGroup">
                <div className="summaryGroupLabel">{uiText("更改")}</div>
                {git.data && (
                  <button
                    className="summaryRow summaryRepo"
                    data-summary-scope="workspace"
                    onClick={() => choose("workspace")}
                    title={
                      project.name +
                      " · " +
                      (git.data.branch || uiText("分离的 HEAD")) +
                      uiText(" · 查看工作区未提交的更改")
                    }
                  >
                    <GitBranch />
                    <span className="summaryRepoText">
                      <strong>{project.name}</strong>
                      <span>·</span>
                      <span>{git.data.branch || uiText("分离的 HEAD")}</span>
                    </span>
                    {git.data.files.length ? (
                      reviewCounts(git.data.files) ? (
                        <ChangeNumbers
                          files={git.data.files}
                          truncated={git.data.truncated}
                        />
                      ) : (
                        <small>
                          {git.data.files.length} {uiText("个文件")}
                        </small>
                      )
                    ) : (
                      <small>
                        {git.data.truncated
                          ? uiText("部分已略过")
                          : uiText("无更改")}
                      </small>
                    )}
                    <ChevronRight />
                  </button>
                )}
                {git.error && (
                  <p className="summaryHint isError">{git.error}</p>
                )}
                {showGit && git.loading && git.data === undefined && (
                  <p className="summaryHint">{uiText("正在读取工作区…")}</p>
                )}
                {changes.length > 0 && (
                  <button
                    className="summaryRow"
                    data-summary-scope="conversation"
                    title={uiText("查看本会话内写入的文件")}
                    onClick={() => choose("conversation")}
                  >
                    <MessageSquareDiff />
                    <span>{uiText("本会话")}</span>
                    <small>
                      {changes.length} {uiText("个文件")}
                    </small>
                    <ChevronRight />
                  </button>
                )}
                {!changes.length && !git.data && !git.loading && !git.error && (
                  <p className="summaryHint">
                    {bound
                      ? uiText("本会话尚未修改项目文件")
                      : uiText("绑定项目目录后可查看本地更改")}
                  </p>
                )}
              </div>
            )}
            {visible("agents") && (runs.length > 0 || activity.error) && (
              <div className="summaryGroup" data-summary-section="agents">
                <div className="summaryGroupLabel">{uiText("项目任务")}</div>
                {activity.error && (
                  <p className="summaryHint isError">
                    {uiText("无法读取项目任务。")}
                  </p>
                )}
                {runs.length > 0 && (
                  <details className="summaryTasks">
                    <summary className="summaryRow">
                      {working ? (
                        <CircleDashed className="summaryWorking" />
                      ) : (
                        <CheckCircle2 />
                      )}
                      <span>
                        {[
                          working &&
                            (paused
                              ? uiText("暂停 ") + working
                              : uiText("进行中 ") + working),
                          completed && completed + uiText(" 已完成"),
                          failed && failed + uiText(" 失败"),
                        ]
                          .filter(Boolean)
                          .join(" · ") || uiText("最近任务")}
                      </span>
                      <small>{uiText("{0} 个", runs.length)}</small>
                      <ChevronRight />
                    </summary>
                    <SmallList
                      items={runs}
                      render={(run) => (
                        <TaskRow
                          key={run.mid}
                          run={run}
                          paused={paused && runningMid === run.mid}
                        />
                      )}
                    />
                  </details>
                )}
              </div>
            )}
            {visible("children") && (bound || children.length > 0) && (
              <div className="summaryGroup" data-summary-section="children">
                <div className="summaryGroupLabel">
                  <UsersRound aria-hidden="true" />
                  {uiText("子智能体")}{" "}
                  {childRounds.current.length > 0 && (
                    <span>{childRounds.current.length}</span>
                  )}
                </div>
                {activity.error && (
                  <p className="summaryHint isError">
                    {uiText("无法读取子智能体，请刷新。")}
                  </p>
                )}
                {!children.length && !activity.error && (
                  <p className="summaryHint" data-children-empty>
                    {activity.loading
                      ? uiText("正在读取子智能体…")
                      : uiText(
                          "模型分派子任务后，可在这里查看分工、进度与结果。",
                        )}
                  </p>
                )}
                {!!childRounds.current.length && (
                  <div
                    className="summaryChildCounts"
                    aria-label={uiText("本轮子智能体状态统计")}
                  >
                    <span>
                      {runningMid ? uiText("本轮") : uiText("最近一轮")}
                    </span>
                    <span data-subagent-count="running">
                      {uiText("运行中")} {childCounts.running}
                    </span>
                    <span data-subagent-count="queued">
                      {uiText("排队中")} {childCounts.queued}
                    </span>
                    {childCounts.paused > 0 && (
                      <span data-subagent-count="paused">
                        {uiText("已暂停")} {childCounts.paused}
                      </span>
                    )}
                    {childCounts.done > 0 && (
                      <span data-subagent-count="done">
                        {uiText("已完成")} {childCounts.done}
                      </span>
                    )}
                    {childCounts.failed > 0 && (
                      <span data-subagent-count="failed">
                        {uiText("失败")} {childCounts.failed}
                      </span>
                    )}
                    {childCounts.stopped > 0 && (
                      <span data-subagent-count="stopped">
                        {uiText("已停止")} {childCounts.stopped}
                      </span>
                    )}
                    {childCounts.interrupted > 0 && (
                      <span data-subagent-count="interrupted">
                        {uiText("已中断")} {childCounts.interrupted}
                      </span>
                    )}
                  </div>
                )}
                <ChildList
                  key={childRounds.mid}
                  children={childRounds.current}
                  paused={paused}
                  runningMid={runningMid}
                />
                {runningMid != null &&
                  !childRounds.current.length &&
                  children.length > 0 && (
                    <p className="summaryHint">
                      {uiText("本轮尚未分派子任务。")}
                    </p>
                  )}
                {childRounds.history.length > 0 && (
                  <details
                    className="summaryChildHistory"
                    data-subagent-history
                    onToggle={(event) =>
                      showChildHistory(event.currentTarget.open)
                    }
                  >
                    <summary>
                      <ChevronRight aria-hidden="true" />
                      {uiText("历史分工 ·")} {childRounds.history.length}{" "}
                      {uiText("项")}
                    </summary>
                    {childHistory && (
                      <ChildList
                        children={childRounds.history}
                        paused={false}
                      />
                    )}
                  </details>
                )}
              </div>
            )}
            {visible("sources") && (
              <div className="summaryGroup">
                <div className="summaryGroupLabel">
                  {uiText("来源")}{" "}
                  {sourceCount > 0 && <span>{sourceCount}</span>}
                  <div className="grow" />
                  <button
                    title={uiText("向输入框添加附件")}
                    aria-label={uiText("向输入框添加附件")}
                    onClick={() => {
                      close();
                      onAddSource();
                    }}
                  >
                    <Plus />
                  </button>
                </div>
                {(attachments.error || activity.error) && (
                  <p className="summaryHint isError">
                    {uiText("部分来源无法读取，请刷新。")}
                  </p>
                )}
                {previewError && (
                  <p className="summaryHint isError">
                    {uiText("无法打开该附件，请刷新。")}
                  </p>
                )}
                {!sourceCount && !attachments.error && !activity.error && (
                  <p className="summaryHint">
                    {attachments.loading || activity.loading
                      ? uiText("正在读取来源…")
                      : uiText("暂无附件或引用文件")}
                  </p>
                )}
                <SmallList
                  items={sources}
                  render={(source) => {
                    const key =
                      source.mid + ":" + source.kind + ":" + source.ordinal;
                    return (
                      <button
                        key={key}
                        className="summaryRow summaryAttachment"
                        title={uiText("预览 ") + source.name}
                        disabled={opening === key}
                        onClick={() => void preview(source)}
                      >
                        {source.kind === "image" ? <ImageIcon /> : <FileText />}
                        <span>{source.name}</span>
                        <ChevronRight />
                      </button>
                    );
                  }}
                />
                {sources.length > 0 && paths.length > 0 && (
                  <div className="summaryGroupLabel">{uiText("项目引用")}</div>
                )}
                <SmallList
                  items={paths}
                  render={(entry) => {
                    const from = changes.some((c) => c.path === entry.path)
                      ? "conversation"
                      : git.data?.files.some((f) => f.path === entry.path)
                        ? "workspace"
                        : undefined;
                    return (
                      <SourcePath
                        key={entry.path}
                        path={entry.path}
                        onOpen={from ? (path) => choose(from, path) : undefined}
                      />
                    );
                  }}
                />
              </div>
            )}
            {project?.kind !== "project" && !visible("sources") && (
              <p className="summaryHint">{uiText("当前会话没有关联项目。")}</p>
            )}
          </>
        )}
      </div>
    </section>
  );
  return (
    <>
      {mount && createPortal(popover, mount)}
      {selected && project && (
        <ChangeReview
          chat={id}
          project={project.id}
          projectName={project.name}
          scope={selected.scope}
          selectedPath={selected.path}
          changes={activity.data?.changes}
          git={git.data}
          error={selected.scope === "workspace" ? git.error : activity.error}
          revision={refreshed}
          refreshing={!!loading}
          onRefresh={reload}
          onScope={choose}
          onClose={closeReview}
        />
      )}
    </>
  );
}
