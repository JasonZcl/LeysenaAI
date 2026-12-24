import { useId, useLayoutEffect, useRef, useState } from "react";
import {
  ChevronDown,
  FolderClosed,
  MessageSquare,
  Pin,
  Search,
  X,
  type LucideIcon,
} from "lucide-react";
import { Modal } from "./dialogs";
import type { Chat, Folder } from "./core";
import { useRows } from "./views";
import { matchesCommand } from "./workspace-shortcuts";
import "./command-menu.css";

export type Command = {
  label: string;
  icon: LucideIcon;
  shortcut?: string;
  keywords?: string;
  run: () => void;
};

type Option = Command & { id: string; detail?: string; group: string };

export function CommandMenu({
  commands,
  folders,
  current,
  openChat,
  startChat,
  close,
}: {
  commands: Command[];
  folders: Folder[];
  current: string;
  openChat: (id: string) => void;
  startChat: (folder: string) => void;
  close: () => void;
}) {
  const [value, setValue] = useState("");
  const [choice, select] = useState("");
  const listId = useId();
  const list = useRef<HTMLDivElement>(null);
  const query = value.trim();
  // Keep the menu stable when a background task updates the sidebar.
  const { rows, more, load, loading, error } = useRows<Chat>(
    "chats",
    { q: query },
    0,
  );
  const options: Option[] = [];
  function addChats(chats: Chat[]) {
    for (const chat of chats)
      options.push({
        group: query ? "会话" : "最近会话",
        id: "chat:" + chat.id,
        label: chat.title,
        detail: chat.folderName || undefined,
        icon: chat.pinned ? Pin : MessageSquare,
        run: () => openChat(chat.id),
      });
  }
  if (!query) addChats(rows.filter((c) => c.id !== current).slice(0, 4));
  for (const command of commands) {
    if (matchesCommand(query, command.label, command.keywords ?? ""))
      options.push({
        ...command,
        group: "命令",
        id: "command:" + command.label,
      });
  }
  if (query) {
    for (const folder of folders) {
      const kind = folder.kind === "project" ? "项目" : "分组";
      if (matchesCommand(query, folder.name, kind))
        options.push({
          group: "项目与分组",
          id: "folder:" + folder.id,
          label: folder.name,
          detail: "在" + kind + "中新建对话",
          icon: FolderClosed,
          run: () => startChat(folder.id),
        });
    }
    addChats(rows);
    if (more)
      options.push({
        group: "会话",
        id: "more",
        label: "更多会话",
        icon: ChevronDown,
        run: load,
      });
  }

  // Track the option by ID so an async search cannot move a keyboard selection.
  const index = Math.max(
    0,
    options.findIndex((option) => option.id === choice),
  );
  const active = options[index];
  useLayoutEffect(() => {
    const node = list.current!;
    if (!choice) node.scrollTop = 0;
    else
      node
        .querySelector('[aria-selected="true"]')
        ?.scrollIntoView({ block: "nearest" });
  }, [choice, index, query]);
  function run(option: Option) {
    // Keep the last result in view when the next page replaces the button.
    if (option.id === "more") select(options[options.length - 2].id);
    else close();
    option.run();
  }

  return (
    <Modal title="搜索与命令" className="commandMenu" close={close}>
      <div className="commandSearch">
        <Search aria-hidden="true" />
        <input
          type="text"
          role="combobox"
          aria-label="搜索会话、项目或命令"
          aria-controls={listId}
          aria-expanded="true"
          aria-autocomplete="list"
          aria-activedescendant={active && listId + "-" + index}
          placeholder="搜索会话、项目或命令…"
          autoComplete="off"
          spellCheck={false}
          value={value}
          onChange={(event) => {
            setValue(event.target.value);
            select("");
          }}
          onKeyDown={(event) => {
            if (
              event.nativeEvent.isComposing ||
              event.keyCode === 229 ||
              !active
            )
              return;
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              const delta = event.key === "ArrowDown" ? 1 : -1;
              select(
                options[(index + delta + options.length) % options.length].id,
              );
            } else if (event.key === "Enter") {
              event.preventDefault();
              if (!event.repeat) run(active);
            }
          }}
        />
        <button type="button" title="关闭" aria-label="关闭" onClick={close}>
          <X />
        </button>
      </div>
      <div
        id={listId}
        ref={list}
        role="listbox"
        aria-label="搜索结果"
        className="commandList"
      >
        {options.map(
          ({ label, id, group, icon: Icon, detail, shortcut }, i) => (
            <div key={id} role="presentation">
              {options[i - 1]?.group !== group && (
                <div className="commandGroup" role="presentation">
                  {group}
                </div>
              )}
              <button
                type="button"
                role="option"
              title={label}
                id={listId + "-" + i}
                aria-selected={i === index}
                tabIndex={-1}
                onMouseDown={(event) => event.preventDefault()}
                onMouseMove={() => select(id)}
                onClick={() => run(options[i])}
              >
                <Icon aria-hidden="true" />
                <span>{label}</span>
                {detail && <small>{detail}</small>}
                {shortcut && <kbd>{shortcut}</kbd>}
              </button>
            </div>
          ),
        )}
        {loading || error || !active ? (
          <div className="commandStatus" role="status">
            {loading
              ? "正在搜索会话…"
              : error
                ? "会话加载失败，请重试"
                : "没有匹配的会话、项目或命令"}
          </div>
        ) : null}
      </div>
      <div className="commandHints">
        <kbd>↑ ↓</kbd> 选择 <kbd>Enter</kbd> 打开 <kbd>Esc</kbd> 关闭
      </div>
    </Modal>
  );
}
