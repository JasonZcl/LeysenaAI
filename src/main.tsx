import {
  codeRoute,
  followup,
  interruptedProjectTask,
  resolveCodeMode,
  requireCodeContext,
  type CodeContext,
} from "./actions";
import { projectCommandIntent } from "./project-command";
import { ProjectRun } from "./project-run";
import { displayProjectPath } from "./project-progress";
import { ChatStreams } from "./chat-stream";
import { chatListComponents, useChatScroll } from "./chat-scroll";
import { useChatSummary } from "./chat-summary";
import { MessagePictures } from "./MessagePictures";
import { StreamingBody } from "./streaming-body";
import { BrowserShell, useBrowserPane } from "./browser-pane";
import { CommandMenu } from "./command-menu";
import { workspaceShortcut } from "./workspace-shortcuts";
import { PlainLinks } from "./web-links";
import { connectionEvent } from "./connection-events";
import { connectionLabel } from "./providers";
import { ModelOptions, type Selection } from "./ModelOptions";
import { ApprovalMenu, useApprovalMode } from "./ApprovalMenu";
import { ComposerAdd } from "./ComposerAdd";
import { previousPrompt, promptKey, readAttachments } from "./composer-input";
import { peekModelCatalog } from "./model-catalog-cache";
import { modelControls } from "./model-controls";
import { AppSettings, type Appearance } from "./AppSettings";
import { UsageQuick } from "./UsageQuick";
import { StartupGate } from "./Startup";
import { BindJobs, scheduleDraft, scheduleIntent } from "./schedule";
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
import { useBudget } from "./control";
import {
  confirm,
  ConfirmationHost,
  FeedbackToast,
  useActiveLayer,
} from "./dialogs";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { listen } from "@tauri-apps/api/event";
import { Virtuoso } from "react-virtuoso";
import {
  ArrowUp,
  BookOpen,
  Braces,
  Check,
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
  Pin,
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
  ChatEdit,
  FolderEdit,
  Jobs,
  Library,
  Message,
  Modal,
  Result,
  Tasks,
  useRows,
} from "./views";
import "./style.css";
import "./composer-controls.css";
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
const init: Meta = { profiles: [], folders: [], jobs: [], paused: [] };
type Pop =
  | "commands"
  | "settings"
  | "preferences"
  | "usage"
  | "control"
  | "code"
  | "voice"
  | { plans: "list" | "bind" | "remove"; previous?: string }
  | { folder: Folder }
  | { chat: Chat }
  | { mid: number }
  | { pictures: Picture[]; files: Attachment[] }
  | null;
