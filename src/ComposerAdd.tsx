import { uiText } from "./language";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import {
  ArrowLeft,
  BookOpen,
  ChartNoAxesColumn,
  ChevronRight,
  ClipboardList,
  Ellipsis,
  FilePenLine,
  FileText,
  FolderCode,
  Globe,
  Image,
  LayoutTemplate,
  Link2,
  ListCollapse,
  Paperclip,
  Plus,
  Sparkles,
  type LucideIcon,
} from "lucide-react";
import { docsAccept, workflows } from "./core";
import { useComposerPopover } from "./use-composer-popover";

type Page = "add" | "more" | "templates";
type Entry = readonly [string, string, LucideIcon];
const primary: Entry[] = [
  ["file", "添加文件或图片", Paperclip],
  ["library", "引用资料库", BookOpen],
  ["search", "联网搜索", Globe],
  ["image", "绘图与编辑", Image],
  ["more", "更多", Ellipsis],
];
const more: Entry[] = [
  ["templates", "文档模板", LayoutTemplate],
  ["compute", "数据分析", ChartNoAxesColumn],
  ["web", "读取网页", Link2],
  ["auto", "智能工具", Sparkles],
];
const templates = [FileText, ClipboardList, ListCollapse, FilePenLine].map(
  (Icon, i): Entry => ["workflow-" + i, workflows[i], Icon],
);
const formats = ["PPT", "Word", "Excel", "PDF", "CSV"];

export function ComposerAdd({
  project,
  browserAvailable = false,
  attach,
  library,
  select,
  workflow,
}: {
  project: boolean;
  browserAvailable?: boolean;
  attach: (files: File[]) => void;
  library: () => void;
  select: (tool: string) => void;
  workflow: (index: number) => void;
}) {
  const { open, setOpen, trigger, panel, position, close } = useComposerPopover(
    236,
    "left",
  );
  const menuId = useId();
  const picker = useRef<HTMLInputElement>(null);
  const [page, setPage] = useState<Page>("add");
  const restore = useRef("");
  const items =
    page === "add" ? primary : page === "templates" ? templates : more;

  useEffect(() => {
    if (!open || !panel.current || position.visibility === "hidden") return;
    panel.current.scrollTop = 0;
    const target = restore.current || items[0][0];
    panel.current
      .querySelector<HTMLButtonElement>('[data-action="' + target + '"]')
      ?.focus({ preventScroll: true });
    restore.current = "";
  }, [open, items, panel, position.visibility]);

  function show() {
    setPage("add");
    setOpen(true);
  }
  function back() {
    restore.current = page;
    setPage(page === "templates" ? "more" : "add");
  }
  function choose(action: string) {
    if (action === "more" || action === "templates") return setPage(action);
    close(true);
    if (action === "file") picker.current?.click();
    else if (action === "library") library();
    else if (action.startsWith("workflow-")) workflow(Number(action.slice(9)));
    else select(action);
  }
  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    const buttons = [
      ...event.currentTarget.querySelectorAll<HTMLButtonElement>("button"),
    ];
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next: Record<string, number> = {
      ArrowDown: (i + 1) % buttons.length,
      ArrowUp: (i + buttons.length - 1) % buttons.length,
      Home: 0,
      End: buttons.length - 1,
    };
    if (Object.hasOwn(next, event.key)) {
      event.preventDefault();
      buttons[next[event.key]].focus();
    } else if (event.key === "ArrowLeft" && page !== "add") {
      event.preventDefault();
      back();
    } else if (event.key === "ArrowRight" && buttons[i]?.dataset.next) {
      event.preventDefault();
      buttons[i].click();
    }
  }
  function row([action, name, Icon]: Entry) {
    const next = action === "more" || action === "templates";
    return (
      <button
        type="button"
        role="menuitem"
        key={action}
        data-action={action}
        data-next={next || undefined}
        onClick={() => choose(action)}
      >
        <Icon aria-hidden="true" />
        {uiText(name)}
        {next && <ChevronRight aria-hidden="true" />}
      </button>
    );
  }
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="composeAdd"
        title={uiText("添加")}
        aria-label={uiText("添加")}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => (open ? close(true) : show())}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            show();
          }
        }}
      >
        <Plus aria-hidden="true" />
      </button>
      <input
        ref={picker}
        hidden
        multiple
        type="file"
        accept={docsAccept + ",image/jpeg,image/png"}
        onChange={(event) => {
          const files = Array.from(event.target.files || []);
          event.target.value = "";
          if (files.length) attach(files);
        }}
      />
      {open &&
        createPortal(
          <div
            ref={panel}
            id={menuId}
            role="menu"
            aria-label={uiText("添加")}
            className="composeAddMenu"
            style={position}
            onKeyDown={navigate}
          >
            {page !== "add" && (
              <button
                type="button"
                role="menuitem"
                className="composeBack"
                aria-label={uiText("返回上一级")}
                onClick={back}
              >
                <ArrowLeft aria-hidden="true" />
                {page === "more" ? uiText("更多") : uiText("文档模板")}
              </button>
            )}
            {items.map(row)}
            {page === "more" &&
              browserAvailable &&
              row(["browser", uiText("内置浏览器"), Globe])}
            {page === "more" &&
              project &&
              row(["code", uiText("代码工作区"), FolderCode])}
            {page === "templates" && (
              <div
                className="composeFormats"
                role="group"
                aria-label={uiText("文件格式")}
              >
                {formats.map((name, index) => (
                  <button
                    type="button"
                    role="menuitem"
                    key={name}
                    aria-label={uiText(workflows[index + 4])}
                    data-action={"workflow-" + (index + 4)}
                    onClick={() => choose("workflow-" + (index + 4))}
                  >
                    {name}
                  </button>
                ))}
              </div>
            )}
          </div>,
          document.body,
        )}
    </>
  );
}
