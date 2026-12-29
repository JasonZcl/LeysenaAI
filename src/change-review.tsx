import { feedback } from "./native-feedback";
import { uiText } from "./language";
import { useEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import {
  ArrowRight,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Copy,
  FileCode2,
  FileDiff,
  FileJson,
  FileText,
  FolderGit2,
  GitBranch,
  List,
  Maximize2,
  Minimize2,
  RefreshCw,
  Search,
  WrapText,
  X,
} from "lucide-react";
import { api, copy } from "./core";
import { FileDiffBody } from "./project-files";
import type { FileChange } from "./project-changes";
import {
  changeLabel,
  filterFiles,
  reviewCounts,
  type GitSummary,
  type ReviewFile,
  type ReviewScope,
} from "./review-data";
import "./change-review.css";

export function ChangeNumbers({
  files,
  truncated,
}: {
  files: ReviewFile[];
  truncated?: boolean;
}) {
  const totals = useMemo(
    () => reviewCounts(files, truncated),
    [files, truncated],
  );
  if (!totals) return null;
  const hint = totals.partial
    ? uiText("只统计已读取的文本文件")
    : uiText("相对于本地 HEAD 的工作区增删行数");
  return (
    <span
      className="reviewNumbers"
      title={hint}
      aria-label={
        hint +
        uiText("，新增 ") +
        totals.added +
        uiText(" 行，删除 ") +
        totals.removed +
        uiText(" 行")
      }
    >
      <span>+{totals.added.toLocaleString()}</span>
      <span>−{totals.removed.toLocaleString()}</span>
      {totals.partial && <small>{uiText("部分")}</small>}
    </span>
  );
}

export function ReviewPath({ path }: { path: string }) {
  const split = path.lastIndexOf("/") + 1;
  const name = path.slice(split);
  const ext = name.split(".").pop()?.toLowerCase() || "";
  const Icon = /^(md|txt|rst)$/.test(ext)
    ? FileText
    : /^(json|yml|yaml)$/.test(ext)
      ? FileJson
      : FileCode2;
  return (
    <>
      <Icon className="reviewFileIcon" data-ext={ext} aria-hidden="true" />
      <span className="reviewPath" title={path}>
        {split > 0 && (
          <span dir="rtl">
            <bdi>{path.slice(0, split)}</bdi>
          </span>
        )}
        <strong>{name}</strong>
      </span>
    </>
  );
}

function FileNumbers({ file }: { file: ReviewFile }) {
  if (file.added == null || file.removed == null) return null;
  return (
    <span className="reviewNumbers">
      <span>+{file.added.toLocaleString()}</span>
      <span>−{file.removed.toLocaleString()}</span>
    </span>
  );
}

function CopyPath({ path }: { path: string }) {
  const [result, setResult] = useState("");
  useEffect(() => {
    if (!result) return;
    const timer = window.setTimeout(() => setResult(""), 1800);
    return () => window.clearTimeout(timer);
  }, [result]);
  const name =
    result === "ok"
      ? uiText("已复制")
      : result === "error"
        ? uiText("复制失败")
        : uiText("复制相对路径");
  return (
    <button
      title={name}
      aria-label={name}
      onClick={() => {
        void copy(path).then(
          () => setResult("ok"),
          () => setResult("error"),
        );
      }}
    >
      {result === "ok" ? <Check /> : <Copy />}
      {result === "error" && <span role="alert">{name}</span>}
    </button>
  );
}

type Snapshot = FileChange | { path: string; patches: FileChange[] };
function FileView({
  scope,
  id,
  file,
  revision,
  onRefresh,
}: {
  scope: ReviewScope;
  id: string;
  file: ReviewFile;
  revision: string;
  onRefresh: () => void;
}) {
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [error, setError] = useState("");
  useEffect(() => {
    let current = true;
    const op = scope === "workspace" ? "summaryGitDiff" : "summaryChatDiff";
    void api<Snapshot>(op, { id, path: file.path }).then(
      (result) => {
        if (!current) return;
        if (!result || result.path !== file.path) {
          setSnapshot(undefined);
          setError(uiText("文件状态已变化，请刷新更改。"));
          return;
        }
        setSnapshot(result);
        setError("");
      },
      (err) => {
        if (current) {
          setSnapshot(undefined);
          setError(feedback(String(err)));
        }
      },
    );
    return () => {
      current = false;
    };
  }, [scope, id, file.path, revision]);
  if (error)
    return (
      <div className="reviewNotice" role="status">
        <FileDiff />
        {error}
        <button onClick={onRefresh}>{uiText("刷新更改")}</button>
      </div>
    );
  if (!snapshot)
    return (
      <div className="reviewNotice" role="status">
        {uiText("正在读取差异…")}
      </div>
    );
  return (
    <div
      className="reviewContent"
      aria-label={file.path + uiText(" 的代码更改")}
    >
      {file.oldPath && (
        <div className="reviewCaption">
          {uiText("原路径")} {file.oldPath}
        </div>
      )}
      {"patches" in snapshot ? (
        <>
          <div className="reviewCaption">
            {uiText("文件在两次写入之间有其他修改，以下分段显示会话内的改动。")}
          </div>
          {snapshot.patches.map((change, i) => (
            <FileDiffBody change={change} key={i} review />
          ))}
        </>
      ) : (
        <FileDiffBody change={snapshot} review />
      )}
    </div>
  );
}

type Props = {
  chat: string;
  project: string;
  projectName: string;
  scope: ReviewScope;
  git?: GitSummary | null;
  error?: string;
  changes?: ReviewFile[];
  selectedPath?: string;
  revision: string;
  refreshing: boolean;
  onRefresh: () => void;
  onScope: (scope: ReviewScope, path?: string) => void;
  onClose: () => void;
};

export function ChangeReview({
  chat,
  project,
  projectName,
  scope,
  git,
  error,
  changes,
  selectedPath,
  revision,
  refreshing,
  onRefresh,
  onScope,
  onClose,
}: Props) {
  const isGit = scope === "workspace";
  const files = isGit ? git?.files : changes;
  const [listing, showList] = useState(false);
  const [filter, search] = useState("");
  const [wrap, setWrap] = useState(false);
  const [large, maximize] = useState(false);
  const [width, setWidth] = useState<number>();
  const pane = useRef<HTMLElement>(null);
  const fileButton = useRef<HTMLButtonElement>(null);
  const drag = useRef<{ left: number; width: number } | null>(null);
  const index = Math.max(
    0,
    files?.findIndex((f) => f.path === selectedPath) ?? 0,
  );
  const file = files?.[index];
  const length = files?.length ?? 0;
  const filtered = useMemo(
    () => filterFiles(files ?? [], filter),
    [files, filter],
  );
  const closeFiles = () => {
    showList(false);
    search("");
    fileButton.current?.focus({ preventScroll: true });
  };
  const choose = (path: string) => {
    onScope(scope, path);
    closeFiles();
  };
  const expandLabel = large ? uiText("还原更改面板") : uiText("放大更改面板");
  const listLabel = listing ? uiText("返回代码差异") : uiText("查看文件列表");
  const branch = git?.branch || uiText("分离的 HEAD");
  const upstream = git?.upstream;
  const branchHint = isGit
    ? uiText("相对本地 HEAD 的未提交更改，包含已暂存和未跟踪的文件")
    : uiText("仅显示本会话中项目工具已写入的文件");
  const resize = (value: number) => {
    const container = pane.current?.parentElement;
    const available =
      (container?.clientWidth ?? innerWidth) -
      (container?.querySelector(".side")?.clientWidth ?? 0);
    setWidth(Math.max(356, Math.min(value, available - 380)));
  };
  const begin = (e: PointerEvent<HTMLDivElement>) => {
    if (!pane.current || e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { left: e.clientX, width: pane.current.offsetWidth };
  };
  useEffect(() => {
    pane.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    showList(false);
    search("");
  }, [scope, selectedPath]);
  return (
    <>
      <button
        className="changeReviewBackdrop"
        aria-label={uiText("关闭更改预览")}
        onClick={onClose}
        tabIndex={-1}
      />
      <aside
        ref={pane}
        tabIndex={-1}
        aria-label={uiText("代码更改")}
        className="changeReview"
        data-large={large}
        style={
          width
            ? ({ "--review-width": width + "px" } as React.CSSProperties)
            : undefined
        }
        onKeyDown={(e) => {
          if (e.key !== "Escape") return;
          e.stopPropagation();
          if (listing) closeFiles();
          else if (large) maximize(false);
          else onClose();
        }}
      >
        {!large && (
          <div
            role="separator"
            aria-label={uiText("调整更改面板宽度")}
            aria-orientation="vertical"
            tabIndex={0}
            className="reviewResize"
            onPointerDown={begin}
            onPointerMove={(e) => {
              if (drag.current)
                resize(drag.current.width + drag.current.left - e.clientX);
            }}
            onLostPointerCapture={() => {
              drag.current = null;
            }}
            onDoubleClick={() => setWidth(undefined)}
            onKeyDown={(e) => {
              if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
                e.preventDefault();
                resize(
                  (pane.current?.offsetWidth || 460) +
                    (e.key === "ArrowLeft" ? 24 : -24),
                );
              }
            }}
          />
        )}
        <div className="reviewTop">
          <div className="reviewTitle">
            <FileDiff />
            {uiText("更改")}
          </div>
          <div className="grow" />
          <button
            title={uiText("刷新更改")}
            aria-label={uiText("刷新更改")}
            aria-busy={refreshing}
            disabled={refreshing}
            onClick={onRefresh}
          >
            <RefreshCw />
          </button>
          <button
            title={expandLabel}
            aria-label={expandLabel}
            onClick={() => maximize(!large)}
          >
            {large ? <Minimize2 /> : <Maximize2 />}
          </button>
          <button
            title={uiText("关闭更改")}
            aria-label={uiText("关闭更改")}
            onClick={onClose}
          >
            <X />
          </button>
        </div>
        <div className="reviewScopes">
          {git && chat ? (
            <div role="group" aria-label={uiText("更改范围")}>
              <button
                aria-pressed={isGit}
                onClick={() => !isGit && onScope("workspace")}
              >
                {uiText("工作区")}
              </button>
              <button
                aria-pressed={!isGit}
                onClick={() => isGit && onScope("conversation")}
              >
                {uiText("本会话")}
              </button>
            </div>
          ) : (
            <strong>{isGit ? uiText("工作区") : uiText("本会话")}</strong>
          )}
          <div className="grow" />
          {files && (
            <span className="reviewFileCount">
              {length}
              {isGit && git?.truncated ? "+" : ""} {uiText("个文件")}
            </span>
          )}
          {isGit && git && (
            <ChangeNumbers files={git.files} truncated={git.truncated} />
          )}
        </div>
        <div className="reviewTools">
          <div className="reviewBranch" title={branchHint}>
            {isGit && git ? (
              <>
                <GitBranch />
                <span>{branch}</span>
                {upstream && (
                  <>
                    <ArrowRight />
                    <span>{upstream}</span>
                  </>
                )}
              </>
            ) : (
              <>
                <FolderGit2 />
                <span>{projectName}</span>
              </>
            )}
          </div>
          <div className="grow" />
          <button
            title={listLabel}
            aria-label={listLabel}
            aria-pressed={listing}
            disabled={!length}
            onClick={() => (listing ? closeFiles() : showList(true))}
          >
            <List />
          </button>
          <button
            title={uiText("自动换行")}
            aria-label={uiText("自动换行")}
            aria-pressed={wrap}
            disabled={listing || !file}
            onClick={() => setWrap(!wrap)}
          >
            <WrapText />
          </button>
          {length > 1 && !listing && (
            <>
              <button
                title={uiText("上一个文件")}
                aria-label={uiText("上一个文件")}
                disabled={!index}
                onClick={() => choose(files![index - 1].path)}
              >
                <ChevronLeft />
              </button>
              <span className="reviewPage">
                {index + 1} / {length}
              </span>
              <button
                title={uiText("下一个文件")}
                aria-label={uiText("下一个文件")}
                disabled={index === length - 1}
                onClick={() => choose(files![index + 1].path)}
              >
                <ChevronRight />
              </button>
            </>
          )}
        </div>
        {error ? (
          <div role="alert" className="reviewNotice">
            {error}
            <button onClick={onRefresh}>{uiText("重新读取")}</button>
          </div>
        ) : !files && !(isGit && git === null) ? (
          <div className="reviewNotice">{uiText("正在读取更改…")}</div>
        ) : !file ? (
          <div className="reviewNotice">
            <FileDiff />
            {isGit
              ? git === null
                ? uiText("当前项目未使用 Git")
                : git?.truncated
                  ? uiText("部分路径已略过，没有可预览的更改")
                  : uiText("工作区没有未提交的更改")
              : uiText("本会话还没有写入文件")}
          </div>
        ) : (
          <>
            <div className="reviewFileHead">
              <button
                className="reviewCurrent"
                ref={fileButton}
                title={file.path}
                aria-expanded={listing}
                onClick={() => (listing ? closeFiles() : showList(true))}
              >
                {listing ? <ChevronUp /> : <ChevronDown />}
                <ReviewPath path={file.path} />
                {file.status && <small>{changeLabel(file.status)}</small>}
                <FileNumbers file={file} />
              </button>
              <CopyPath key={file.path} path={file.path} />
            </div>
            {listing ? (
              <div className="reviewChooser">
                <label>
                  <Search />
                  <input
                    autoFocus
                    aria-label={uiText("筛选更改文件")}
                    placeholder={uiText("搜索文件名或路径")}
                    value={filter}
                    onChange={(e) => search(e.target.value)}
                  />
                </label>
                <div className="reviewChoices">
                  {filtered.map((f) => (
                    <button
                      key={f.path}
                      aria-pressed={file.path === f.path}
                      title={f.path}
                      onClick={() => choose(f.path)}
                    >
                      <ReviewPath path={f.path} />
                      {f.status && <small>{changeLabel(f.status)}</small>}
                      <FileNumbers file={f} />
                    </button>
                  ))}
                  {!filtered.length && (
                    <p className="reviewNotice">{uiText("没有匹配的文件")}</p>
                  )}
                  {isGit && git?.truncated && (
                    <p className="reviewCaption">
                      {uiText("更改较多，当前仅显示部分文件。")}
                    </p>
                  )}
                </div>
              </div>
            ) : (
              <div
                key={scope + ":" + file.path}
                className={"reviewViewport" + (wrap ? " reviewWrapLines" : "")}
              >
                <FileView
                  scope={scope}
                  id={isGit ? project : chat}
                  file={file}
                  revision={revision}
                  onRefresh={onRefresh}
                />
              </div>
            )}
          </>
        )}
      </aside>
    </>
  );
}