type Change = { id: string; mid: number; finished?: boolean };
function FolderChats({
  folder,
  tick,
  open,
  manage,
  active,
}: {
  folder: string;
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
  } = useRows<Chat>("chats", { id: folder }, tick);
  const first = [
    ...rows.filter((c) => c.pinned),
    ...rows.filter((c) => !c.pinned).slice(0, 5),
  ];
  const entries = all ? [...rows] : first;
  if (
    active &&
    (active.folder === folder || active.secondary === folder) &&
    !entries.some((c) => c.id === active.id)
  )
    entries.push(active);
  return (
    <div data-folder-chats={folder} style={{ paddingLeft: 18 }}>
      {entries.map((c) => (
        <div
          key={c.id}
          className={"entry " + (active?.id === c.id ? "active" : "")}
        >
          <button className="grow" title={c.title} onClick={() => open(c)}>
            {c.pinned ? <Pin /> : <MessageSquare />}
            <span>{c.title}</span>
          </button>
          <button onClick={() => manage(c)} title="管理会话">
            <MoreHorizontal />
          </button>
        </div>
      ))}
      {!entries.length && <small className="hint">暂无会话</small>}
      {all && hasMore && <button onClick={load}>加载更多会话</button>}
      {(all || hasMore || rows.length > first.length) && (
        <button onClick={() => expand(!all)}>
          {all ? "收起会话" : "查看全部会话"}
        </button>
      )}
    </div>
  );
}
function App() {
  const [expanded, expandFolder] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.expandedFolders || "[]");
    } catch {
      return [];
    }
  });

  const [quick, plan] = useState<ReturnType<typeof scheduleDraft> | null>(null);
  const [page, go] = useState(0),
    [meta, metaSet] = useState(init),
    [tick, update] = useState(0);
  const [chat, current] = useState<Chat | null>(null),
    [folder, group] = useState("");
  const [messages, loadMessages] = useState<Msg[]>([]),
    [hasOld, older] = useState(false),
    [first, setFirst] = useState(1000000);
  const [model, choose] = useState<string>(localStorage.model || ""),
    [dark, theme] = useState(localStorage.dark === "true");
  const [appearance, setAppearance] = useState<Appearance>(() =>
    ["system", "light", "dark"].includes(localStorage.appearance)
      ? (localStorage.appearance as Appearance)
      : localStorage.getItem("dark") == null
        ? "system"
        : localStorage.dark === "true"
          ? "dark"
          : "light",
  );
  const [replyDetails, setReplyDetails] = useState(
    localStorage.replyDetails === "true",
  );
  const [selections, setSelections] = useState<Record<string, Selection>>({});
  const [savingApproval, setSavingApproval] = useState(false);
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
  const [reading, setReading] = useState(0);
  const pendingFiles = useRef(0);
  const info = useCallback((s: string) => notice(s), []);
  const approval = useApprovalMode(info);
  const { showLatest, jumpToLatest, scrollerRef, align } = useChatScroll();
  const [streams] = useState(() => new ChatStreams());
  const rev = useRef(0),
    visit = useRef(0),
    openRev = useRef(0),
    loadingHistory = useRef<number | null>(null),
    idRef = useRef(""),
    drafts = useRef(new Map<string, { draft: Draft; model: string }>());
  const focus = useRef<HTMLTextAreaElement>(null);

  const id = chat?.id || "",
    target = chat ? chat.folder : folder;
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
      if (!activeFolder?.root) return show("code");
      write((draft) => ({
        ...draft,
        tool: "code",
        codeAgent: true,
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
    if (tool === "browser" && !activeFolder?.root)
      return info("请先进入已绑定代码目录的项目，再使用独立浏览器。");
    if (tool === "schedule") {
      go(jobsPage);
      return;
    }
    write((prev) => ({
      ...prev,
      body: prev.body.startsWith("/") ? "" : prev.body,
      tool,
      workflow: tool === "image" || tool === "browser" ? null : prev.workflow,
      paths: undefined,
      codeAgent: !tool && codeTaskSelected ? false : undefined,
      previousMode: undefined,
      previousRequest: undefined,
    }));
    focus.current?.focus();
  }
  const generating = messages.find((m) => m.state === "running");
  const busy = !!generating;
  const paused = meta.paused.includes(id);
  const activeFolder = meta.folders.find((f) => f.id === target);
  const lastMessage = messages.at(-1);
  const browser = useBrowserPane();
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
    runningMid: generating?.id,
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
  const interrupted =
    activeFolder?.root && profile && chat?.profile === profile.id
      ? interruptedProjectTask(draft, approval, messages)
      : undefined;
  const contextId = interrupted?.anchorId ?? lastMessage?.id;
  const route = interrupted
    ? { agent: true, inherit: true, fixedMode: undefined }
    : codeRoute(draft, approval, !!activeFolder?.root, lastMessage?.tool);
  const inherit = route?.inherit === true;
  const inheritanceKey = JSON.stringify([
    id,
    lastMessage?.id,
    contextId,
    lastMessage?.state,
    activeFolder?.id,
    activeFolder?.root,
  ]);
  const [inheritance, setInheritance] = useState<{
    key: string;
    valid: boolean;
    mode?: string;
  }>();
  useEffect(() => {
    if (
      !inherit ||
      !activeFolder?.root ||
      !lastMessage ||
      lastMessage.state === "running"
    )
      return;
    let alive = true;
    void api<CodeContext[] | null>("codeContext", { id, mid: contextId })
      .then((context) => {
        if (alive)
          setInheritance({
            key: inheritanceKey,
            valid: !!context?.length,
            mode: context?.[0]?.mode,
          });
      })
      .catch(() => {
        if (alive) setInheritance({ key: inheritanceKey, valid: false });
      });
    return () => {
      alive = false;
    };
  }, [inheritanceKey, inherit]);
  const codeTaskSelected = !!route;
  const showCodeScope =
    codeTaskSelected &&
    (!inherit ||
      (!!activeFolder?.root &&
        (lastMessage?.state === "running" ||
          (inheritance?.key === inheritanceKey && inheritance.valid))));
  const projectAgentSelected = route?.agent === true;
  const projectAgentMode = projectAgentSelected && showCodeScope;
  const taskMode =
    route?.fixedMode ??
    (showCodeScope && !busy && draft.body.trim() && approval
      ? resolveCodeMode(
          draft.body,
          approval,
          projectAgentMode,
          interrupted?.mode ??
            (inherit ? inheritance?.mode : draft.previousMode),
        )
      : undefined);
  const inheritanceInvalid =
    !activeFolder?.root ||
    (inherit && inheritance?.key === inheritanceKey && !inheritance.valid);
  const {
    rows,
    more,
    load,
    loading: searching,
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
          info(String(e));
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
      info("已连接 ChatGPT · " + result.model + "，使用会员额度");
      requestAnimationFrame(() => focus.current?.focus());
    } catch (e) {
      if (String(e) !== "已取消 ChatGPT 登录") failLogin(String(e));
    } finally {
      setConnecting(false);
      setCancelling(false);
    }
  }
  useEffect(() => {
    localStorage.appearance = appearance;
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const sync = () =>
      theme(appearance === "system" ? media.matches : appearance === "dark");
    sync();
    if (appearance === "system") media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, [appearance]);
  useEffect(() => {
    localStorage.replyDetails = String(replyDetails);
  }, [replyDetails]);
  useEffect(() => {
    document.documentElement.dataset.mode = dark ? "dark" : "light";
    localStorage.dark = String(dark);
    void api("appearance", { dark }).catch((e) =>
      info("窗口外观同步失败 · " + String(e)),
    );
  }, [dark]);
  useEffect(() => {
    localStorage.expandedFolders = JSON.stringify(expanded);
  }, [expanded]);
  useEffect(() => {
    if (model) localStorage.model = model;
  }, [model]);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => notice(""), 5200);
    return () => clearTimeout(t);
  }, [toast]);
  useEffect(() => {
    let ok = true;
    void api<Meta>("overview").then((m) => {
      if (!ok) return;
      metaSet(m);
      choose((v: string) =>
        m.profiles.some((p) => p.id === v) ? v : m.profiles[0]?.id || "",
      );
      if (folder && !m.folders.find((f) => f.id === folder)) group("");
    });
    if (id)
      void api<Chat[]>("chat", { id }).then((a) => {
        if (ok && a[0]) current(a[0]);
      });
    return () => {
      ok = false;
    };
  }, [tick, id]);
  const reload = useCallback(async (key: string) => {
    const seq = ++rev.current;
    const r = await api<Msg[]>("messages", { id: key });
    if (seq !== rev.current || key !== idRef.current) return;
    loadMessages((prev) =>
      prev.length > 40 && r.length
        ? [...prev.filter((m) => m.id < r[0].id), ...r]
        : r,
    );
    older((old) => r.length === 40 || old);
  }, []);
  useEffect(() => {
    let live = true;
    const archive = () =>
      import("./export").then((m) => m.originals(refresh, info));
    void archive();
    const events = [
      listen<Change>("changed", ({ payload: p }) => {
        if (!live) return;
        if (p.finished) {
          connectionEvent("connection-usage-changed");
          streams.finish(p.id, p.mid);
          if (p.mid) {
            void archive();
            void finishReview(p.mid, refresh);
          }
        }
        if (idRef.current === p.id) void reload(p.id);
        refresh();
      }),
      listen<Change & { chunk: string }>("delta", ({ payload: p }) => {
        if (live) streams.append(p.id, p.mid, p.chunk);
      }),
      listen<string>("workspace-error", ({ payload }) => {
        if (live) info(payload);
      }),
    ];
    const savedFile = () => {
      refresh();
      info("已保存到资料库 · 生成成果，可按分析文件筛选");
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
  }, [info, reload, refresh, streams]);
  function remember() {
    const k = id || "new:" + folder;
    if (
      draft.tool ||
      draft.body ||
      draft.files.length ||
      draft.images.length ||
      draft.codeAgent !== undefined ||
      draft.workflow !== null
    )
      drafts.current.set(k, { draft, model });
    else drafts.current.delete(k);
  }
  function switchTo(c: Chat | null, f = "", keep = false) {
    browser.shrink();
    if (!keep) remember();
    const k = c?.id || "";
    const version = ++visit.current;
    pendingFiles.current = 0;
    setReading(0);
    setSlashIndex(null);
    openRev.current++;
    loadingHistory.current = null;
    idRef.current = k;
    rev.current++;
    current(c);
    group(c?.folder || f);
    if (c?.folder || f)
      expandFolder((old) => [...new Set([...old, c?.folder || f])]);
    loadMessages([]);
    setFirst(1000000);
    older(false);
    go(0);
    show(null);
    const saved = drafts.current.get(k || "new:" + f);
    write(saved?.draft ?? empty());
    const connection = saved?.model || c?.profile;
    if (connection && meta.profiles.some((p) => p.id === connection))
      choose(connection);
    else if (saved?.model)
      info("草稿原来的连接已移除，请在发送前重新选择连接。");
    if (k) void reload(k);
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
      info("会话已移除");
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
  useEffect(() => {
    // Replacing the most recent 40 rows can leave the item count unchanged.
    if (page === 0 && id) align();
  }, [id, page, lastMessage?.id, lastMessage?.state, align]);
  async function previous() {
    if (!messages.length || !hasOld || loadingHistory.current !== null) return;
    const version = visit.current;
    const revision = rev.current;
    const before = messages[0].id;
    loadingHistory.current = version;
    try {
      const r = await api<Msg[]>("messages", { id, before });
      if (
        visit.current !== version ||
        idRef.current !== id ||
        rev.current !== revision
      )
        return;
      older(r.length === 40);
      if (!r.length) return;
      setFirst((i) => i - r.length);
      loadMessages((prev) => [...r, ...prev.filter((m) => m.id >= before)]);
    } finally {
      if (loadingHistory.current === version) loadingHistory.current = null;
    }
  }
  const latestDraft = useRef(draft);
  React.useLayoutEffect(() => {
    latestDraft.current = draft;
  }, [draft]);
  async function send() {
    if (
      pendingFiles.current ||
      reading ||
      sending ||
      busy ||
      savingApproval ||
      selectionPending.current.has(selectionKey)
    )
      return;
    // A -> B -> A and different unsaved chats can share the same chat ID.
    const version = visit.current;
    const stillHere = () => visit.current === version && idRef.current === id;
    const intent =
      !draft.tool || draft.tool === "search"
        ? scheduleIntent(draft.body, meta.jobs)
        : null;
    if (
      intent &&
      intent !== "new" &&
      (draft.images.length || draft.files.length)
    )
      return info("管理计划无需附件，请先移除附件。草稿已保留。");
    if (intent && intent !== "new") {
      show({ plans: intent });
      return;
    }
    if (intent === "new" && profile) {
      if (draft.images.length || draft.files.some((f) => !f.id))
        return info(
          "定时任务只支持资料库引用。请先移除截图、图片或临时附件，文档可导入资料库后重新引用。草稿已保留。",
        );
      if (
        chat &&
        chat.profile !== profile.id &&
        !(await confirm(
          "当前会话的连接与所选模型不同。将任务交给 " +
            profile.url +
            "（" +
            profile.model +
            "）执行？",
        ))
      )
        return;
      if (!stillHere()) return;
      plan({
        ...scheduleDraft(draft, profile.id, id),
        originChat: id,
        fixedModel: profile.model,
        project: activeFolder?.kind === "project" ? activeFolder.id : "",
      });
      go(jobsPage);
      return;
    }
    if (!profile) {
      show("settings");
      return;
    }
    if (
      chat &&
      chat.profile !== profile.id &&
      !(await confirm(
        "将最近的对话正文及其文字附件发送到 " +
          profile.url +
          "（" +
          profile.model +
          "）继续对话？",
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
          "模型可用参数已变化，请点击模型名重新选择或恢复默认设置。草稿已保留。",
        );
    }
    sendLock(true);
    try {
      let nextDraft: Draft = draft;
      const last = messages.at(-1);
      if (last && inherit) {
        if (!activeFolder?.root) requireCodeContext(null);
        const context = await api<CodeContext[] | null>("codeContext", {
          id,
          mid: contextId,
        });
        if (!stillHere()) return;
        const previous = requireCodeContext(context);
        nextDraft = {
          ...draft,
          tool: "code",
          codeAgent: route.agent,
          previousRequest:
            interrupted?.request.body ??
            (followup(draft.body) ? previous.body : undefined),
          previousMode: interrupted?.mode ?? previous.mode,
          paths:
            !interrupted && followup(draft.body)
              ? JSON.parse(previous.paths)
              : undefined,
        };
      }
      const ready = await prepare(
        nextDraft,
        profile,
        meta.profiles,
        activeFolder,
      );
      if (!ready) return;
      const discard = async () => {
        if (ready.review?.ticket)
          await api("discardReview", { ticket: ready.review.ticket });
      };
      if (!stillHere()) return discard();
      const sent = await api<Change>("send", {
        ...ready.payload,
        previousCodeId:
          ready.payload.agent && inherit && last?.tool === "code"
            ? last.id
            : undefined,
        reviewId: ready.review?.reviewId,
        id,
        folder,
        profile: profile.id,
        selection,
      }).catch(async (e) => {
        await discard();
        throw e;
      });
      if (ready.review?.reviewId)
        registerReview(sent.mid, ready.review, refresh);
      const draftKey = id || "new:" + folder;
      if (stillHere() || drafts.current.get(draftKey)?.draft === draft)
        drafts.current.delete(draftKey);
      setSelections((previous) => {
        if (previous[selectionKey] !== selection) return previous;
        const next = { ...previous };
        delete next[selectionKey];
        return next;
      });
      if (!stillHere()) return;
      // Only clear the submitted draft, never edits made while awaiting IPC.
      write((value) => (value === draft ? empty() : value));
      if (!id) {
        const [c] = await api<Chat[]>("chat", { id: sent.id });
        if (!stillHere()) return;
        if (!c) {
          refresh();
          return info("会话已移除");
        }
        const pending = latestDraft.current;
        switchTo(c, "", true);
        if (pending !== draft) write(pending);
      } else {
        jumpToLatest();
        await reload(id);
      }
      refresh();
    } finally {
      sendLock(false);
    }
  }
  function attach(doc: Attachment) {
    if (draft.files.length >= 4) {
      info("每轮最多引用 4 份资料");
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
        () => (current() ? latestDraft.current : undefined),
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
      if (current()) info(String(error));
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
  const shared = { meta, tick, refresh, close, info, open };
  const row = (m: Msg, i: number) => {
    const bot = !m.user;
    const projectReply = bot && m.tool === "agent";
    const previous = messages[i - 1];
    const reuseInProject =
      bot &&
      !m.tool &&
      !m.source &&
      m.workflow == null &&
      !!activeFolder?.root &&
      previous?.user === 1 &&
      (previous.pictures > 0 ||
        (m.resumeKind === "chat" &&
          m.state === "done" &&
          (m.id === lastMessage?.id ||
            projectCommandIntent(previous.body) === "execute"))) &&
      previous.id + 1 === m.id;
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
        className={projectReply ? "bot projectReply" : bot ? "bot" : "user"}
      >
        {bot && !projectReply && <img src={logo} alt="" />}
        <div className="bubble">
          {bot && (!projectReply || replyDetails) && (
            <div className="byline">
              <b>LeysenaAI</b>
              {replyDetails && (
                <>
                  <span>{m.model}</span>
                  {m.input != null && (
                    <button
                      className="meter"
                      title={
                        "输入 " + m.input + " · 输出 " + (m.output ?? "未知")
                      }
                      onClick={() => show("usage")}
                    >
                      {(m.input + (m.output || 0)).toLocaleString()} tokens
                    </button>
                  )}
                  {!projectReply && m.elapsed != null && (
                    <span>{(m.elapsed / 1000).toFixed(1)} 秒</span>
                  )}
                </>
              )}
            </div>
          )}
          {!!m.user && m.pictures > 0 && (
            <MessagePictures
              key={`${id}:${m.id}`}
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
                const [r] = await api<{ files: string }[]>("attachments", {
                  mid: m.id,
                });
                if (visit.current !== version || idRef.current !== id) return;
                if (!r) return info("原消息已移除");
                show({ pictures: [], files: JSON.parse(r.files) });
              }}
            >
              <Paperclip />
              {JSON.parse(m.filenames).filter(Boolean).join(" · ")}
            </button>
          )}
          {projectReply ? (
            <ProjectRun
              key={m.id}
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
              {m.notice}
            </small>
          )}
          {m.state !== "running" && (
            <div className="tools">
              {!!m.user && scheduleIntent(m.body, meta.jobs) === "bind" && (
                <button
                  onClick={() => show({ plans: "bind", previous: m.body })}
                >
                  绑定已有任务
                </button>
              )}
              {!!m.body && (
                <button
                  title="复制"
                  onClick={async () => {
                    await copy(m.body);
                    info("已复制");
                  }}
                >
                  <Copy />
                </button>
              )}
              {bot && m.state === "done" && (
                <>
                  <button
                    title={m.favorite ? "取消收藏" : "收藏"}
                    onClick={async () => {
                      await api("bookmark", { mid: m.source ?? m.id });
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
                      ? "查看与导出"
                      : (workflows[m.workflow] || "文档") + " · 查看成果"}
                  </button>
                  {m.id === lastMessage?.id &&
                    (m.projectMode === "inspect" ||
                      m.projectMode === "preview") &&
                    activeFolder?.root && (
                      <button
                        title="将继续修改的要求带入输入框，发送后执行"
                        disabled={busy || sending || !!reading}
                        onClick={async () => {
                          const current = latestDraft.current;
                          const version = visit.current;
                          if (
                            (current.body ||
                              current.files.length ||
                              current.images.length) &&
                            !(await confirm("用继续修改的要求替换当前草稿吗？"))
                          )
                            return;
                          if (
                            version !== visit.current ||
                            pendingFiles.current ||
                            current !== latestDraft.current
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
                        <Braces /> 继续修改
                      </button>
                    )}
                </>
              )}
              {bot &&
                (m.state !== "done" || reuseInProject) &&
                previous?.user === 1 && (
                  <button
                    disabled={busy || sending || !!reading}
                    title={
                      reuseInProject
                        ? "将原消息和附件带入项目编程，核对后再发送"
                        : "重新编辑"
                    }
                    onClick={async () => {
                      const version = visit.current;
                      const draftAtClick = latestDraft.current;
                      if (
                        (draftAtClick.body ||
                          draftAtClick.files.length ||
                          draftAtClick.images.length) &&
                        !(await confirm("要用原消息和附件替换当前草稿吗？"))
                      )
                        return;
                      const [raw] = await api<
                        { files: string; images: string }[]
                      >("attachments", { mid: previous.id });
                      if (visit.current !== version || idRef.current !== id)
                        return;
                      if (!raw) return info("原消息已移除");
                      if (
                        latestDraft.current !== draftAtClick ||
                        pendingFiles.current
                      )
                        return info("草稿已更新，已保留当前输入内容。");
                      const restored: Draft = {
                        body: previous.body,
                        workflow: previous.workflow,
                        ...(reuseInProject && {
                          tool: "code",
                          codeAgent: true,
                          workflow: null,
                        }),
                        files: JSON.parse(raw.files),
                        images: JSON.parse(raw.images),
                      };
                      write((value) =>
                        value === draftAtClick ? restored : value,
                      );
                      focus.current?.focus();
                    }}
                  >
                    {reuseInProject ? <Braces /> : <RotateCcw />}
                    {reuseInProject ? "转为项目任务" : "重新编辑"}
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
    if (action === "recall") {
      const body = previousPrompt(messages, draft, reading);
      if (!body) return;
      e.preventDefault();
      write((v) => ({ ...v, body }));
      return;
    }
    e.preventDefault();
    if (typeof action === "number") setSlashIndex(action);
    else if (action === "dismiss") {
      e.stopPropagation();
      setSlashIndex(null);
    } else if (action === "select") chooseSuggestion(highlighted);
    else if (!e.repeat) void send();
  }
  const composer = (
    <div className={id ? "composeWrap" : "composeWrap newChat"}>
      {budget && (
        <button className="danger" onClick={() => show("usage")}>
          {budget}
        </button>
      )}
      <div className="composer">
        <Slash
          items={suggestions}
          active={highlighted}
          highlight={setSlashIndex}
          choose={chooseSuggestion}
        />
        {!!activeFolder?.root &&
          draft.images.length > 0 &&
          !codeTaskSelected &&
          !draft.tool &&
          draft.workflow === null && (
            <div className="row composerScope">
              <small>普通对话 · 不读取项目文件</small>
              <button
                className="choice"
                onClick={() => selectTool("agent")}
                title="保留图片和文字，使用当前项目的代码工具"
              >
                <Braces /> 切换到项目编程
              </button>
            </div>
          )}
        {(draft.tool ||
          (codeTaskSelected &&
            (draft.body.trim() ||
              inheritanceInvalid ||
              draft.files.length > 0 ||
              draft.images.length > 0))) && (
          <div className="row composerScope">
            {taskMode === "browser" ? (
              <span
                className="choice"
                title="仅允许操作网页，每一步都需要你的批准。不能读取、修改项目文件或执行终端命令。"
              >
                {toolLabels.browser}
                {!activeFolder?.root && " · 请重新绑定项目目录"}
              </span>
            ) : (
              <button
                className="choice"
                title={
                  projectAgentMode && activeFolder?.root
                    ? displayProjectPath(activeFolder.root)
                    : undefined
                }
                onClick={() =>
                  draft.tool === "code" || codeTaskSelected
                    ? show("code")
                    : show("control")
                }
              >
                {projectAgentSelected
                  ? projectAgentMode
                    ? "项目编程"
                    : inheritanceInvalid
                      ? "重新选择项目编程"
                      : "正在核对项目…"
                  : codeTaskSelected
                    ? activeFolder?.root
                      ? "选定文件"
                      : "重新选择代码工作区"
                    : toolLabels[draft.tool || ""]}{" "}
                {projectAgentMode ? activeFolder?.name : ""}
                {draft.paths?.length ? draft.paths.length + " 个文件" : ""}
              </button>
            )}
            <button
              title={codeTaskSelected ? "切换为普通对话" : "取消工具"}
              aria-label={codeTaskSelected ? "切换为普通对话" : "取消工具"}
              onClick={() => selectTool("")}
            >
              <X />
              {codeTaskSelected && inheritanceInvalid && "普通对话"}
            </button>
            {showCodeScope && profile && activeFolder?.root && !busy && (
              <small
                className="projectAudience"
                title={
                  interrupted
                    ? "继续处理「" +
                      interrupted.request.body +
                      "」 · " +
                      profile.url
                    : profile.url
                }
                data-task-mode={taskMode}
              >
                {interrupted && "继续原任务 · "}
                {taskMode === "browser" ? (
                  <>逐步审批 · 网页快照由 {profile.name} 处理</>
                ) : (
                  <>
                    {taskMode === "inspect"
                      ? "只读 · "
                      : taskMode === "preview"
                        ? "预览 · "
                        : taskMode === "apply"
                          ? approval === "fullAccess"
                            ? "直接修改 · "
                            : "可修改 · "
                          : ""}
                    {projectAgentMode && taskMode === "apply"
                      ? "源码及命令输出"
                      : "源码"}
                    由 {profile.name} 处理
                  </>
                )}
              </small>
            )}
          </div>
        )}
        {draft.workflow !== null && (
          <div className="row selection">
            <span className="choice">
              <FilePenLine />
              {workflows[draft.workflow]}
              <button onClick={() => workflow(null)} title="取消模板">
                <X />
              </button>
            </span>
            <div className="grow" />
            <button
              onClick={() =>
                write((v) => ({
                  ...v,
                  body: examples[v.workflow ?? 0] || examples[0],
                }))
              }
            >
              填入示例
            </button>
          </div>
        )}
        {draft.files.length + draft.images.length + reading > 0 && (
          <div className="attached">
            {reading > 0 && (
              <span className="readingFiles" role="status">
                <Paperclip aria-hidden="true" />
                正在读取 {reading} 个附件…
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
                title="移除图片"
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
            draft.tool === "browser"
              ? "输入网址或描述网页操作，例如：打开 http://localhost:5173/ 检查首页…"
              : draft.workflow !== null
                ? "输入要求或添加资料…"
                : draft.tool && draft.tool !== "code"
                  ? toolLabels[draft.tool] + "…"
                  : activeFolder?.root && draft.codeAgent !== false
                    ? "想在这个项目里做什么？"
                    : "给 LeysenaAI 发消息…"
          }
          onPaste={(e) => {
            const files = Array.from(e.clipboardData.files);
            if (files.length) {
              e.preventDefault();
              void attachFiles(files);
            }
          }}
          onKeyDown={promptKeyDown}
          onBlur={() => setSlashIndex(null)}
        />
        <div className="composeTools">
          <ComposerAdd
            key={id || "new:" + folder}
            project={activeFolder?.kind === "project"}
            browserAvailable={!!activeFolder?.root}
            attach={attachFiles}
            library={() => go(libraryPage)}
            select={selectTool}
            workflow={workflow}
          />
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
                aria-label="选择连接"
                value={model}
                disabled={sending || busy}
                onChange={(e) => {
                  if (e.target.value === "manage") show("settings");
                  else if (e.target.value === "reset")
                    void resetGeneration().catch((e) => info(String(e)));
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
                  <option value="reset">恢复连接默认模型</option>
                )}
                <option value="manage">管理连接…</option>
              </select>
              <ChevronDown aria-hidden="true" />
            </label>
          ) : (
            <span className="offlineLabel">尚未连接</span>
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
                    ? "继续后续步骤"
                    : "暂停后续步骤"
                  : paused
                    ? "继续接收"
                    : "暂停接收"
              }
              onClick={() =>
                api(paused ? "resume" : "pause", { id, mid: generating?.id })
              }
            >
              {paused ? <Play /> : <Pause />}
            </button>
          )}
          <button
            id="send"
            title={
              busy ? "停止生成" : reading ? "正在读取附件…" : "发送 · Enter"
            }
            disabled={
              sending ||
              (!busy && (savingApproval || reading > 0)) ||
              pendingSelectionKeys.includes(selectionKey)
            }
            className="send"
            onClick={() =>
              busy ? api("stop", { id, mid: generating?.id }) : send()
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
            <button title="收起侧栏" onClick={toggleSidebar}>
              <PanelLeft />
            </button>
          </div>
          <button className="new" onClick={() => home()}>
            <SquarePen />
            新建对话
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
                {label}
              </button>
            ))}
          </nav>
          <div className="finder">
            <Search />
            <input
              placeholder="搜索项目、分组和会话"
              value={q}
              onChange={(e) => {
                search(e.target.value);
              }}
            />
            {q ? (
              <button title="清空搜索" onClick={() => search("")}>
                <X />
              </button>
            ) : (
              <button
                className="openCommands"
                title="搜索与命令"
                aria-label="搜索与命令"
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
                    {kind === "project" ? "项目" : "分组"}
                    <div className="grow" />
                    <button
                      title={kind === "project" ? "新建项目" : "新建分组"}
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
                          </button>
                          <button
                            title="在这里新建对话"
                            onClick={() => home(f.id)}
                          >
                            <Plus />
                          </button>
                          <button
                            title="编辑"
                            onClick={() => show({ folder: f })}
                          >
                            <MoreHorizontal />
                          </button>
                        </div>
                        {expanded.includes(f.id) && (
                          <FolderChats
                            folder={f.id}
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
              {q.trim() ? "搜索结果" : "最近会话"}
            </div>
            {!rows.length && (
              <small className="hint">
                {searching ? "加载中…" : q ? "没有匹配的会话" : "暂无会话"}
              </small>
            )}
            {rows.map((c) => (
              <div
                key={c.id}
                className={
                  "entry " + (c.id === id && page === 0 ? "active" : "")
                }
              >
                <button
                  className="grow"
                  title={c.title}
                  onClick={() => switchTo(c)}
                >
                  {c.pinned ? <Pin /> : <MessageSquare />}
                  <span>{c.title}</span>
                </button>
                <button onClick={() => show({ chat: c })} title="管理会话">
                  <MoreHorizontal />
                </button>
              </div>
            ))}
            {more && <button onClick={load}>更多会话</button>}
          </div>
          <footer>
            <button
              className="connectionsEntry"
              title="模型连接"
              onClick={() => show("settings")}
            >
              <Plug />
              模型连接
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
              title="设置"
              onClick={() => show("preferences")}
            >
              <SettingsIcon />
              设置
            </button>
          </footer>
        </aside>
      )}
      <main>
        <div className="top">
          {fold && (
            <>
              <button title="展开侧栏" onClick={toggleSidebar}>
                <PanelLeft />
              </button>
              <button onClick={() => home()} title="新建对话">
                <SquarePen />
              </button>
              <button title="搜索与命令" onClick={() => show("commands")}>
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
          <strong>{page ? nav[page][0] : chat?.title || "工作台"}</strong>
          <div className="grow" />
          {!browser.visible && (
            <button
              title={browser.hidden ? "恢复浏览器" : "打开浏览器"}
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
              title="代码工作区"
              aria-label="代码工作区"
              onClick={() => show("code")}
            >
              <Braces />
              <span>代码工作区</span>
            </button>
          )}
          {page === 0 && (
            <button
              className="chatHeaderAction"
              title="实时语音"
              aria-label="实时语音"
              onClick={() => show("voice")}
            >
              <Mic />
              <span>语音</span>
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
              <button title="设置" onClick={() => show("preferences")}>
                <SettingsIcon />
              </button>
            </>
          )}
          {page === 0 && chat && (
            <button title="会话管理" onClick={() => show({ chat })}>
              <MoreHorizontal />
            </button>
          )}
          {page === 0 && chatSummary.button}
          {page !== 0 && (
            <button onClick={() => go(0)}>
              <MessageSquare />
              返回对话
            </button>
          )}
        </div>
        {page === 0 ? (
          <>
            {!!id && (
              <div className="messages">
                <Virtuoso
                  scrollerRef={scrollerRef}
                  totalListHeightChanged={align}
                  key={id + ":" + String(messages.length > 0)}
                  data={messages}
                  firstItemIndex={first}
                  initialTopMostItemIndex={{ index: "LAST", align: "end" }}
                  computeItemKey={(_, m) => m.id}
                  itemContent={(i, m) => row(m, i - first)}
                  context={{ hasOld, previous }}
                  components={chatListComponents}
                />
                {showLatest && (
                  <button className="latest" onClick={jumpToLatest}>
                    <ChevronDown />
                    回到最新
                  </button>
                )}
              </div>
            )}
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
          <Library
            {...shared}
            attach={attach}
            show={(mid) => show({ mid })}
          />
        ) : (
          <Jobs
            {...shared}
            initial={quick}
            consumed={() => plan(null)}
            saved={() => {
              drafts.current.delete(id || "new:" + folder);
              write(empty());
              info("已创建定时任务");
            }}
          />
        )}
      </main>
      {page === 0 && chatSummary.panel}
      {browser.pane}
      {pop === "commands" ? (
        <CommandMenu
          current={page === 0 ? id : ""}
          folders={meta.folders}
          openChat={open}
          startChat={home}
          close={close}
          commands={[
            {
              label: "新建对话",
              keywords: "新建会话 new chat",
              icon: SquarePen,
              shortcut: mod + "N",
              run: () => home(),
            },
            {
              label: browser.visible
                ? "聚焦网页地址"
                : browser.hidden
                  ? "恢复浏览器"
                  : "打开浏览器",
              keywords: "浏览器 网址 网页 地址栏 browser url",
              icon: Globe,
              shortcut: mod + "L",
              run: focusBrowser,
            },
            {
              label: "新建浏览器标签页",
              keywords: "新建网页 tab browser",
              icon: Plus,
              shortcut: mod + "T",
              run: () => {
                chatSummary.dismissReview();
                browser.newTab();
              },
            },
            {
              label: "设置",
              keywords: "偏好设置 settings preferences",
              icon: SettingsIcon,
              shortcut: mod + ",",
              run: () => show("preferences"),
            },
            {
              label: fold ? "展开侧栏" : "收起侧栏",
              keywords: "侧边栏 sidebar",
              icon: PanelLeft,
              shortcut: mod + "B",
              run: toggleSidebar,
            },
            {
              label: "模型连接",
              keywords: "模型设置 models connections",
              icon: Plug,
              run: () => show("settings"),
            },
            ...nav.map(([label, icon], i) => ({
              label,
              icon,
              run: () => {
                browser.shrink();
                go(i);
              },
            })),
          ]}
        />
      ) : pop === "settings" ||
        pop === "preferences" ||
        pop === "usage" ||
        pop === "control" ? (
        <AppSettings
          key={pop}
          {...shared}
          initial={
            pop === "usage"
              ? "usage"
              : pop === "settings"
                ? "models"
                : pop === "control"
                  ? "tools"
                  : "general"
          }
          model={model}
          choose={choose}
          signIn={signIn}
          appearance={appearance}
          onAppearance={setAppearance}
          details={replyDetails}
          onDetails={setReplyDetails}
        />
      ) : pop === "voice" ? (
        <Voice profiles={meta.profiles} p={profile} close={close} />
      ) : pop === "code" ? (
        <CodePicker
          project={activeFolder}
          draft={{
            ...draft,
            codeAgent: route?.agent ?? draft.codeAgent ?? true,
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
            body={pop.previous ?? draft.body}
            mode={pop.plans}
            close={close}
            done={async (k) => {
              if (!pop.previous) {
                drafts.current.delete(id || "new:" + folder);
                write(empty());
              }
              close();
              refresh();
              if (k !== id) {
                const [next] = await api<Chat[]>("chat", { id: k });
                if (next && idRef.current === id) switchTo(next, "", true);
              }
              info("已更新计划");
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
          <Modal title="本轮附件" close={close} wide>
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
        <Modal title="使用 ChatGPT 登录" close={close}>
          {connecting ? (
            <>
              <p role="status">
                {cancelling
                  ? "正在取消登录…"
                  : "正在连接 Codex。如浏览器打开了登录页，请在页面上完成授权。"}
              </p>
              <small>
                授权后自动选择可用模型，仅使用 ChatGPT 额度。此登录与本机其他
                Codex 账号分开保存。
              </small>
              <div className="bar loginActions">
                <button
                  className="outline"
                  disabled={cancelling}
                  onClick={close}
                >
                  取消登录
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
                  重新登录
                </button>
                <button onClick={close}>返回模型中心</button>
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
