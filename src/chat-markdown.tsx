import { uiText } from "./language";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, Copy } from "lucide-react";
import { copy } from "./core";
import Markdown, { type Components, type ExtraProps } from "react-markdown";
import remarkGfm from "remark-gfm";
import { WebLink } from "./web-links";
import { remarkWebLinks } from "./web-url";
import { remarkReplyLabels } from "./reply-markdown";

function ChatCodeBlock({
  node,
  children,
}: ExtraProps & { children?: ReactNode }) {
  const block = useRef<HTMLPreElement>(null);
  const [status, setStatus] = useState<
    "idle" | "copying" | "copied" | "failed"
  >("idle");
  const code = node?.children[0];
  const classes =
    code?.type === "element" ? code.properties.className : undefined;
  const language = Array.isArray(classes)
    ? String(classes[0] || "").replace(/^language-/, "")
    : "";

  useEffect(() => {
    if (status !== "copied" && status !== "failed") return;
    const timer = window.setTimeout(() => setStatus("idle"), 2200);
    return () => window.clearTimeout(timer);
  }, [status]);

  async function copyCode() {
    if (!block.current || status === "copying") return;
    setStatus("copying");
    try {
      // Markdown appends one newline to each nonempty code fence.
      // Keep the user's indentation, blank lines and trailing spaces.
      await copy((block.current.textContent || "").replace(/\n$/, ""));
      setStatus("copied");
    } catch {
      setStatus("failed");
    }
  }

  return (
    <div className="chatCodeBlock">
      <div className="chatCodeBar">
        <span className="chatCodeLanguage" title={language || undefined}>
          {language || uiText("代码")}
        </span>
        <button
          type="button"
          className="chatCodeCopy"
          data-status={status}
          disabled={status === "copying"}
          onClick={() => void copyCode()}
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
                  : uiText("复制代码")}
          </span>
        </button>
      </div>
      <pre
        ref={block}
        tabIndex={0}
        role="region"
        aria-label={language || uiText("代码")}
      >
        {children}
      </pre>
    </div>
  );
}

const chatBlocks: Components = {
  pre: ChatCodeBlock,
  table: ({ children }) => (
    <div
      className="chatTableScroll"
      tabIndex={0}
      role="region"
      aria-label={uiText("表格")}
    >
      <table>{children}</table>
    </div>
  ),
};

export function MarkdownBody({
  body,
  chat = false,
}: {
  body: string;
  chat?: boolean;
}) {
  return (
    <div className="md">
      <Markdown
        remarkPlugins={[remarkGfm, remarkReplyLabels, remarkWebLinks]}
        components={{
          ...(chat && chatBlocks),
          img: ({ alt }) => <span>{alt || uiText("图片")}</span>,
          a: WebLink,
        }}
      >
        {body}
      </Markdown>
    </div>
  );
}
