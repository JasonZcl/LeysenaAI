import { uiText } from "./language";
import type { StructuredPatchHunk } from "diff";
import { codeHighlighter } from "./code-highlight";
import "./code-highlight.css";

export function CodeReviewPatch({
  path,
  hunks,
}: {
  path: string;
  hunks: StructuredPatchHunk[];
}) {
  const last = hunks.at(-1);
  const digits = last
    ? String(
        Math.max(
          last.oldStart + last.oldLines - 1,
          last.newStart + last.newLines - 1,
        ),
      ).length
    : 1;
  const single = hunks.length === 1 && (!last?.oldLines || !last.newLines);
  // Deleted lines may open block comments which never existed in the new file.
  const oldCode = codeHighlighter(path);
  const newCode = codeHighlighter(path);
  return (
    <div
      className="projectPatch reviewPatch"
      tabIndex={0}
      role="region"
      aria-label={path + uiText(" 的差异")}
      style={
        { "--gutter-digits": Math.max(2, digits) + "ch" } as React.CSSProperties
      }
    >
      <div className="reviewCodeSheet">
        {hunks.map((hunk, index) => {
          let oldLine = hunk.oldStart,
            newLine = hunk.newStart;
          const previous = hunks[index - 1];
          const skipped =
            oldLine - (previous ? previous.oldStart + previous.oldLines : 1);
          return (
            <div className="reviewCodeHunk" key={index}>
              {skipped > 0 && (
                <div className="reviewCodeNote">
                  <span>
                    {uiText("⋯ 省略")} {skipped} {uiText("行")}
                  </span>
                </div>
              )}
              {hunk.lines.map((line, i) => {
                const sign = line[0];
                if (sign === "\\")
                  return (
                    <div key={i} className="reviewCodeNote">
                      <span>{uiText("文件末尾没有换行")}</span>
                    </div>
                  );
                const source = line.slice(1).replace(/\r$/, "");
                const before = sign === "+" ? null : oldLine++;
                const after = sign === "-" ? null : newLine++;
                const removed =
                  before == null
                    ? null
                    : oldCode(source, before === hunk.oldStart);
                const parts =
                  after == null
                    ? removed
                    : newCode(source, after === hunk.newStart);
                return (
                  <div key={i} className="reviewCodeRow" data-line={sign}>
                    <span className="reviewCodeGutter" aria-hidden="true">
                      {!single && <span>{before}</span>}
                      <span>{single ? (before ?? after) : after}</span>
                      <b>{sign}</b>
                    </span>
                    <code>
                      {parts?.map((part, k) =>
                        typeof part === "string" ? (
                          part
                        ) : (
                          <span key={k} data-syntax={part.syntax}>
                            {part.text}
                          </span>
                        ),
                      )}
                    </code>
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
}
