import { feedback } from "./native-feedback";
import { automaticProject, explicitPlainChat, manualScope } from "./actions";
import {
  draftForEditing,
  hasComposerInput,
  modelSuggestion,
  suggestionDraft,
  type ModelSuggestion,
} from "./model-suggestions";
import { ProjectRun } from "./project-run";
import { displayProjectPath } from "./project-progress";
import { ChatStreams } from "./chat-stream";
import { useChatFeed, useActiveTurnSync } from "./use-chat-feed";
import { FollowupActions, FollowupQueue } from "./FollowupQueue";
import {
  canQueueDuring,
  canSteerDuring,
  followupMode,
  queuedDraft,
  type FollowupAction,
  type QueuedInput,
} from "./followups";
import { isSubmittedDraft, leaveComposer, type SavedDraft } from "./chat-state";
import type { Reading } from "./chat-scroll";
import type { TimelineHandle } from "./chat-timeline";
import { useChatSummary } from "./chat-summary";
import { MessagePictures } from "./MessagePictures";
import {
  restoreAttachments,
  storedFileLabel,
  storedFiles,
  type StoredAttachments,
} from "./stored-attachments";
import { StreamingBody } from "./streaming-body";
import { BrowserShell, useBrowserPane } from "./browser-pane";
import { CommandMenu, MessageSearch } from "./command-menu";
import { workspaceShortcut } from "./workspace-shortcuts";
import { PlainLinks } from "./web-links";
import { connectionEvent } from "./connection-events";
import { connectionLabel } from "./providers";
import { ModelOptions, type Selection } from "./ModelOptions";
import { ApprovalMenu, useApprovalMode } from "./ApprovalMenu";
import { ComposerAdd } from "./ComposerAdd";
import { PromptHistory, promptKey, readAttachments } from "./composer-input";
import { ChromeExport } from "./stitch-export";
import { peekModelCatalog } from "./model-catalog-cache";
import { modelControls } from "./model-controls";
import type { Appearance } from "./AppSettings";
import {
  isDarkAppearance,
  preference,
  readAppearance,
  readExpandedFolders,
  readFollowupMode,
  savePreference,
} from "./preferences";
import { UsageQuick } from "./UsageQuick";
import { StartupGate } from "./Startup";
import { BindJobs, scheduleDraft } from "./schedule";
import {
  CodePicker,
  ReviewPanel,
  Media,
  Voice,
  Slash,
  slashItems,
  prepare,
  finishReview,
  registerReview,
  toolLabels,
} from "./tools";
import { useBudget } from "./budget";
import { useRows } from "./use-rows";
import { ActivityIcon, folderActivity, SidebarEntry } from "./SidebarEntry";
import {
  folderPreview,
  sidebarActivity,
  type ActiveChat,
  type ChatState,
  type HeldChat,
} from "./sidebar-activity";
import {
  confirm,
  ConfirmationHost,
  Modal,
  FeedbackToast,
  useActiveLayer,
} from "./dialogs";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { listen } from "@tauri-apps/api/event";
import {
  ArrowUp,
  BookOpen,
  Braces,
  ChevronDown,
  ChevronRight,
  Clock3,
  Copy,
  FileText,
  FolderClosed,
  Globe,
  House,
  ListChecks,
  Mic,
  MessageSquare,
  MoreHorizontal,
  PanelLeft,
  Pause,
  Play,
  Paperclip,
  Plus,
  Search,
  Square,
  SquarePen,
  Settings as SettingsIcon,
  Plug,
  X,
  Bookmark,
  FilePenLine,
  RotateCcw,
  RefreshCw,
} from "lucide-react";
import {
  api,
  copy,
  empty,
  examples,
  picture,
  readFile,
  workflows,
  type Attachment,
  type Meta,
  type Chat,
  type Draft,
  type Folder,
  type Msg,
  type Picture,
} from "./core";
import {
  AppSettings,
  ChatEdit,
  ChatTimeline,
  FolderEdit,
  Jobs,
  Library,
  Message,
  Result,
  Tasks,
} from "./deferred-ui";
import "./style.css";
import "./composer-controls.css";
import { uiText, language, watchLanguage, tr } from "./language";
import { Welcome } from "./Welcome";
import { useUpdates } from "./updates";
const nav = [
  ["工作台", House],
  ["任务中心", ListChecks],
  ["资料库", BookOpen],
  ["定时任务", Clock3],
] as const;
const libraryPage = 2;
const jobsPage = 3;
const logo = "/logo.png";
const mod = navigator.platform.includes("Mac") ? "⌘" : "Ctrl+";
const compactWindow = window.matchMedia("(max-width: 1079px)");
type Overview = Meta & { activity?: ActiveChat[]; held?: HeldChat[] };
const init: Overview = { profiles: [], folders: [], jobs: [], paused: [] };
type Pop =
  | "commands"
  | "find"
  | "settings"
  | "preferences"
  | "privacy"
  | "support"
  | "usage"
  | "control"
  | "code"
  | "voice"
  | { plans: "list" | "bind" | "remove" }
  | { folder: Folder }
  | { chat: Chat }
  | { mid: number }
  | { pictures: Picture[]; files: Attachment[] }
  | null;
