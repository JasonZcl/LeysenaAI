import { uiText } from "./language";
import { memo, useId, useState } from "react";
import { ChevronRight, FileDiff, RotateCcw } from "lucide-react";
import { structuredPatch } from "diff";
import type { FileChange, ProjectChangeSummary } from "./project-changes";
import { CodeReviewPatch } from "./code-highlight-diff";
import "./project-files.css";

// A diff may cover a very large generated file. Only build the view for
// expanded files, and keep the original snapshots available on timeout.
export const FileDiffBody = memo(function FileDiffBody({
  change,
  review = false,
}: {
  change: FileChange;
  review?: boolean;
}) {
  const { path, before, after } = change;
  const old = before ?? "",
    next = after ?? "";
  if (old === next)
    return (
      <p className="projectRunHint">
        {before == null
          ? uiText("新增空文件")
          : after == null
            ? uiText("删除空文件")
            : uiText("文件内容没有变化")}
      </p>
    );
  const patch =
    old.length + next.length <= 300000
      ? structuredPatch(path, path, old, next, undefined, undefined, {
          context: 3,
          timeout: 90,
        })
      : undefined;
  if (
    !patch ||
    patch.hunks.reduce((sum, h) => sum + h.lines.length, 0) > 2400
  ) {
    return (
      <div className="projectRunFullFiles">
        <small>{uiText("差异较大，可分别查看改动前后的文件。")}</small>
        {[before, after].map((text, i) => (
          <details key={i}>
            <summary>{i ? uiText("修改后") : uiText("修改前")}</summary>
            <pre className="projectRunOutput">
              {text == null
                ? uiText("（文件不存在）")
                : text || uiText("（空文件）")}
            </pre>
          </details>
        ))}
      </div>
    );
  }
  if (review) return <CodeReviewPatch path={path} hunks={patch.hunks} />;
  return (
    <div
      className="projectPatch"
      tabIndex={0}
      role="region"
      aria-label={path + uiText(" 的差异")}
    >
      {patch.hunks.map((hunk, index) => {
        let oldLine = hunk.oldStart,
          newLine = hunk.newStart;
        return (
          <div key={index} className="projectPatchHunk">
            {hunk.lines.map((line, i) => {
              const marker = line[0];
              if (marker === "\\")
                return (
                  <div key={i} className="projectPatchNote">
                    {uiText("文件末尾没有换行")}
                  </div>
                );
              return (
                <div key={i} data-line={marker}>
                  <span>{marker === "+" ? "" : oldLine++}</span>
                  <span>{marker === "-" ? "" : newLine++}</span>
                  <b>{marker}</b>
                  <code>{line.slice(1)}</code>
                </div>
              );
            })}
          </div>
        );
      })}
    </div>
  );
});

function LineCounts({
  added,
  removed,
}: Pick<ProjectChangeSummary, "added" | "removed">) {
  if (added == null || removed == null)
    return (
      <small title={uiText("文件太大或差异计算超时")}>
        {uiText("未统计行数")}
      </small>
    );
  return (
    <span
      className="projectCounts"
      aria-label={uiText("新增 {0} 行，删除 {1} 行", added, removed)}
    >
      <span>+{added.toLocaleString()}</span>
      <span>-{removed.toLocaleString()}</span>
    </span>
  );
}

type Props = {
  summary: ProjectChangeSummary;
  canUndo: boolean;
  pending: boolean;
  onUndo: () => void;
  error: string;
};

export function ProjectFiles({
  summary,
  canUndo,
  pending,
  onUndo,
  error,
}: Props) {
  const { files, added, removed, hasCommands } = summary;
  const [all, setAll] = useState(false);
  const [expanded, setExpanded] = useState<string[]>([]);
  const listId = useId();
  const showingAll =
    files.length > 0 && files.every((f) => expanded.includes(f.path));
  const visible = all ? files : files.slice(0, 3);
  const toggle = (path: string) =>
    setExpanded((old) =>
      old.includes(path) ? old.filter((x) => x !== path) : [...old, path],
    );
  if (!files.length) return null;
  return (
    <section className="projectFiles" aria-label={uiText("本轮文件改动")}>
      <header>
        <FileDiff aria-hidden="true" />
        <div className="projectFilesTitle">
          <strong>
            {uiText("已编辑")} {files.length} {uiText("个文件")}
          </strong>
          <LineCounts added={added} removed={removed} />
        </div>
        {canUndo && (
          <button
            type="button"
            disabled={pending}
            onClick={onUndo}
            data-action="undo-turn"
            title={uiText("撤销本轮项目工具写入的文件")}
          >
            {pending ? uiText("撤销中…") : uiText("撤销")}
            <RotateCcw aria-hidden="true" />
          </button>
        )}
        <button
          type="button"
          className="projectReview"
          aria-controls={listId}
          aria-expanded={showingAll}
          onClick={() => {
            setAll(!showingAll);
            setExpanded(showingAll ? [] : files.map((f) => f.path));
          }}
        >
          {showingAll ? uiText("收起更改") : uiText("查看更改")}
        </button>
      </header>
      {error && (
        <p className="projectFilesError" role="alert">
          {error}
        </p>
      )}
      <div id={listId} className="projectFilesList">
        {visible.map((file) => {
          const open = expanded.includes(file.path);
          return (
            <div key={file.path} className="projectFile">
              <button
                type="button"
                className="projectFileName"
                aria-expanded={open}
                onClick={() => toggle(file.path)}
                title={file.path}
              >
                <ChevronRight aria-hidden="true" />
                <span className="projectFilePath">{file.path}</span>
                {file.patches?.length ? (
                  <small>{uiText("分段")}</small>
                ) : file.before == null ? (
                  <small>{uiText("新增")}</small>
                ) : file.after == null ? (
                  <small>{uiText("删除")}</small>
                ) : null}
                <LineCounts added={file.added} removed={file.removed} />
              </button>
              {open &&
                (file.patches?.length ? (
                  <>
                    <small>
                      {uiText(
                        "文件在步骤间发生过其他改动，以下只列出本轮写入的差异。",
                      )}
                    </small>
                    {file.patches.map((patch, i) => (
                      <FileDiffBody key={i} change={patch} />
                    ))}
                  </>
                ) : (
                  <FileDiffBody change={file} />
                ))}
            </div>
          );
        })}
        {expanded.length > 0 && hasCommands && (
          <small className="projectFilesScope">
            {uiText(
              "仅统计项目工具写入的文件。终端命令产生的改动不在统计和撤销范围内。",
            )}
          </small>
        )}
      </div>
      {files.length > 3 && (
        <button
          type="button"
          className="projectMoreFiles"
          aria-expanded={all}
          aria-controls={listId}
          onClick={() => {
            if (all)
              setExpanded((paths) =>
                paths.filter((p) =>
                  files.slice(0, 3).some((f) => f.path === p),
                ),
              );
            setAll(!all);
          }}
        >
          {all
            ? uiText("收起文件列表")
            : uiText("再显示 {0} 个文件", files.length - 3)}
          <ChevronRight aria-hidden="true" />
        </button>
      )}
    </section>
  );
}
