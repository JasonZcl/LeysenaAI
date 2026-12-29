import { uiText } from "./language";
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
import { when, type Chat, type Folder } from "./core";
import { useRows } from "./use-rows";
import { matchesCommand } from "./workspace-shortcuts";
import "./command-menu.css";

export type Command = {
  label: string;
  icon: LucideIcon;
  shortcut?: string;
  keywords?: string;
  run: () => void;
};

type Match = {
  id: number;
  user: number;
  created: number;
  prefix: string;
  hit: string;
  suffix: string;
};
type Option = Command & {
  id: string;
  detail?: string;
  group: string;
  match?: Match;
};

export function MessageSearch({
  id,
  close,
  locate,
}: {
  id: string;
  close: () => void;
  locate: (mid: number) => void;
}) {
  const [value, setValue] = useState("");
  const query = value.trim();
  const { rows, more, load, loading, error, retry } = useRows<Match>(
    "chatMatches",
    { id, q: query },
    0,
  );
  const group = uiText("当前会话 · 从新到旧");
  const options: Option[] = rows.map((match) => ({
    id: "message:" + match.id,
    label: [match.prefix, match.hit, match.suffix].join(""),
    group,
    match,
    detail: when(match.created),
    icon: MessageSquare,
    run: () => locate(match.id),
  }));
  if (error || more)
    options.push({
      id: error ? "retry" : "more",
      label: error ? uiText("重新加载匹配消息") : uiText("更多匹配消息"),
      icon: error ? Search : ChevronDown,
      run: error ? retry : load,
      group,
    });
  return (
    <CommandPicker
      {...{ value, setValue, options, close, loading, error }}
      find
    />
  );
}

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
        group: query ? uiText("会话") : uiText("最近会话"),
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
        group: uiText("命令"),
        id: "command:" + command.label,
      });
  }
  if (query) {
    for (const folder of folders) {
      const kind = folder.kind === "project" ? uiText("项目") : uiText("分组");
      if (matchesCommand(query, folder.name, kind))
        options.push({
          group: uiText("项目与分组"),
          id: "folder:" + folder.id,
          label: folder.name,
          detail: uiText("在{0}中新建对话", kind),
          icon: FolderClosed,
          run: () => startChat(folder.id),
        });
    }
    addChats(rows);
  }
  if (error || (query && more))
    options.push({
      group: query ? uiText("会话") : uiText("最近会话"),
      id: error ? "retry" : "more",
      label: error ? uiText("重新加载会话") : uiText("更多会话"),
      icon: error ? Search : ChevronDown,
      run: load,
    });

  return (
    <CommandPicker {...{ value, setValue, options, close, loading, error }} />
  );
}

function CommandPicker({
  value,
  setValue,
  options,
  close,
  loading,
  error,
  find = false,
}: {
  value: string;
  setValue: (value: string) => void;
  options: Option[];
  close: () => void;
  loading: boolean;
  error?: string;
  find?: boolean;
}) {
  const [choice, select] = useState("");
  const listId = useId();
  const list = useRef<HTMLDivElement>(null);
  const query = value.trim();
  const label = find
    ? uiText("在当前会话中查找")
    : uiText("搜索会话、项目或命令");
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
    // Keep the menu open for pagination and retries, even on an empty first page.
    if (option.id === "more" || option.id === "retry") {
      select(options.at(-2)?.id ?? "");
    } else close();
    option.run();
  }

  return (
    <Modal
      title={find ? label : uiText("搜索与命令")}
      className="commandMenu"
      close={close}
    >
      <div className="commandSearch">
        <Search aria-hidden="true" />
        <input
          type="text"
          role="combobox"
          aria-label={label}
          maxLength={find ? 128 : undefined}
          aria-controls={listId}
          aria-expanded="true"
          aria-autocomplete="list"
          aria-activedescendant={active && listId + "-" + index}
          placeholder={label + "…"}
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
        <button
          type="button"
          title={uiText("关闭")}
          aria-label={uiText("关闭")}
          onClick={close}
        >
          <X />
        </button>
      </div>
      <div
        id={listId}
        ref={list}
        role="listbox"
        aria-label={uiText("搜索结果")}
        className="commandList"
      >
        {options.map(
          ({ label, id, group, icon: Icon, detail, shortcut, match }, i) => (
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
                {match ? (
                  <>
                    <small>{match.user ? uiText("你") : "AI"}</small>
                    <span>
                      {match.prefix}
                      <mark>{match.hit}</mark>
                      {match.suffix}
                    </span>
                  </>
                ) : (
                  <>
                    <Icon aria-hidden="true" />
                    <span>{label}</span>
                  </>
                )}
                {detail && <small>{detail}</small>}
                {shortcut && <kbd>{shortcut}</kbd>}
              </button>
            </div>
          ),
        )}
        {loading || error || !active ? (
          <div className="commandStatus" role="status">
            {find && !query
              ? uiText("输入文字，查找这段会话中的全部消息")
              : loading
                ? uiText("正在搜索…")
                : error
                  ? uiText("会话加载失败，请重试")
                  : find
                    ? uiText("当前会话没有匹配的消息")
                    : uiText("没有匹配的会话、项目或命令")}
          </div>
        ) : null}
      </div>
      <div className="commandHints">
        <kbd>↑ ↓</kbd> {uiText("选择")} <kbd>Enter</kbd> {uiText("打开")}{" "}
        <kbd>Esc</kbd> {uiText("关闭")}
      </div>
    </Modal>
  );
}
