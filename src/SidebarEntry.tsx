import { uiText } from "./language";
import {
  LoaderCircle,
  Mail,
  MessageSquare,
  MoreHorizontal,
  Pause,
  Pin,
  ShieldAlert,
  Square,
} from "lucide-react";
import type { Chat } from "./core";
import type { ChatState } from "./sidebar-activity";
import "./sidebar-activity.css";

const states = {
  held: {
    icon: Mail,
    get label() {
      return uiText("有未发送的消息");
    },
  },
  running: {
    icon: LoaderCircle,
    get label() {
      return uiText("正在运行");
    },
  },
  waiting: {
    icon: ShieldAlert,
    get label() {
      return uiText("等待批准");
    },
  },
  paused: {
    icon: Pause,
    get label() {
      return uiText("已暂停");
    },
  },
  stopping: {
    icon: Square,
    get label() {
      return uiText("正在停止");
    },
  },
};

export function ActivityIcon({ state }: { state?: ChatState }) {
  if (!state) return null;
  const { icon: Icon, label } = states[state];
  return (
    <span aria-hidden="true" title={label} className="sidebarActivity">
      <Icon data-activity={state} />
    </span>
  );
}

export function folderActivity(name: string, state?: ChatState) {
  if (state === "held") return uiText("{0} · 有未发送的消息", name);
  return state
    ? uiText("{0} · 有会话{1}", name, states[state].label)
    : undefined;
}

export function SidebarEntry({
  chat,
  selected,
  state,
  open,
  manage,
}: {
  chat: Chat;
  selected: boolean;
  state?: ChatState;
  open: (chat: Chat) => void;
  manage: (chat: Chat) => void;
}) {
  const label = state ? `${chat.title} · ${states[state].label}` : undefined;
  return (
    <div className={"entry " + (selected ? "active" : "")}>
      <button
        className="grow"
        title={chat.title}
        aria-label={label}
        aria-current={selected ? "page" : undefined}
        onClick={() => open(chat)}
      >
        {chat.pinned ? <Pin /> : !state && <MessageSquare />}
        {state && <ActivityIcon state={state} />}
        <span title={label}>{chat.title}</span>
      </button>
      <button onClick={() => manage(chat)} title={uiText("管理会话")}>
        <MoreHorizontal />
      </button>
    </div>
  );
}