type Change = { id: string; mid: number; finished?: boolean };
function FolderChats({
  folder,
  activity,
  tick,
  open,
  manage,
  active,
}: {
  folder: string;
  activity: ReadonlyMap<string, ChatState>;
  tick: number;
  open: (chat: Chat) => void;
  manage: (chat: Chat) => void;
  active: Chat | null;
}) {
  const [all, expand] = useState(false);
  const {
    rows,
    more: hasMore,
    load,
    loading,
    error,
    retry,
  } = useRows<Chat>("chats", { id: folder }, tick);
  const entries = all ? [...rows] : folderPreview(rows, activity);
  const hasHiddenRows = rows.length > entries.length;
  if (
    active &&
    (active.folder === folder || active.secondary === folder) &&
    !entries.some((c) => c.id === active.id)
  )
    entries.push(active);
  return (
    <div
      data-folder-chats={folder}
      style={{ paddingLeft: 18 }}
      aria-busy={loading}
    >
      {entries.map((c) => (
        <SidebarEntry
          key={c.id}
          chat={c}
          selected={active?.id === c.id}
          state={activity.get(c.id)}
          open={open}
          manage={manage}
        />
      ))}
      {error ? (
        <>
          <small className="hint" role="alert" title={error}>
            {rows.length ? uiText("更多会话加载失败") : uiText("会话加载失败")}
          </small>
          <button type="button" onClick={retry}>
            {uiText("重新加载会话")}
          </button>
        </>
      ) : loading ? (
        <small className="hint" role="status">
          {uiText("加载中…")}
        </small>
      ) : !entries.length ? (
        <small className="hint">{uiText("暂无会话")}</small>
      ) : (
        all &&
        hasMore && <button onClick={load}>{uiText("加载更多会话")}</button>
      )}
      {(all || hasMore || hasHiddenRows) && (
        <button onClick={() => expand(!all)}>
          {all ? uiText("收起会话") : uiText("查看全部会话")}
        </button>
      )}
    </div>
  );
}
function App() {
  React.useSyncExternalStore(watchLanguage, language);
  const updateVersion = useUpdates();
  const [loaded, markLoaded] = useState(false);
  const [guide, resetGuide] = useState(0);
  const [expanded, expandFolder] = useState<string[]>(readExpandedFolders);

  const [quick, plan] = useState<ReturnType<typeof scheduleDraft> | null>(null);
  const [page, go] = useState(0),
    [meta, metaSet] = useState(init),
    [tick, update] = useState(0);
  const [activityRevision, refreshActivity] = useState(0);
  const activity = React.useMemo(
    () => sidebarActivity(meta.activity, meta.paused, meta.held),
    [meta.activity, meta.paused, meta.held],
  );
  const [chat, current] = useState<Chat | null>(null),
    [folder, group] = useState("");
  const {
    messages,
    loadMessages,
    openMessages,
    reload,
    status: feed,
  } = useChatFeed();
  const feedUnavailable = !!feed.error || (!!feed.loading && !messages.length);
  const hasOld = !!messages[0]?.hasOlder;
  const [model, choose] = useState<string>(() => preference("model") || "");
  const [appearance, setAppearance] = useState<Appearance>(readAppearance);
  const [dark, theme] = useState(() =>
    isDarkAppearance(
      appearance,
      window.matchMedia("(prefers-color-scheme: dark)").matches,
    ),
  );
  const [replyDetails, setReplyDetails] = useState(
    () => preference("replyDetails") === "true",
  );
  const [projectFollowup, setProjectFollowup] = useState(readFollowupMode);
  const [selections, setSelections] = useState<Record<string, Selection>>({});
  const [savingApproval, setSavingApproval] = useState(false);
  const [bindingProject, setBindingProject] = useState(false);
  const [restoringSuggestion, setRestoringSuggestion] = useState<number>();
  const selectionPending = useRef(new Map<string, number>());
  const [pendingSelectionKeys, setPendingSelectionKeys] = useState<string[]>(
    [],
  );
  const [sidebarClosed, toggle] = useState(false),
    [compact, setCompact] = useState(compactWindow.matches),
    [q, search] = useState(""),
    [pop, show] = useState<Pop>(null);
  const [draft, write] = useState<Draft>(empty),
    [toast, notice] = useState(""),
    [sending, sendLock] = useState(false);
  const [slashIndex, setSlashIndex] = useState<number | null>(null);
  const [promptHistory] = useState(() => new PromptHistory());
  const [reading, setReading] = useState(0);
  const pendingFiles = useRef(0);
  const info = useCallback((s: string) => notice(feedback(s)), []);
  const approval = useApprovalMode(info);
  const timeline = useRef<TimelineHandle>(null);
  const positions = useRef(new Map<string, Reading>());
  const [streams] = useState(
    () => new ChatStreams((id, mid) => api("streamSnapshot", { id, mid })),
  );
  const visit = useRef(0),
    openRev = useRef(0),
    idRef = useRef(""),
    drafts = useRef(new Map<string, SavedDraft>());
  const focus = useRef<HTMLTextAreaElement>(null);

  const id = chat?.id || "",
    target = chat ? chat.folder : folder;
  const draftKey = id || "new:" + folder;
  const latestComposer = useRef({ key: draftKey, draft, model });
  React.useLayoutEffect(() => {
    latestComposer.current = { key: draftKey, draft, model };
    promptHistory.sync(draft);
  }, [draftKey, draft, model, promptHistory]);
  // Field sizing and attachments can change the viewport before the resize
  // notification. Align only a pinned timeline, coalesced to one frame.
  React.useLayoutEffect(() => {
    timeline.current?.align();
  }, [draft.body, draft.images.length, draft.files.length]);
  const baseProfile = meta.profiles.find((p) => p.id === model);
  const selectionKey = JSON.stringify([id || "new:" + folder, model]);
  const fixedSelection = chat?.profile === model && !!chat.fixedModel;
  const selection: Selection = selections[selectionKey] || {
    model: (fixedSelection && chat?.fixedModel) || baseProfile?.model || "",
    reasoningEffort: fixedSelection
      ? chat?.reasoningEffort || ""
      : baseProfile?.reasoningEffort || "",
    serviceTier: fixedSelection
      ? chat?.serviceTier || ""
      : baseProfile?.serviceTier || "",
    gatewayOptions: fixedSelection && chat?.gatewayOptions === 1,
  };
  const profile = React.useMemo(
    () => (baseProfile ? { ...baseProfile, ...selection } : undefined),
    [
      baseProfile,
      selection.model,
      selection.reasoningEffort,
      selection.serviceTier,
      selection.gatewayOptions,
    ],
  );
  const budget = useBudget(tick, profile);
  function selectTool(tool: string) {
    if (tool === "agent") {
      write((draft) => ({
        ...draft,
        tool: "code",
        codeAgent: true,
        paths: undefined,
        workflow: null,
        previousMode: undefined,
        previousRequest: undefined,
      }));
      focus.current?.focus();
      return;
    }
    if (tool === "settings") return show("control");
    if (tool === "voice") return show("voice");
    if (tool === "code") return show("code");
    if (tool === "schedule") {
      go(jobsPage);
      return;
    }
    write((prev) => ({
      ...prev,
      body: prev.body.startsWith("/") ? "" : prev.body,
      tool,
      workflow:
        !tool || tool === "image" || tool === "browser" ? null : prev.workflow,
      paths: undefined,
      codeAgent: !tool ? false : undefined,
      previousMode: undefined,
      previousRequest: undefined,
    }));
    focus.current?.focus();
  }
  const generating = messages.find((m) => m.state === "running");
  // A failed first read must not hide the controls for a live native task.
  const activeMid = feedUnavailable
    ? (meta.activity?.find((run) => run.id === id)?.mid ?? generating?.id)
    : generating?.id;
  const busy = !!activeMid;
  const paused = meta.paused.includes(id);
  const activeFolder = meta.folders.find((f) => f.id === target);
  const autoProject = automaticProject(draft, activeFolder);
  const stopping = activity.chats.get(id) === "stopping";
  const steerable =
    !stopping && canSteerDuring(generating) && !!activeFolder?.root;
  const canSteer = steerable && autoProject && !draft.paths?.length;
  const primary = followupMode(projectFollowup, canSteer);
  const followupBlocked = stopping
    ? uiText("正在停止，草稿已保留")
    : !canQueueDuring(generating)
      ? uiText("当前任务需单独完成，草稿可在结束后发送")
      : !autoProject && !explicitPlainChat(draft)
        ? uiText("已指定工具或工作流，请在本轮结束后确认发送")
        : chat?.profile !== profile?.id
          ? uiText("连接已变化，请在本轮结束后核对")
          : "";
  const lastMessage = messages.at(-1);
  const browser = useBrowserPane(id);
  const activeLayer = useActiveLayer();
  const fold = sidebarClosed || (compact && browser.visible);
  useEffect(() => {
    const resize = () => setCompact(compactWindow.matches);
    compactWindow.addEventListener("change", resize);
    return () => compactWindow.removeEventListener("change", resize);
  }, []);
  function toggleSidebar() {
    if (compact && browser.visible) browser.hide();
    else browser.shrink();
    toggle(!fold);
  }
  const chatSummary = useChatSummary({
    onOpenReview: browser.hide,
    id,
    project: activeFolder,
    lastMid: lastMessage?.id,
    runningMid: activeMid,
    paused,
    onAddSource: () =>
      focus.current
        ?.closest(".composer")
        ?.querySelector<HTMLInputElement>('input[type="file"]')
        ?.click(),
    onPreview: (preview) => {
      if (idRef.current === id) show((previous) => previous ?? preview);
    },
  });
  const taskMode = manualScope(draft, activeFolder);
  const codeTaskSelected = taskMode === "selected";
  const destinations = meta.folders.filter((f) => f.kind === "project");
  async function bindCurrentProject(project: Folder) {
    if (bindingProject || project.root) return project.root;
    const version = visit.current;
    setBindingProject(true);
    try {
      const root = await api<string | null>("bind", {
        id: project.id,
        clear: false,
      });
      if (!root) return;
      metaSet((prev) => ({
        ...prev,
        folders: prev.folders.map((f) =>
          f.id === project.id ? { ...f, root } : f,
        ),
      }));
      refresh();
      return root;
    } finally {
      setBindingProject(false);
      if (visit.current === version) focus.current?.focus();
    }
  }
  function startInProject(project?: Folder, source = draft) {
    if (!project?.root) {
      show({
        folder: project ?? {
          id: "",
          name: "",
          instructions: "",
          kind: "project",
        },
      });
      return;
    }
    if (drafts.current.has("new:" + project.id))
      return info(uiText("该项目的新对话已有草稿，请先处理。当前输入已保留。"));
    switchTo(null, project.id);
    write({
      ...empty(),
      body: source.body,
      files: source.files,
      images: source.images,
    });
  }
  const {
    rows,
    more,
    load,
    loading: searching,
    error: chatListError,
    retry: retryChatList,
  } = useRows<Chat>("chats", { q, personal: !q.trim() }, tick);
  const refresh = useCallback(() => update((v) => v + 1), []);
  function markSelectionPending(key: string, delta: number) {
    const count = (selectionPending.current.get(key) || 0) + delta;
    if (count > 0) selectionPending.current.set(key, count);
    else selectionPending.current.delete(key);
    setPendingSelectionKeys([...selectionPending.current.keys()]);
  }
  async function selectGeneration(value: Selection) {
    markSelectionPending(selectionKey, 1);
    try {
      if (chat?.profile === model) {
        await api("setSelection", { id, profile: model, ...value });
        current((previous) =>
          previous?.id === id && previous.profile === model
            ? {
                ...previous,
                fixedModel: value.model,
                reasoningEffort: value.reasoningEffort,
                serviceTier: value.serviceTier,
                gatewayOptions: value.gatewayOptions ? 1 : null,
              }
            : previous,
        );
        refresh();
      }
      setSelections((previous) => {
        const next = { ...previous };
        next[selectionKey] = value;
        return next;
      });
    } finally {
      markSelectionPending(selectionKey, -1);
    }
  }
  async function resetGeneration() {
    if (selectionPending.current.has(selectionKey)) return;
    markSelectionPending(selectionKey, 1);
    try {
      await api("clearSelection", { id });
      setSelections((previous) => {
        const next = { ...previous };
        delete next[selectionKey];
        return next;
      });
      current((previous) =>
        previous?.id === id && previous.profile === model
          ? {
              ...previous,
              fixedModel: undefined,
              reasoningEffort: null,
              serviceTier: null,
              gatewayOptions: null,
            }
          : previous,
      );
      refresh();
    } finally {
      markSelectionPending(selectionKey, -1);
    }
  }
  const [loginError, failLogin] = useState("");
  const [connecting, setConnecting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  function close() {
    if (loginError) {
      failLogin("");
      return;
    }
    if (connecting) {
      if (!cancelling) {
        setCancelling(true);
        void api("cancelChatGPT").catch((e) => {
          setCancelling(false);
          info(feedback(String(e)));
        });
      }
      return;
    }
    show(null);
  }
  const loginTarget = useRef("");
  async function signIn(id = loginTarget.current) {
    loginTarget.current = id;
    if (connecting) return;
    failLogin("");
    setCancelling(false);
    setConnecting(true);
    try {
      const result = await api<{ id: string; model: string }>("signInChatGPT", {
        id,
      });
      choose(result.id);
      refresh();
      show(null);
      info(
        uiText("已连接 ChatGPT · ") + result.model + uiText("，使用会员额度"),
      );
      requestAnimationFrame(() => focus.current?.focus());
    } catch (e) {
      if (String(e) !== "已取消 ChatGPT 登录") failLogin(feedback(String(e)));
    } finally {
      setConnecting(false);
      setCancelling(false);
    }
  }
  useEffect(() => {
    savePreference("appearance", appearance);
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const sync = () => theme(isDarkAppearance(appearance, media.matches));
    sync();
    if (appearance === "system") media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, [appearance]);
  useEffect(() => {
    savePreference("replyDetails", String(replyDetails));
  }, [replyDetails]);
  useEffect(() => {
    savePreference("projectFollowup", projectFollowup);
  }, [projectFollowup]);
  useEffect(() => {
    document.documentElement.dataset.mode = dark ? "dark" : "light";
    savePreference("dark", String(dark));
    void api("appearance", { dark }).catch((e) =>
      info(uiText("窗口外观同步失败 · ") + feedback(String(e))),
    );
  }, [dark]);
  useEffect(() => {
    savePreference("expandedFolders", JSON.stringify(expanded));
  }, [expanded]);
  useEffect(() => {
    if (model) savePreference("model", model);
  }, [model]);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => notice(""), 5200);
    return () => clearTimeout(t);
  }, [toast]);
  useEffect(() => {
    let ok = true;
    void api<Overview>("overview").then((m) => {
      if (!ok) return;
      metaSet(m);
      markLoaded(true);
      choose((v: string) =>
        m.profiles.some((p) => p.id === v) ? v : m.profiles[0]?.id || "",
      );
      if (folder && !m.folders.find((f) => f.id === folder)) group("");
    });
    return () => {
      ok = false;
    };
  }, [tick, id, activityRevision]);
  useEffect(() => {
    let ok = true;
    if (id)
      void api<Chat[]>("chat", { id }).then((a) => {
        if (ok && a[0]) current(a[0]);
      });
    return () => {
      ok = false;
    };
  }, [tick, id]);
  const archive = useCallback(
    () => import("./export").then((m) => m.originals(refresh, info)),
    [refresh, info],
  );
  const finishTurn = useCallback(
    (key: string, mid: number) => {
      connectionEvent("connection-usage-changed");
      streams.finish(key, mid);
      if (mid) {
        void archive();
        void finishReview(mid, refresh);
      }
    },
    [archive, refresh, streams],
  );
  useActiveTurnSync(meta, id, generating?.id, streams, async (missed) => {
    for (const turn of missed.finished) finishTurn(turn.id, turn.mid);
    refresh();
    if (missed.reload) await reload(id);
  });
  useEffect(() => {
    let live = true;
    void archive();
    const events = [
      listen("outbox-changed", () => {
        if (live) refreshActivity((value) => value + 1);
      }),
      listen("agent-approval-changed", () => {
        if (live) refreshActivity((value) => value + 1);
      }),
      listen<Change>("changed", ({ payload: p }) => {
        if (!live) return;
        if (p.finished) finishTurn(p.id, p.mid);
        if (idRef.current === p.id) void reload(p.id);
        refresh();
      }),
      listen<Change & { chunk: string; sequence: number }>(
        "delta",
        ({ payload: p }) => {
          if (!live) return;
          streams.append(p.id, p.mid, p.chunk, p.sequence);
          if (idRef.current === p.id) timeline.current?.align();
        },
      ),
      listen<string>("workspace-error", ({ payload }) => {
        if (live) info(payload);
      }),
    ];
    const savedFile = () => {
      refresh();
      info(uiText("已保存到资料库 · 生成成果，可按分析文件筛选"));
    };
    window.addEventListener("analysis-saved", savedFile);
    const fail = (e: PromiseRejectionEvent) => {
      e.preventDefault();
      info(String(e.reason));
    };
    window.addEventListener("unhandledrejection", fail);
    return () => {
      live = false;
      window.removeEventListener("analysis-saved", savedFile);
      events.forEach((v) => void v.then((f) => f()));
      window.removeEventListener("unhandledrejection", fail);
    };
  }, [info, reload, refresh, streams, archive, finishTurn]);
  function switchTo(c: Chat | null, f = "", keep = false) {
    browser.shrink();
    leaveComposer(drafts.current, latestComposer.current, promptHistory, keep);
    const k = c?.id || "";
    const version = ++visit.current;
    pendingFiles.current = 0;
    setReading(0);
    setSlashIndex(null);
    openRev.current++;
    idRef.current = k;
    current(c);
    group(c?.folder || f);
    if (c?.folder || f)
      expandFolder((old) => [...new Set([...old, c?.folder || f])]);
    openMessages(k);
    go(0);
    show(null);
    const saved = drafts.current.get(k || "new:" + f);
    write(saved?.draft ?? empty());
    const connection = saved?.model || c?.profile;
    if (connection && meta.profiles.some((p) => p.id === connection))
      choose(connection);
    else if (saved?.model)
      info(uiText("草稿原来的连接已移除，请在发送前重新选择连接。"));
    requestAnimationFrame(() => {
      if (visit.current === version) focus.current?.focus();
    });
  }
  function home(f = "") {
    switchTo(null, f);
  }
  async function open(key: string) {
    const seq = ++openRev.current;
    const [c] = await api<Chat[]>("chat", { id: key });
    if (seq !== openRev.current) return;
    if (!c) {
      info(uiText("会话已移除"));
      return;
    }
    switchTo(c);
  }
  function focusBrowser() {
    chatSummary.dismissReview();
    browser.focusAddress();
  }
  type Shortcut = NonNullable<ReturnType<typeof workspaceShortcut>>;
  const activate = React.useEffectEvent((shortcut: Shortcut) => {
    if (activeLayer !== document.body) {
      if (shortcut === "address") {
        const input = activeLayer.querySelector<HTMLInputElement>(
          ".browserToolbar input",
        );
        input?.focus();
        input?.select();
      }
      return;
    }
    if (pop || connecting || loginError) return;
    switch (shortcut) {
      case "find":
        if (page === 0 && messages.length) show("find");
        break;
      case "menu":
        show("commands");
        break;
      case "sidebar":
        toggleSidebar();
        break;
      case "new":
        home();
        break;
      case "settings":
        show("preferences");
        break;
      case "address":
        focusBrowser();
        break;
      case "browser":
        chatSummary.dismissReview();
        browser.newTab();
        break;
    }
  });
  const keys = React.useEffectEvent((e: KeyboardEvent) => {
    if (e.key === "Escape") {
      if (
        activeLayer !== document.body ||
        e.defaultPrevented ||
        e.isComposing ||
        e.keyCode === 229
      )
        return;
      if (pop || connecting || loginError) close();
      else if (q) search("");
      return;
    }
    const shortcut = workspaceShortcut(e);
    if (!shortcut) return;
    if (
      shortcut === "find" &&
      (page !== 0 || !messages.length || pop || activeLayer !== document.body)
    )
      return;
    e.preventDefault();
    if (!e.repeat) activate(shortcut);
  });
  useEffect(() => {
    const native = listen<Shortcut>("workspace-shortcut", ({ payload }) =>
      activate(payload),
    );
    window.addEventListener("keydown", keys);
    return () => {
      window.removeEventListener("keydown", keys);
      void native.then((stop) => stop());
    };
  }, []);
  async function retryLast(mid: number) {
    if (
      busy ||
      sending ||
      feedUnavailable ||
      !profile ||
      chat?.profile !== model
    )
      return;
    const version = visit.current;
    const accepted = await confirm(
      uiText("将原消息和附件重新发给 ") +
        profile.name +
        "（" +
        profile.model +
        uiText(
          "）。自动模式会重新判断是否使用工具，可能产生新的用量。当前草稿会保留。",
        ),
      { title: uiText("重试这条消息？"), confirmLabel: uiText("重试") },
    );
    if (
      !accepted ||
      visit.current !== version ||
      latestComposer.current.model !== model
    )
      return;
    sendLock(true);
    try {
      await api("retry", { mid, fromChat: id, profile: model });
      if (visit.current !== version) return;
      timeline.current?.latest();
      await reload(id);
      refresh();
    } catch (error) {
      info(feedback(String(error)));
    } finally {
      sendLock(false);
    }
  }

  async function editQueued(item: number) {
    if (sending || reading || pendingFiles.current) return;
    if (hasComposerInput(draft))
      return info(
        uiText(
          "输入框里已有草稿。点击待发消息正文可直接编辑，取回前请先处理草稿。",
        ),
      );
    const version = visit.current;
    sendLock(true);
    try {
      const input = await api<QueuedInput>("editQueued", { id, item });
      if (
        version !== visit.current ||
        idRef.current !== id ||
        latestComposer.current.draft !== draft ||
        pendingFiles.current
      ) {
        info(uiText("输入框已变化，这条消息仍保存在原会话的待发列表中。"));
        return;
      }
      const next = queuedDraft(input, target, activeFolder?.root);
      if (input.startPaths?.length && !next.paths)
        info(uiText("项目目录已变化，请重新选择要引用的文件。"));
      setSlashIndex(null);
      write(next);
      focus.current?.focus();
      await api("removeQueued", { id, item });
    } catch (error) {
      info(feedback(String(error)));
    } finally {
      sendLock(false);
    }
  }

  async function send(action?: FollowupAction) {
    if (
      feedUnavailable ||
      pendingFiles.current ||
      reading ||
      sending ||
      bindingProject ||
      savingApproval ||
      restoringSuggestion !== undefined ||
      selectionPending.current.has(selectionKey)
    )
      return;
    if (busy && followupBlocked) return info(followupBlocked);
    if (action && !busy) return;
    if (action === "steer" && !canSteer) return;
    if (target && !activeFolder) {
      refresh();
      return info(uiText("正在核对当前项目，已保留输入内容。"));
    }
    // A -> B -> A and different unsaved chats can share the same chat ID.
    const version = visit.current;
    const stillHere = () => visit.current === version && idRef.current === id;
    if (!profile) {
      show("settings");
      return;
    }
    if (
      chat &&
      chat.profile !== profile.id &&
      !(await confirm(
        uiText("将最近的对话正文及其文字附件发送到 ") +
          profile.url +
          "（" +
          profile.model +
          uiText("）继续对话？"),
      ))
    )
      return;
    if (!stillHere()) return;
    if (!draft.body.trim() && !draft.files.length && !draft.images.length) {
      focus.current?.focus();
      return;
    }
    if (selection.reasoningEffort || selection.serviceTier) {
      const choice = peekModelCatalog(
        profile,
        selection.model,
      )?.value.models.find((item) => item.model === selection.model);
      if (choice && modelControls(choice, selection).incompatible)
        return info(
          uiText(
            "模型可用参数已变化，请点击模型名重新选择或恢复默认设置。草稿已保留。",
          ),
        );
    }
    sendLock(true);
    try {
      const ready = await prepare(draft, profile, meta.profiles, activeFolder);
      if (!ready) return;
      const discard = async () => {
        if (ready.review?.ticket)
          await api("discardReview", { ticket: ready.review.ticket });
      };
      if (!stillHere()) return discard();
      const command = !busy
        ? "send"
        : action === "steer"
          ? "steer"
          : "queueMessage";
      const sent = await api<Change>(command, {
        ...ready.payload,
        reviewId: ready.review?.reviewId,
        id,
        folder: target,
        profile: profile.id,
        selection,
        ...(busy && { mid: activeMid, interrupt: action === "interrupt" }),
      }).catch(async (e) => {
        await discard();
        throw e;
      });
      if (!busy && ready.review?.reviewId)
        registerReview(sent.mid, ready.review, refresh);
      if (stillHere() || drafts.current.get(draftKey)?.draft === draft)
        drafts.current.delete(draftKey);
      if (!busy)
        setSelections((previous) => {
          if (previous[selectionKey] !== selection) return previous;
          const next = { ...previous };
          delete next[selectionKey];
          return next;
        });
      const activeKey = latestComposer.current.key;
      write((value) =>
        isSubmittedDraft(activeKey, value, draftKey, draft) ? empty() : value,
      );
      if (!stillHere()) return;
      if (busy) {
        focus.current?.focus();
        return;
      }
      if (!id) {
        const [c] = await api<Chat[]>("chat", { id: sent.id });
        if (!stillHere()) return;
        if (!c) {
          refresh();
          return info(uiText("会话已移除"));
        }
        const pending = latestComposer.current.draft;
        switchTo(c, "", true);
        if (pending !== draft) write(pending);
      } else {
        timeline.current?.latest();
        await reload(id);
      }
      refresh();
    } catch (error) {
      info(feedback(String(error)));
    } finally {
      sendLock(false);
    }
  }
  function attach(doc: Attachment) {
    if (draft.files.length >= 4) {
      info(uiText("每轮最多引用 4 份资料"));
      return;
    }
    write((v) => ({ ...v, files: [...v.files, doc] }));
    go(0);
  }
  async function attachFiles(files: File[]) {
    const version = visit.current;
    const current = () => visit.current === version && idRef.current === id;
    pendingFiles.current += files.length;
    setReading(pendingFiles.current);
    try {
      const added = await readAttachments(
        files,
        () => (current() ? latestComposer.current.draft : undefined),
        readFile,
        picture,
      );
      if (!added || !current()) return;
      write((v) =>
        v.files.length + added.files.length > 4 ||
        v.images.length + added.images.length > 4
          ? v
          : {
              ...v,
              files: [...v.files, ...added.files],
              images: [...v.images, ...added.images],
            },
      );
    } catch (error) {
      if (current()) info(feedback(String(error)));
    } finally {
      if (current()) {
        pendingFiles.current -= files.length;
        setReading(pendingFiles.current);
      }
    }
  }
  function workflow(w: number | null) {
    write((v) => ({
      ...v,
      body: v.body.startsWith("/") ? "" : v.body,
      ...(w !== null && ["code", "image", "browser"].includes(v.tool || "")
        ? {
            tool: "",
            codeAgent: undefined,
            paths: undefined,
            previousMode: undefined,
            previousRequest: undefined,
          }
        : {}),
      workflow: w,
    }));
    focus.current?.focus();
  }
  async function useSuggestion(
    action: ModelSuggestion,
    previous: Msg,
    project?: Folder,
  ) {
    if (
      busy ||
      sending ||
      reading ||
      pendingFiles.current ||
      restoringSuggestion !== undefined
    )
      return;
    const version = visit.current;
    const draftAtClick = latestComposer.current.draft;
    const here = () => version === visit.current && idRef.current === id;
    const unchanged = () => {
      if (!here()) return false;
      if (
        latestComposer.current.draft !== draftAtClick ||
        pendingFiles.current
      ) {
        info(uiText("草稿已更新，已保留当前输入内容。"));
        return false;
      }
      return true;
    };
    if (hasComposerInput(draftAtClick))
      return info(uiText("输入框已有新草稿，已保留。请先处理后再使用此建议。"));
    if (action === "project" && !project) return startInProject();
    setRestoringSuggestion(previous.id);
    try {
      const [raw] = await api<StoredAttachments[]>("attachments", {
        mid: previous.id,
      });
      if (!unchanged()) return;
      if (!raw) return info(uiText("原消息已移除"));
      const { files, images, incomplete } = restoreAttachments(raw);
      const restored = incomplete
        ? draftForEditing(previous, files, images)
        : suggestionDraft(previous, action, files, images);
      const restore = () => {
        if (!unchanged()) return false;
        write((value) => (value === draftAtClick ? restored : value));
        focus.current?.focus();
        return true;
      };
      if (incomplete) {
        if (restore())
          info(
            uiText(
              "部分附件无法读取，已恢复可用内容。请核对草稿并补充缺失的附件。",
            ),
          );
        return;
      }
      if (action === "project" && project) {
        const root = project.root || (await bindCurrentProject(project));
        if (!root || !unchanged()) return;
        if (project.id === target) restore();
        else startInProject({ ...project, root }, restored);
        return;
      }
      if (action.startsWith("schedule-")) {
        const creating = action === "schedule-new";
        if (
          restored.images.length ||
          restored.files.some((f) => !f.id) ||
          (!creating && restored.files.length)
        ) {
          if (restore())
            info(
              creating
                ? uiText(
                    "定时任务只支持资料库引用。请先移除截图、图片或临时附件，文档可导入资料库后重新引用。草稿已保留。",
                  )
                : uiText("管理计划无需附件，请先移除附件。草稿已保留。"),
            );
          return;
        }
        if (!creating) {
          show({
            plans: action.slice(9) as "list" | "bind" | "remove",
          });
          return;
        }
        if (!profile) return show("settings");
        if (
          chat &&
          chat.profile !== profile.id &&
          !(await confirm(
            uiText("当前会话的连接与所选模型不同。将任务交给 ") +
              profile.url +
              "（" +
              profile.model +
              uiText("）执行？"),
          ))
        )
          return;
        if (!unchanged()) return;
        plan({
          ...scheduleDraft(restored, profile.id, id),
          originChat: id,
          fixedModel: profile.model,
          project: activeFolder?.kind === "project" ? activeFolder.id : "",
        });
        go(jobsPage);
        return;
      }
      restore();
    } catch (error) {
      if (here()) info(feedback(String(error)));
    } finally {
      setRestoringSuggestion(undefined);
    }
  }
  const shared = { meta, tick, refresh, close, info, open };
  const row = (m: Msg, previous: Msg | undefined, highlight: boolean) => {
    const bot = !m.user;
    const projectReply =
      bot && m.tool === "agent" && (m.state === "running" || !!m.projectMode);
    const suggestion = modelSuggestion(m, previous);
    const suggestionPending =
      busy ||
      sending ||
      !!reading ||
      restoringSuggestion !== undefined ||
      bindingProject;
    const content =
      bot && m.state === "done" ? (
        <Message chat body={m.body} />
      ) : m.state === "running" ? (
        <StreamingBody
          streams={streams}
          chatId={id}
          message={m}
          paused={paused}
        />
      ) : (
        <div className="plain">
          <PlainLinks body={m.body} />
        </div>
      );
    return (
      <article
        data-message-id={m.id}
        className={
          (projectReply ? "bot projectReply" : bot ? "bot" : "user") +
          (highlight ? " located" : "")
        }
      >
        {bot && !projectReply && <img src={logo} alt="" />}
        <div className="bubble">
          {bot && (!projectReply || replyDetails) && (
            <div className="byline">
              <b>LeysenaAI</b>
              {replyDetails && (
                <>
                  <span>{m.model}</span>
                  {(m.input != null || m.output != null || !!m.usageCalls) && (
                    <button
                      className="meter"
                      title={
                        (m.usageCalls
                          ? m.usageCalls + uiText(" 次调用 · ")
                          : "") +
                        uiText("输入 ") +
                        (m.input ?? uiText("未知")) +
                        uiText(" · 输出 ") +
                        (m.output ?? uiText("未知"))
                      }
                      onClick={() => show("usage")}
                    >
                      {m.input != null && m.output != null
                        ? (m.input + m.output).toLocaleString() + " tokens"
                        : m.knownTokens != null
                          ? uiText("已上报 ") +
                            m.knownTokens.toLocaleString() +
                            " tokens"
                          : m.input != null || m.output != null
                            ? uiText("用量不完整")
                            : uiText("用量未上报")}
                    </button>
                  )}
                  {!projectReply && m.elapsed != null && (
                    <span>
                      {(m.elapsed / 1000).toFixed(1)} {uiText("秒")}
                    </span>
                  )}
                </>
              )}
            </div>
          )}
          {!!m.user && m.pictures > 0 && (
            <MessagePictures
              key={`${id}:${m.id}:${m.pictures}`}
              mid={m.id}
              count={m.pictures}
              onPreview={show}
            />
          )}
          {!!m.user && m.filenames !== "[]" && (
            <button
              type="button"
              className="chip"
              onClick={async () => {
                const version = visit.current;
                const here = () =>
                  visit.current === version && idRef.current === id;
                try {
                  const [raw] = await api<StoredAttachments[]>("attachments", {
                    mid: m.id,
                  });
                  if (!here()) return;
                  if (!raw) return info(uiText("原消息已移除"));
                  const { items, incomplete } = storedFiles(raw.files);
                  if (!items.length)
                    return info(
                      uiText("没有可预览的附件，原文件可能已损坏或移除。"),
                    );
                  show({ pictures: [], files: items });
                  if (incomplete)
                    info(uiText("部分附件无法读取，仅显示可用的文件。"));
                } catch (error) {
                  if (here())
                    info(uiText("读取附件失败。") + feedback(String(error)));
                }
              }}
            >
              <Paperclip />
              {storedFileLabel(m.filenames)}
            </button>
          )}
          {projectReply ? (
            <ProjectRun
              key={JSON.stringify([
                m.id,
                chat?.folder,
                m.projectMode === "web" ? chat?.profile : activeFolder?.root,
              ])}
              mid={m.id}
              state={m.state}
              created={m.created}
              elapsed={m.elapsed}
            >
              {content}
            </ProjectRun>
          ) : (
            content
          )}
          {bot && m.state === "done" && m.tool === "code" && (
            <ReviewPanel msg={m} />
          )}
          {bot &&
            m.state === "done" &&
            m.tool &&
            ["image", "compute", "auto"].includes(m.tool) && (
              <Media
                mid={m.id}
                edit={(p) => {
                  write({ ...empty(), tool: "image", images: [p] });
                  focus.current?.focus();
                }}
              />
            )}
          {m.notice && (
            <small className={m.state === "failed" ? "danger" : ""}>
              {feedback(m.notice)}
            </small>
          )}
          {suggestion?.action === "project" && previous && (
            <div className="row composerScope projectDestination">
              <small>{uiText("选择本机项目后继续")}</small>
              {activeFolder?.kind === "project" ? (
                <button
                  data-suggest-action="project"
                  className="choice"
                  disabled={suggestionPending}
                  onClick={() =>
                    void useSuggestion("project", previous, activeFolder)
                  }
                >
                  <FolderClosed />
                  {activeFolder.root
                    ? uiText("使用当前项目")
                    : uiText("绑定代码目录")}
                </button>
              ) : destinations.length <= 1 ? (
                <button
                  data-suggest-action="project"
                  className="choice"
                  disabled={suggestionPending}
                  onClick={() =>
                    void useSuggestion("project", previous, destinations[0])
                  }
                >
                  <FolderClosed />
                  {destinations[0]
                    ? uiText("带入 ") + destinations[0].name
                    : uiText("新建项目")}
                </button>
              ) : (
                <select
                  data-suggest-action="project"
                  aria-label={uiText("选择项目")}
                  disabled={suggestionPending}
                  value=""
                  onChange={(e) =>
                    void useSuggestion(
                      "project",
                      previous,
                      destinations.find((p) => p.id === e.target.value),
                    )
                  }
                >
                  <option value="" disabled>
                    {uiText("选择项目")}
                  </option>
                  {destinations.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                      {!p.root && uiText(" · 绑定目录")}
                    </option>
                  ))}
                  <option value="new-project">{uiText("新建项目…")}</option>
                </select>
              )}
            </div>
          )}
          {m.state !== "running" && (
            <div className="tools">
              {suggestion && suggestion.action !== "project" && previous && (
                <button
                  data-suggest-action={suggestion.action}
                  disabled={suggestionPending}
                  onClick={() =>
                    void useSuggestion(suggestion.action, previous)
                  }
                >
                  {suggestion.label}
                </button>
              )}
              {!!m.body && (
                <button
                  title={uiText("复制")}
                  onClick={async () => {
                    await copy(m.body);
                    info(uiText("已复制"));
                  }}
                >
                  <Copy />
                </button>
              )}
              {bot && m.state === "done" && (
                <>
                  <button
                    title={m.favorite ? uiText("取消收藏") : uiText("收藏")}
                    onClick={async () => {
                      await api("bookmark", { mid: m.source ?? m.id });
                      timeline.current?.favorite(m.id, 1 - m.favorite);
                      loadMessages((prev) =>
                        prev.map((x) =>
                          x.id === m.id
                            ? { ...x, favorite: 1 - x.favorite }
                            : x,
                        ),
                      );
                      refresh();
                    }}
                  >
                    <Bookmark fill={m.favorite ? "currentColor" : "none"} />
                  </button>
                  <button onClick={() => show({ mid: m.source ?? m.id })}>
                    <FileText />
                    {m.workflow === null
                      ? uiText("查看与导出")
                      : uiText(workflows[m.workflow] || "文档") +
                        uiText(" · 查看成果")}
                  </button>
                  {m.id === lastMessage?.id &&
                    (m.projectMode === "inspect" ||
                      m.projectMode === "preview") &&
                    activeFolder?.root && (
                      <button
                        title={uiText("将继续修改的要求带入输入框，发送后执行")}
                        disabled={busy || sending || !!reading}
                        onClick={async () => {
                          const current = latestComposer.current.draft;
                          const version = visit.current;
                          if (
                            hasComposerInput(current) &&
                            !(await confirm(
                              uiText("用继续修改的要求替换当前草稿吗？"),
                            ))
                          )
                            return;
                          if (
                            version !== visit.current ||
                            pendingFiles.current ||
                            current !== latestComposer.current.draft
                          )
                            return;
                          write({
                            ...empty(),
                            body: "继续修改",
                            tool: "code",
                            codeAgent: true,
                          });
                          focus.current?.focus();
                        }}
                      >
                        <Braces /> {uiText("继续修改")}
                      </button>
                    )}
                </>
              )}
              {!feedUnavailable &&
                !!m.canRetry &&
                m.id === lastMessage?.id &&
                previous?.user === 1 &&
                profile &&
                model === chat?.profile && (
                  <button
                    data-chat-retry={m.id}
                    disabled={
                      busy ||
                      sending ||
                      !!reading ||
                      savingApproval ||
                      bindingProject
                    }
                    title={uiText("用原消息和附件重试，保留当前草稿")}
                    onClick={() => void retryLast(m.id)}
                  >
                    <RefreshCw /> {uiText("重试")}
                  </button>
                )}
              {bot && m.state !== "done" && previous?.user === 1 && (
                <button
                  disabled={busy || sending || !!reading}
                  title={uiText("重新编辑")}
                  onClick={async () => {
                    const version = visit.current;
                    const draftAtClick = latestComposer.current.draft;
                    if (
                      hasComposerInput(draftAtClick) &&
                      !(await confirm(
                        uiText("要用原消息和附件替换当前草稿吗？"),
                      ))
                    )
                      return;
                    try {
                      const [raw] = await api<StoredAttachments[]>(
                        "attachments",
                        { mid: previous.id },
                      );
                      if (visit.current !== version || idRef.current !== id)
                        return;
                      if (!raw) return info(uiText("原消息已移除"));
                      if (
                        latestComposer.current.draft !== draftAtClick ||
                        pendingFiles.current
                      )
                        return info(uiText("草稿已更新，已保留当前输入内容。"));
                      const { files, images, incomplete } =
                        restoreAttachments(raw);
                      if (
                        !previous.body?.trim() &&
                        !files.length &&
                        !images.length
                      )
                        return info(
                          uiText("原消息没有可恢复的内容，已保留当前草稿。"),
                        );
                      const restored = draftForEditing(previous, files, images);
                      write((value) =>
                        value === draftAtClick ? restored : value,
                      );
                      focus.current?.focus();
                      if (incomplete)
                        info(
                          uiText(
                            "部分附件无法读取，已恢复可用内容。请核对草稿并补充缺失的附件。",
                          ),
                        );
                    } catch (error) {
                      if (visit.current === version && idRef.current === id)
                        info(
                          uiText("读取原消息失败，已保留当前草稿。") +
                            feedback(String(error)),
                        );
                    }
                  }}
                >
                  <RotateCcw /> {uiText("重新编辑")}
                </button>
              )}
            </div>
          )}
        </div>
      </article>
    );
  };
  const suggestions =
    slashIndex === null ? [] : slashItems(draft.body, !!activeFolder?.root);
  const highlighted = Math.min(slashIndex ?? 0, suggestions.length - 1);
  function chooseSuggestion(index: number) {
    const { value } = suggestions[index];
    setSlashIndex(null);
    if (typeof value === "number") return workflow(value);
    write((v) => ({ ...v, body: "" }));
    selectTool(value);
  }
  function promptKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    const action = promptKey(e.nativeEvent, highlighted, suggestions.length);
    if (action == null) return;
    if (action === "recall" || action === "newer") {
      if (
        !messages.length ||
        sending ||
        reading ||
        pendingFiles.current ||
        !promptHistory.canMove(action, draft, e.currentTarget)
      )
        return;
      e.preventDefault();
      setSlashIndex(null);
      void promptHistory
        .move(action, draft, messages, hasOld, (before) =>
          api<Msg[]>("messages", { id, before }),
        )
        .then((next) => {
          if (next) write((value) => (value === draft ? next : value));
        })
        .catch((error) => info(feedback(String(error))));
      return;
    }
    e.preventDefault();
    if (typeof action === "number") setSlashIndex(action);
    else if (action === "dismiss") {
      e.stopPropagation();
      setSlashIndex(null);
    } else if (action === "select") chooseSuggestion(highlighted);
    else if (!e.repeat) {
      const alternate = (e.ctrlKey || e.metaKey) && !e.altKey;
      void send(
        busy ? followupMode(projectFollowup, canSteer, alternate) : undefined,
      );
    }
  }
  const composer = (
    <div className={id ? "composeWrap" : "composeWrap newChat"}>
      {id && (
        <FollowupQueue
          key={id}
          id={id}
          mid={activeMid}
          steerable={steerable}
          paused={paused}
          disabled={
            sending ||
            !!reading ||
            bindingProject ||
            stopping ||
            savingApproval ||
            restoringSuggestion !== undefined
          }
          edit={editQueued}
          info={info}
        />
      )}
      {budget && (
        <button className="danger" onClick={() => show("usage")}>
          {budget}
        </button>
      )}
      {loaded &&
        !id &&
        !folder &&
        !draft.body &&
        !draft.files.length &&
        !draft.images.length &&
        !draft.tool &&
        draft.workflow === null && (
          <Welcome
            key={guide}
            connected={meta.profiles.length > 0}
            onConnect={() => show("settings")}
            onPrivacy={() => show("privacy")}
            onSample={(body) => {
              write((prev) => (prev.body ? prev : { ...prev, body }));
              requestAnimationFrame(() =>
                document.querySelector<HTMLTextAreaElement>("#prompt")?.focus(),
              );
            }}
          />
        )}
      <div className="composer">
        <ChromeExport body={draft.body} />
        <Slash
          items={suggestions}
          active={highlighted}
          highlight={setSlashIndex}
          choose={chooseSuggestion}
        />
        {autoProject && activeFolder?.root && (
          <div className="row composerScope">
            <span
              className="projectAudience"
              data-task-mode="auto"
              style={{ marginLeft: 0 }}
              title={uiText(
                "{0}\n模型决定直接回答或使用项目工具；操作遵循当前权限：{1}。",
                displayProjectPath(activeFolder!.root!),
                approval === "fullAccess"
                  ? uiText("完全访问权限")
                  : approval === "assist"
                    ? uiText("帮我批准，敏感操作先询问")
                    : approval === "full"
                      ? uiText("允许自动修改文件，命令先询问")
                      : uiText("请求批准，操作前询问"),
              )}
            >
              {activeFolder!.name} {uiText("· 自动")}
            </span>
            {draft.tool === "code" &&
              draft.codeAgent === true &&
              !!draft.paths?.length && (
                <button className="choice" onClick={() => show("code")}>
                  {draft.paths.length} {uiText("个阅读起点")}
                </button>
              )}
            <button
              title={uiText("仅本轮普通对话，不使用项目或联网工具")}
              aria-label={uiText("切换为普通对话")}
              onClick={() => selectTool("")}
            >
              <X />
            </button>
          </div>
        )}
        {explicitPlainChat(draft) && (
          <div className="row composerScope">
            <small>{uiText("本轮普通对话")}</small>
            <button
              type="button"
              title={uiText("恢复模型自动判断")}
              onClick={() =>
                write((value) => ({
                  ...value,
                  codeAgent: undefined,
                  previousMode: undefined,
                  previousRequest: undefined,
                }))
              }
            >
              {uiText("恢复自动")}
            </button>
          </div>
        )}
        {!autoProject && (draft.tool || codeTaskSelected) && (
          <div className="row composerScope">
            <button
              className="choice"
              onClick={() =>
                codeTaskSelected ? show("code") : show("control")
              }
            >
              {codeTaskSelected
                ? uiText("选定文件")
                : toolLabels[draft.tool || ""]}
              {codeTaskSelected &&
                (draft.paths?.length
                  ? uiText(" · {0} 个文件", draft.paths.length)
                  : uiText(" · 自动推荐"))}
            </button>
            <button
              title={uiText("取消工具")}
              aria-label={uiText("取消工具")}
              onClick={() =>
                write((value) => ({
                  ...value,
                  tool: "",
                  paths: undefined,
                  codeAgent: undefined,
                  previousMode: undefined,
                  previousRequest: undefined,
                }))
              }
            >
              <X />
            </button>
            {taskMode && profile && (
              <small
                className="projectAudience"
                data-task-mode={taskMode}
                title={profile.url}
              >
                {taskMode === "selected"
                  ? activeFolder?.root
                    ? uiText("仅处理所选文件 · ")
                    : uiText("请绑定项目目录 · ")
                  : uiText("仅网页操作 · ")}
                {uiText("由 {0} 处理", profile.name)}
              </small>
            )}
          </div>
        )}
        {draft.workflow !== null && (
          <div className="row selection">
            <span className="choice">
              <FilePenLine />
              {uiText(workflows[draft.workflow])}
              <button onClick={() => workflow(null)} title={uiText("取消模板")}>
                <X />
              </button>
            </span>
            <div className="grow" />
            <button
              onClick={() =>
                write((v) => ({
                  ...v,
                  body: uiText(examples[v.workflow ?? 0] || examples[0]),
                }))
              }
            >
              {uiText("填入示例")}
            </button>
          </div>
        )}
        {draft.files.length + draft.images.length + reading > 0 && (
          <div className="attached">
            {reading > 0 && (
              <span className="readingFiles" role="status">
                <Paperclip aria-hidden="true" />
                {uiText("正在读取")} {reading} {uiText("个附件…")}
              </span>
            )}
            {draft.files.map((f, i) => (
              <button
                key={i}
                onClick={() =>
                  write((v) => ({
                    ...v,
                    files: v.files.filter((_, j) => j !== i),
                  }))
                }
              >
                <FileText />
                {f.name}
                <X />
              </button>
            ))}
            {draft.images.map((f, i) => (
              <button
                key={"img" + i}
                title={uiText("移除图片")}
                onClick={() =>
                  write((v) => ({
                    ...v,
                    images: v.images.filter((_, j) => j !== i),
                  }))
                }
              >
                <img src={"data:" + f.mediaType + ";base64," + f.data} />
                <X />
              </button>
            ))}
          </div>
        )}
        <textarea
          ref={focus}
          id="prompt"
          aria-controls={suggestions.length ? "slash-list" : undefined}
          aria-autocomplete="list"
          aria-activedescendant={
            suggestions.length ? "slash-" + highlighted : undefined
          }
          value={draft.body}
          onChange={(e) => {
            const body = e.target.value;
            setSlashIndex(body.startsWith("/") ? 0 : null);
            write((v) => ({ ...v, body }));
          }}
          rows={id ? 2 : 3}
          placeholder={
            busy && !followupBlocked
              ? canSteer
                ? primary === "steer"
                  ? uiText("Enter 补充本轮，{0}Enter 排队发送…", mod)
                  : uiText("Enter 排队发送，{0}Enter 补充本轮…", mod)
                : uiText("补充要求，按 Enter 排队发送…")
              : draft.tool === "browser"
                ? uiText(
                    "输入网址或描述网页操作，例如：打开 http://localhost:5173/ 检查首页…",
                  )
                : draft.workflow !== null
                  ? uiText("输入要求或添加资料…")
                  : draft.tool && draft.tool !== "code"
                    ? toolLabels[draft.tool] + "…"
                    : activeFolder?.root && draft.codeAgent !== false
                      ? uiText("想在这个项目里做什么？")
                      : uiText("给 LeysenaAI 发消息…")
          }
          onPaste={(e) => {
            const files = Array.from(e.clipboardData.files);
            if (files.length) {
              e.preventDefault();
              void attachFiles(files);
            }
          }}
          onKeyDown={promptKeyDown}
          onCompositionStart={() => promptHistory.cancelLoad()}
          onBlur={() => {
            promptHistory.cancelLoad();
            setSlashIndex(null);
          }}
        />
        {busy &&
          !!(
            draft.body.trim() ||
            draft.files.length ||
            draft.images.length
          ) && (
            <FollowupActions
              disabled={
                sending ||
                !!reading ||
                bindingProject ||
                feedUnavailable ||
                savingApproval ||
                restoringSuggestion !== undefined ||
                pendingSelectionKeys.includes(selectionKey)
              }
              blocked={followupBlocked}
              canSteer={canSteer}
              primary={primary}
              modifier={mod}
              send={send}
            />
          )}
        <div className="composeTools">
          <ComposerAdd
            key={id || "new:" + folder}
            project={activeFolder?.kind === "project"}
            browserAvailable
            attach={attachFiles}
            library={() => go(libraryPage)}
            select={selectTool}
            workflow={workflow}
          />
          {autoProject && !activeFolder?.root && (
            <button
              type="button"
              title={uiText("仅本轮普通对话，不使用自动工具")}
              aria-label={uiText("切换为普通对话")}
              onClick={() => selectTool("")}
            >
              <MessageSquare />
            </button>
          )}
          <ApprovalMenu
            mode={approval}
            onSettings={() => show("control")}
            onSaving={setSavingApproval}
            saving={savingApproval}
            onError={info}
            running={busy}
          />
          <div className="grow" />
          {meta.profiles.length ? (
            <label
              className="pick model composeSelect composeSelectConnection"
              title={profile?.url}
            >
              <select
                aria-label={uiText("选择连接")}
                value={model}
                disabled={sending || busy}
                onChange={(e) => {
                  if (e.target.value === "manage") show("settings");
                  else if (e.target.value === "reset")
                    void resetGeneration().catch((e) =>
                      info(feedback(String(e))),
                    );
                  else choose(e.target.value);
                }}
              >
                {meta.profiles.map((p) => (
                  <option value={p.id} key={p.id}>
                    {p.name}
                    {(p.member || p.access) && p.name !== connectionLabel(p)
                      ? "（" + connectionLabel(p) + "）"
                      : ""}{" "}
                  </option>
                ))}
                {chat?.fixedModel && chat.profile === model && (
                  <option value="reset">{uiText("恢复连接默认模型")}</option>
                )}
                <option value="manage">{uiText("管理连接…")}</option>
              </select>
              <ChevronDown aria-hidden="true" />
            </label>
          ) : (
            <span className="offlineLabel">{uiText("尚未连接")}</span>
          )}
          {profile && (
            <ModelOptions
              key={selectionKey}
              profile={profile}
              value={selection}
              onChange={selectGeneration}
              pending={pendingSelectionKeys.includes(selectionKey)}
              onPendingChange={(pending) =>
                markSelectionPending(selectionKey, pending ? 1 : -1)
              }
              disabled={sending || busy}
            />
          )}
          {busy && (
            <button
              id="pause"
              title={
                generating?.tool === "agent"
                  ? paused
                    ? uiText("继续后续步骤")
                    : uiText("暂停后续步骤")
                  : paused
                    ? uiText("继续接收")
                    : uiText("暂停接收")
              }
              onClick={() =>
                api(paused ? "resume" : "pause", { id, mid: activeMid })
              }
            >
              {paused ? <Play /> : <Pause />}
            </button>
          )}
          <button
            id="send"
            title={
              busy
                ? uiText("停止生成")
                : reading
                  ? uiText("正在读取附件…")
                  : uiText("发送 · Enter")
            }
            disabled={
              sending ||
              bindingProject ||
              restoringSuggestion !== undefined ||
              (!busy && (feedUnavailable || savingApproval || reading > 0)) ||
              pendingSelectionKeys.includes(selectionKey)
            }
            className="send"
            onClick={() =>
              busy ? api("stop", { id, mid: activeMid }) : send()
            }
          >
            {busy ? <Square fill="currentColor" /> : <ArrowUp />}
          </button>
        </div>
      </div>
    </div>
  );
  return (
    <BrowserShell
      folded={fold}
      openLink={(url) => {
        if (activeLayer === document.body) chatSummary.dismissReview();
        browser.open(url);
      }}
    >
      {!fold && (
        <aside className="side">
          <div className="brand">
            <img src={logo} />
            LeysenaAI
            <div className="grow" />
            <button title={uiText("收起侧栏")} onClick={toggleSidebar}>
              <PanelLeft />
            </button>
          </div>
          <button className="new" onClick={() => home()}>
            <SquarePen />
            {uiText("新建对话")}
            <div className="grow" />
            <kbd>{mod}N</kbd>
          </button>
          <nav>
            {nav.map(([label, Icon], i) => (
              <button
                key={i}
                className={page === i ? "active" : ""}
                onClick={() => go(i)}
              >
                <Icon />
                {uiText(label)}
              </button>
            ))}
          </nav>
          <div className="finder">
            <Search />
            <input
              placeholder={uiText("搜索项目、分组和会话")}
              value={q}
              onChange={(e) => {
                search(e.target.value);
              }}
            />
            {q ? (
              <button title={uiText("清空搜索")} onClick={() => search("")}>
                <X />
              </button>
            ) : (
              <button
                className="openCommands"
                title={uiText("搜索与命令")}
                aria-label={uiText("搜索与命令")}
                onClick={() => show("commands")}
              >
                <kbd>{mod}K</kbd>
              </button>
            )}
          </div>
          <div className="sidelist">
            {!q.trim() &&
              (["project", "group"] as const).map((kind) => (
                <React.Fragment key={kind}>
                  <div className="heading">
                    {kind === "project" ? uiText("项目") : uiText("分组")}
                    <div className="grow" />
                    <button
                      title={
                        kind === "project"
                          ? uiText("新建项目")
                          : uiText("新建分组")
                      }
                      onClick={() =>
                        show({
                          folder: { id: "", name: "", instructions: "", kind },
                        })
                      }
                    >
                      <Plus />
                    </button>
                  </div>
                  {meta.folders
                    .filter((f) => f.kind === kind)
                    .map((f) => (
                      <React.Fragment key={f.id}>
                        <div
                          className={
                            "entry " + (target === f.id && !id ? "active" : "")
                          }
                          key={f.id}
                        >
                          <button
                            className="grow"
                            aria-expanded={expanded.includes(f.id)}
                            aria-label={
                              expanded.includes(f.id)
                                ? undefined
                                : folderActivity(
                                    f.name,
                                    activity.folders.get(f.id),
                                  )
                            }
                            onClick={() => {
                              const next = expanded.includes(f.id)
                                ? expanded.filter((k) => k !== f.id)
                                : [...expanded, f.id];
                              expandFolder(next);
                              search("");
                            }}
                          >
                            {expanded.includes(f.id) ? (
                              <ChevronDown />
                            ) : (
                              <ChevronRight />
                            )}
                            <FolderClosed />
                            <span>{f.name}</span>
                            {!expanded.includes(f.id) && (
                              <ActivityIcon
                                state={activity.folders.get(f.id)}
                              />
                            )}
                          </button>
                          <button
                            title={uiText("在这里新建对话")}
                            onClick={() => home(f.id)}
                          >
                            <Plus />
                          </button>
                          <button
                            title={uiText("编辑")}
                            onClick={() => show({ folder: f })}
                          >
                            <MoreHorizontal />
                          </button>
                        </div>
                        {expanded.includes(f.id) && (
                          <FolderChats
                            folder={f.id}
                            activity={activity.chats}
                            tick={tick}
                            active={page === 0 ? chat : null}
                            open={(c) => switchTo(c)}
                            manage={(c) => show({ chat: c })}
                          />
                        )}
                      </React.Fragment>
                    ))}
                </React.Fragment>
              ))}
            <div className="heading recent">
              {q.trim() ? uiText("搜索结果") : uiText("最近会话")}
            </div>
            {rows.map((c) => (
              <SidebarEntry
                key={c.id}
                chat={c}
                selected={c.id === id && page === 0}
                state={activity.chats.get(c.id)}
                open={(chat) => switchTo(chat)}
                manage={(chat) => show({ chat })}
              />
            ))}
            {chatListError ? (
              <>
                <small className="hint" role="alert" title={chatListError}>
                  {rows.length
                    ? uiText("更多会话加载失败")
                    : uiText("会话加载失败")}
                </small>
                <button type="button" onClick={retryChatList}>
                  {uiText("重新加载会话")}
                </button>
              </>
            ) : searching ? (
              <small className="hint" role="status">
                {q.trim() ? uiText("正在搜索…") : uiText("加载中…")}
              </small>
            ) : !rows.length ? (
              <small className="hint">
                {q.trim() ? uiText("没有匹配的会话") : uiText("暂无会话")}
              </small>
            ) : (
              more && <button onClick={load}>{uiText("更多会话")}</button>
            )}
          </div>
          <footer>
            <button
              className="connectionsEntry"
              title={uiText("模型连接")}
              onClick={() => show("settings")}
            >
              <Plug />
              {uiText("模型连接")}
            </button>
            <div className="grow" />
            <UsageQuick
              profile={baseProfile}
              tick={tick}
              onManage={() => show("usage")}
              onConnect={() => show("settings")}
            />
            <button
              className="settingsEntry"
              title={uiText("设置")}
              onClick={() => show("preferences")}
            >
              <SettingsIcon />
              {uiText("设置")}
            </button>
          </footer>
        </aside>
      )}
      <main>
        <div className="top">
          {fold && (
            <>
              <button title={uiText("展开侧栏")} onClick={toggleSidebar}>
                <PanelLeft />
              </button>
              <button onClick={() => home()} title={uiText("新建对话")}>
                <SquarePen />
              </button>
              <button
                title={uiText("搜索与命令")}
                onClick={() => show("commands")}
              >
                <Search />
              </button>
            </>
          )}
          {page === 0 && activeFolder && (
            <button
              className="chatProjectTitle"
              title={activeFolder.name}
              onClick={() => show({ folder: activeFolder })}
            >
              <FolderClosed />
              <span>{activeFolder.name}</span>
            </button>
          )}
          <strong>
            {page ? uiText(nav[page][0]) : chat?.title || uiText("工作台")}
          </strong>
          <div className="grow" />
          {updateVersion && (
            <button
              type="button"
              className="updateAvailable"
              onClick={() => show("support")}
            >
              {tr("可更新至", "Update to")} {updateVersion}
            </button>
          )}
          {page === 0 && !!messages.length && !fold && (
            <button
              aria-label={uiText("在当前会话中查找")}
              title={uiText("在当前会话中查找 · ") + mod + "F"}
              onClick={() => show("find")}
            >
              <Search />
            </button>
          )}
          {!browser.visible && (
            <button
              title={
                browser.hidden ? uiText("恢复浏览器") : uiText("打开浏览器")
              }
              className={browser.hidden ? "resumeBrowser" : ""}
              onClick={() => {
                if (!browser.hidden) return focusBrowser();
                chatSummary.dismissReview();
                browser.restore();
              }}
            >
              <Globe />
            </button>
          )}
          {page === 0 && activeFolder?.kind === "project" && (
            <button
              className="chatHeaderAction"
              title={uiText("代码工作区")}
              aria-label={uiText("代码工作区")}
              onClick={() => show("code")}
            >
              <Braces />
              <span>{uiText("代码工作区")}</span>
            </button>
          )}
          {page === 0 && (
            <button
              className="chatHeaderAction"
              title={uiText("实时语音")}
              aria-label={uiText("实时语音")}
              onClick={() => show("voice")}
            >
              <Mic />
              <span>{uiText("语音")}</span>
            </button>
          )}
          {fold && (
            <>
              <UsageQuick
                profile={baseProfile}
                tick={tick}
                onManage={() => show("usage")}
                onConnect={() => show("settings")}
              />
              <button
                title={uiText("设置")}
                onClick={() => show("preferences")}
              >
                <SettingsIcon />
              </button>
            </>
          )}
          {page === 0 && chat && (
            <button title={uiText("会话管理")} onClick={() => show({ chat })}>
              <MoreHorizontal />
            </button>
          )}
          {page === 0 && chatSummary.button}
          {page !== 0 && (
            <button onClick={() => go(0)}>
              <MessageSquare />
              {uiText("返回对话")}
            </button>
          )}
        </div>
        {page === 0 ? (
          <>
            {id && feed.error && (
              <div className="chatReadError" role="alert">
                <span title={feed.error}>
                  {messages.length
                    ? uiText("会话更新失败，已保留原消息")
                    : uiText("会话加载失败")}
                </span>
                <button
                  type="button"
                  className="textlink"
                  disabled={feed.loading}
                  onClick={() => void reload(id)}
                >
                  <RefreshCw />{" "}
                  {feed.loading ? uiText("正在重试…") : uiText("重新加载消息")}
                </button>
              </div>
            )}
            {!!id &&
              (messages.length ? (
                <ChatTimeline
                  key={id}
                  id={id}
                  ref={timeline}
                  recent={messages}
                  waiting={activity.chats.get(id) === "waiting"}
                  memory={positions.current}
                  renderRow={row}
                  info={info}
                />
              ) : (
                <div className="messages" aria-busy={!!feed.loading}>
                  {feed.loading && !feed.error && (
                    <div className="commandStatus" role="status">
                      {uiText("正在加载会话…")}
                    </div>
                  )}
                </div>
              ))}
            {composer}
          </>
        ) : page === 1 ? (
          <Tasks
            {...shared}
            start={() => home()}
            artifacts={false}
            show={(mid) => show({ mid })}
          />
        ) : page === libraryPage ? (
          <Library {...shared} attach={attach} show={(mid) => show({ mid })} />
        ) : (
          <Jobs
            {...shared}
            initial={quick}
            consumed={() => plan(null)}
            saved={() => {
              info(uiText("已创建定时任务"));
            }}
          />
        )}
      </main>
      {page === 0 && chatSummary.panel}
      {browser.pane}
      {pop === "find" ? (
        <MessageSearch
          id={id}
          close={close}
          locate={(mid) => timeline.current?.locate(mid)}
        />
      ) : pop === "commands" ? (
        <CommandMenu
          current={page === 0 ? id : ""}
          folders={meta.folders}
          openChat={open}
          startChat={home}
          close={close}
          commands={[
            ...(page === 0 && messages.length
              ? [
                  {
                    label: uiText("在当前会话中查找"),
                    keywords: uiText("搜索消息 find"),
                    icon: Search,
                    shortcut: mod + "F",
                    run: () => show("find"),
                  },
                ]
              : []),
            {
              label: uiText("新建对话"),
              keywords: uiText("新建会话 new chat"),
              icon: SquarePen,
              shortcut: mod + "N",
              run: () => home(),
            },
            {
              label: browser.visible
                ? uiText("聚焦网页地址")
                : browser.hidden
                  ? uiText("恢复浏览器")
                  : uiText("打开浏览器"),
              keywords: uiText("浏览器 网址 网页 地址栏 browser url"),
              icon: Globe,
              shortcut: mod + "L",
              run: focusBrowser,
            },
            {
              label: uiText("新建浏览器标签页"),
              keywords: uiText("新建网页 tab browser"),
              icon: Plus,
              shortcut: mod + "T",
              run: () => {
                chatSummary.dismissReview();
                browser.newTab();
              },
            },
            {
              label: uiText("设置"),
              keywords: uiText("偏好设置 settings preferences"),
              icon: SettingsIcon,
              shortcut: mod + ",",
              run: () => show("preferences"),
            },
            {
              label: fold ? uiText("展开侧栏") : uiText("收起侧栏"),
              keywords: uiText("侧边栏 sidebar"),
              icon: PanelLeft,
              shortcut: mod + "B",
              run: toggleSidebar,
            },
            {
              label: uiText("模型连接"),
              keywords: uiText("模型设置 models connections"),
              icon: Plug,
              run: () => show("settings"),
            },
            ...nav.map(([label, icon], i) => ({
              label: uiText(label),
              icon,
              run: () => {
                browser.shrink();
                go(i);
              },
            })),
          ]}
        />
      ) : pop === "settings" ||
        pop === "privacy" ||
        pop === "support" ||
        pop === "preferences" ||
        pop === "usage" ||
        pop === "control" ? (
        <AppSettings
          key={pop}
          {...shared}
          initial={
            pop === "privacy" || pop === "support"
              ? pop
              : pop === "usage"
                ? "usage"
                : pop === "settings"
                  ? "models"
                  : pop === "control"
                    ? "tools"
                    : "general"
          }
          model={model}
          replay={() => {
            savePreference("welcome", "started");
            resetGuide((v) => v + 1);
            close();
            if (
              id ||
              folder ||
              page ||
              draft.body ||
              draft.files.length ||
              draft.images.length ||
              draft.tool ||
              draft.workflow !== null
            )
              info(
                tr(
                  "在空白新对话中查看引导。",
                  "Open a blank chat to see the guide.",
                ),
              );
          }}
          choose={choose}
          signIn={signIn}
          appearance={appearance}
          onAppearance={setAppearance}
          details={replyDetails}
          onDetails={setReplyDetails}
          projectFollowup={projectFollowup}
          onProjectFollowup={setProjectFollowup}
        />
      ) : pop === "voice" ? (
        <Voice profiles={meta.profiles} p={profile} close={close} />
      ) : pop === "code" ? (
        <CodePicker
          project={activeFolder}
          bind={async (project) => {
            await bindCurrentProject(project);
          }}
          binding={bindingProject}
          draft={{
            ...draft,
            codeAgent: draft.codeAgent ?? true,
          }}
          close={close}
          done={(paths, codeAgent) => {
            write({
              ...draft,
              tool: "code",
              paths,
              codeAgent,
              workflow: null,
              previousMode: undefined,
              previousRequest: undefined,
            });
            close();
            focus.current?.focus();
          }}
        />
      ) : (
        pop &&
        ("plans" in pop ? (
          <BindJobs
            jobs={meta.jobs}
            folder={target}
            chat={id}
            mode={pop.plans}
            close={close}
            done={async (k) => {
              close();
              refresh();
              if (k !== id) {
                const [next] = await api<Chat[]>("chat", { id: k });
                if (next && idRef.current === id) switchTo(next);
              }
              info(uiText("已更新计划"));
            }}
          />
        ) : "folder" in pop ? (
          <FolderEdit {...shared} folder={pop.folder} />
        ) : "chat" in pop ? (
          <ChatEdit
            {...shared}
            chat={pop.chat}
            onModelSaved={() => {
              setSelections((previous) => {
                const next = { ...previous };
                delete next[JSON.stringify([pop.chat.id, pop.chat.profile])];
                return next;
              });
            }}
            removed={() => {
              if (id === pop.chat.id) home();
            }}
          />
        ) : "mid" in pop ? (
          <Result {...shared} mid={pop.mid} />
        ) : (
          <Modal title={uiText("本轮附件")} close={close} wide>
            <div className="preview">
              {pop.pictures.map((p, i) => (
                <img
                  className="previewImg"
                  key={i}
                  src={"data:" + p.mediaType + ";base64," + p.data}
                />
              ))}
              {pop.files.map((p, i) => (
                <details key={i}>
                  <summary>{p.name}</summary>
                  <pre>{p.text}</pre>
                </details>
              ))}
            </div>
          </Modal>
        ))
      )}
      {(connecting || loginError) && (
        <Modal title={uiText("使用 ChatGPT 登录")} close={close}>
          {connecting ? (
            <>
              <p role="status">
                {cancelling
                  ? uiText("正在取消登录…")
                  : uiText(
                      "正在连接 Codex。如浏览器打开了登录页，请在页面上完成授权。",
                    )}
              </p>
              <small>
                {uiText(
                  "授权后自动选择可用模型，仅使用 ChatGPT 额度。此登录与本机其他 Codex 账号分开保存。",
                )}
              </small>
              <div className="bar loginActions">
                <button
                  className="outline"
                  disabled={cancelling}
                  onClick={close}
                >
                  {uiText("取消登录")}
                </button>
              </div>
            </>
          ) : (
            <>
              <p role="alert" className="danger">
                {loginError}
              </p>
              <div className="bar loginActions">
                <button className="primary" onClick={() => void signIn()}>
                  {uiText("重新登录")}
                </button>
                <button onClick={close}>{uiText("返回模型中心")}</button>
              </div>
            </>
          )}
        </Modal>
      )}
      <FeedbackToast message={toast} onDismiss={() => notice("")} />
    </BrowserShell>
  );
}
createRoot(document.getElementById("root")!).render(
  <StartupGate
    onReady={() => {
      if (import.meta.env.MODE === "smoke")
        void import("./smoke").then((s) => s.run());
    }}
  >
    <App />
    <ConfirmationHost />
  </StartupGate>,
);
