import { feedback } from "./native-feedback";
import { uiText } from "./language";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { listen } from "@tauri-apps/api/event";
import {
  ArrowLeft,
  ArrowRight,
  CircleUserRound,
  Download,
  ExternalLink,
  FolderOpen,
  Globe,
  Maximize2,
  Minimize2,
  Monitor,
  PanelRightClose,
  Plus,
  RotateCw,
  X,
} from "lucide-react";
import { api } from "./core";
import {
  addTab,
  browserBounds as bounds,
  externalTarget,
  manualTabsFull,
  maxTabs,
  updateTab,
  syncTaskTabs,
  type TaskInventory,
  type TaskTab,
  type WebPreview,
  type Request,
  type State,
  type Tab,
} from "./browser-tabs";
import { Modal, useActiveLayer } from "./dialogs";
import { browserAddress, stitchProject, webUrl } from "./web-url";
import "./browser-pane.css";

type OpenLink = (url: string) => void;
const WebLinks = createContext<OpenLink | null>(null);
export function useOpenWebLink() {
  const open = useContext(WebLinks);
  if (!open) throw Error(uiText("缺少应用内浏览器"));
  return open;
}

export function BrowserShell({
  folded,
  openLink,
  children,
}: {
  folded: boolean;
  openLink: OpenLink;
  children: ReactNode;
}) {
  // Typing in the composer shouldn't invalidate every link in the transcript.
  const handler = useRef(openLink);
  useLayoutEffect(() => {
    handler.current = openLink;
  }, [openLink]);
  const open = useCallback((url: string) => handler.current(url), []);
  return (
    <WebLinks.Provider value={open}>
      <div className={folded ? "shell fold" : "shell"}>{children}</div>
    </WebLinks.Provider>
  );
}

const empty: State = { tabs: [], active: 0 };
let serial = 0;

function useTabs() {
  const [state, set] = useState<State>(empty);
  const current = state.tabs.find((t) => t.id === state.active);
  function open(url: string, preview?: WebPreview) {
    const id = ++serial;
    set((prev) => addTab(prev, url, id, preview));
  }
  function openPopups(source: number, urls: Set<string>) {
    const requests = Array.from(urls, (url) => ({ url, id: ++serial }));
    set((prev) => {
      if (source !== prev.active) return prev;
      return requests.reduce(
        (next, item) => addTab(next, item.url, item.id),
        prev,
      );
    });
  }
  function update(id: number, patch: Partial<Tab>, expected?: Request) {
    set((prev) => updateTab(prev, id, patch, expected));
  }
  const sync = useCallback((tasks: TaskTab[], select?: string) => {
    const items = tasks.map((task) => ({ id: ++serial, task }));
    set((prev) => syncTaskTabs(prev, items, select));
  }, []);
  function remove(id: number) {
    set((prev) => {
      const index = prev.tabs.findIndex((t) => t.id === id);
      const tabs = prev.tabs.filter((t) => t.id !== id);
      return {
        tabs,
        active:
          prev.active === id
            ? ((tabs[index] ?? tabs[index - 1])?.id ?? 0)
            : prev.active,
      };
    });
  }
  return {
    current,
    tabs: state.tabs,
    limitReached: state.limitReached,
    open,
    openPopups,
    sync,
    remove,
    update,
    reset: () => set(empty),
    select: (id: number) => set((prev) => ({ tabs: prev.tabs, active: id })),
  };
}
type Tabs = ReturnType<typeof useTabs>;
type Workspace = {
  hidden: boolean;
  full: boolean;
  expand: (value: boolean) => void;
  hide: () => void;
  input: RefObject<HTMLInputElement | null>;
};

export function showWebPreview(detail: WebPreview) {
  window.dispatchEvent(new CustomEvent("show-web-preview", { detail }));
}

export function showTaskTab(mid: number, tabId: number) {
  window.dispatchEvent(
    new CustomEvent("show-task-tab", { detail: { mid, tabId } }),
  );
}

export function useBrowserPane(chat: string) {
  const main = useTabs(),
    dialog = useTabs();
  const request = main.current,
    preview = dialog.current;
  const [hidden, collapse] = useState(false);
  const [full, expand] = useState(false);
  const [focus, setFocus] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const layer = useActiveLayer();
  // Listen above the pane itself: the first native open must mount the pane.
  // Subscribe before reading inventory and reject out-of-order loads.
  const [dock, setDock] = useState<TaskInventory>({ version: -1, tabs: [] });
  const seen = useRef({ chat: "", selected: 0 });
  useEffect(() => {
    let live = true;
    const accept = (value: TaskInventory) => {
      if (live)
        setDock((prev) => (value.version > prev.version ? value : prev));
    };
    const subscription = listen<TaskInventory>("agent-browser", (e) =>
      accept(e.payload),
    );
    void subscription
      .then(() => api<TaskInventory>("agentBrowserTabs"))
      .then(accept)
      .catch(() => {});
    return () => {
      live = false;
      void subscription.then((stop) => stop()).catch(() => {});
    };
  }, []);
  useLayoutEffect(() => {
    const tasks = dock.tabs.filter((t) => t.chat === chat);
    const latest = tasks.reduce<TaskTab | undefined>(
      (a, b) => (!a || b.selected > a.selected ? b : a),
      undefined,
    );
    const changedChat = chat !== seen.current.chat;
    const activate =
      latest && (changedChat || latest.selected > seen.current.selected);
    seen.current = {
      chat,
      selected: Math.max(
        changedChat ? 0 : seen.current.selected,
        latest?.selected ?? 0,
      ),
    };
    main.sync(tasks, activate ? latest?.key : undefined);
    if (activate) {
      collapse(false);
      expand(false);
    }
  }, [chat, dock, main.sync]);
  useEffect(() => {
    const show = (event: Event) => {
      const { mid, tabId } = (event as CustomEvent).detail;
      const tab = main.tabs.find(
        (t) => t.task && t.task.mid === mid && t.task.tabId === tabId,
      );
      if (tab) {
        main.select(tab.id);
        collapse(false);
        expand(false);
      }
    };
    const preview = (event: Event) => {
      const data = (event as CustomEvent<WebPreview>).detail;
      main.open(
        `preview:${data.mid}/${data.gallery ? "index" : "page"}/${data.path}`,
        data,
      );
      collapse(false);
      expand(false);
    };
    window.addEventListener("show-task-tab", show);
    window.addEventListener("show-web-preview", preview);
    return () => {
      window.removeEventListener("show-task-tab", show);
      window.removeEventListener("show-web-preview", preview);
    };
  }, [main.tabs]);
  // A command menu can still own the active layer when focusAddress runs.
  useLayoutEffect(() => {
    if (!focus || layer !== document.body || !input.current) return;
    input.current.focus();
    input.current.select();
    setFocus(false);
  }, [focus, layer]);

  function hide() {
    collapse(true);
    expand(false);
    setFocus(false);
  }
  function close() {
    hide();
    main.reset();
  }
  const closePreview = () => dialog.reset();
  return {
    open(url: string) {
      if (layer !== document.body) {
        dialog.open(url);
        return;
      }
      collapse(false);
      main.open(url);
    },
    close,
    hide,
    visible: !!request && !hidden,
    hidden: !!request && hidden,
    restore: () => collapse(false),
    shrink: () => expand(false),
    newTab() {
      main.open("");
      collapse(false);
      setFocus(!manualTabsFull(main.tabs));
    },
    focusAddress() {
      if (
        !request ||
        request.task ||
        request.request.preview ||
        request.request.localFile
      )
        main.open("");
      collapse(false);
      setFocus(true);
    },
    pane: (
      <>
        {request && (
          <BrowserPane
            group={main}
            close={close}
            workspace={{ hidden, full, expand, hide, input }}
          />
        )}
        {preview && (
          <Modal
            title={uiText("浏览器")}
            close={closePreview}
            className="browserDialog"
          >
            <BrowserPane group={dialog} close={closePreview} />
          </Modal>
        )}
      </>
    ),
  };
}

// Serialize native operations across rapid clicks and close/reopen. Creation
// runs off the UI thread and can otherwise finish after the pane has closed.
let pending = Promise.resolve();
function queueCommand(modal: boolean, mode: string, params: object = {}) {
  const next = pending.then(() =>
    api("browserPane", { mode, modal, ...params }),
  );
  pending = next.catch(() => {});
  return next;
}

function previewName(preview: WebPreview) {
  if (preview.mid !== 0) return preview.path;
  return preview.canvas
    ? uiText("Stitch · 全景画布")
    : uiText("Stitch · 页面总览");
}

function tabLabels(tabs: Tab[]) {
  const titles = tabs.map((tab) => tab.task?.title || tab.title);
  const urls = tabs.map(({ address }) => {
    const valid = webUrl(address);
    return valid ? new URL(valid) : undefined;
  });
  return urls.map((url, index) => {
    if (tabs[index].request.localFile)
      return <span>{tabs[index].address}</span>;
    const preview = tabs[index].request.preview;
    if (preview)
      return (
        <span>
          {preview.mid === 0
            ? previewName(preview)
            : preview.gallery
              ? uiText("页面总览")
              : preview.path.split("/").pop()}
        </span>
      );
    if (!url) return uiText("新标签页");
    const title = titles[index];
    if (title && titles.indexOf(title) === titles.lastIndexOf(title))
      return <span dir="auto">{title}</span>;
    const others = urls.filter((u) => u !== url && u?.host === url.host);
    if (!others.length) return <span>{url.host}</span>;
    // Preserve room for the part that distinguishes two local previews.
    // Never copy arbitrary query values or sign-in fragments into captions.
    const detail = others.some((u) => u?.pathname === url.pathname)
      ? " · " + (index + 1)
      : url.pathname;
    return (
      <>
        <span>{url.host}</span>
        <span>{detail || "/"}</span>
      </>
    );
  });
}

function BrowserPane({
  group,
  close,
  workspace,
}: {
  group: Tabs;
  close: () => void;
  workspace?: Workspace;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const layer = useActiveLayer();
  const modal = !workspace;
  const { hidden, full, expand } = workspace ?? {};
  const { id, request, address, loading, error, task } = group.current!;
  const offline = request.preview || request.localFile;
  const desktopLayout = group.current!.desktop ?? task?.desktop;
  const [panelWidth, setPanelWidth] = useState<number>();
  const displayAddress = offline
    ? uiText("离线预览 / ") +
      (request.preview ? previewName(request.preview) : address)
    : address;
  const labels = useMemo(() => tabLabels(group.tabs), [group.tabs]);
  const command = (mode: string, params?: object) =>
    queueCommand(modal, mode, { tabId: id, agentKey: task?.key, ...params });
  const navigate = (next: Request) =>
    group.update(id, {
      request: next,
      address: next.url,
      title: undefined,
      landing: undefined,
      loading: true,
      navigationFailed: false,
      error: "",
    });
  const [draft, edit] = useState<string>();
  const typedUrl = draft === undefined ? undefined : browserAddress(draft);
  const chrome = navigator.platform.startsWith("Win") && !offline;
  const stitch =
    chrome && !modal
      ? stitchProject(draft === undefined ? address : typedUrl || "")
      : undefined;
  const [openingChrome, setOpeningChrome] = useState(false);
  const handoff = (useChrome: boolean) => {
    if (useChrome && openingChrome) return;
    if (useChrome) setOpeningChrome(true);
    const target = (useChrome && typedUrl) || externalTarget(group.current!);
    const options = useChrome ? { chrome: true } : {};
    void (
      target
        ? api("openExternalLink", { url: target, ...options })
        : command("external", { url: address, ...options })
    )
      .then(() => {
        if (useChrome) resetDraft();
      })
      .catch(fail)
      .finally(() => {
        if (useChrome) setOpeningChrome(false);
      });
  };
  const [invalid, setInvalid] = useState(false);
  const [ready, setReady] = useState(false);
  const opened = useRef(new Map<number, Request>());
  const fail = (reason: unknown) =>
    group.update(id, { error: feedback(String(reason)) }, request);
  const failNavigation = (reason: unknown) =>
    group.update(
      id,
      {
        loading: false,
        navigationFailed: true,
        error: feedback(String(reason)),
      },
      request,
    );
  const popup = useRef<((source: number, url: string) => void) | null>(null);
  useLayoutEffect(() => {
    const element = viewport.current!;
    if (hidden || !layer.contains(element) || element.closest("[inert]"))
      return;
    // The native host validates each callback. Collect one short burst before
    // switching tabs, otherwise the first request hides the others' source.
    const urls = new Set<string>();
    let timer: number | undefined;
    let deadline = 0;
    popup.current = (source, url) => {
      if (
        source !== id ||
        urls.size >= maxTabs ||
        urls.has(url) ||
        !webUrl(url)
      )
        return;
      // Native callbacks can arrive several frames apart. Wait for a quiet
      // period, but never let a stream of requests postpone the switch forever.
      const now = performance.now();
      if (!urls.size) deadline = now + 250;
      urls.add(url);
      window.clearTimeout(timer);
      timer = window.setTimeout(
        () => {
          if (!element.closest("[hidden], [inert]")) group.openPopups(id, urls);
          urls.clear();
        },
        Math.max(0, Math.min(80, deadline - now)),
      );
    };
    return () => {
      window.clearTimeout(timer);
      popup.current = null;
    };
  }, [id, request, hidden, layer]);
  useEffect(() => {
    let live = true;
    type EventData = {
      modal: boolean;
      tabId: number;
      url: string;
      loading: boolean;
    };
    const events = [
      listen<{ modal: boolean; tabId: number; title: string }>(
        "browser-title",
        ({ payload: v }) => {
          if (live && v.modal === modal)
            group.update(v.tabId, { title: v.title });
        },
      ),
      listen<EventData>("browser-navigation", ({ payload: v }) => {
        if (live && v.modal === modal)
          group.update(v.tabId, {
            address: v.url,
            ...(v.loading ? { title: undefined } : {}),
            loading: v.loading,
            navigationFailed: false,
            error: "",
          });
      }),
      listen<EventData>("browser-new-tab", ({ payload: v }) => {
        if (live && v.modal === modal) popup.current?.(v.tabId, v.url);
      }),
    ];
    void Promise.all(events)
      .then(() => live && setReady(true))
      .catch(fail);
    return () => {
      live = false;
      for (const event of events)
        void event.then((stop) => stop()).catch(() => {});
      for (const tabId of opened.current.keys())
        void queueCommand(modal, "close", { tabId }).catch(() => {});
      opened.current.clear();
    };
  }, [modal]);
  useLayoutEffect(() => {
    for (const tabId of opened.current.keys())
      if (!group.tabs.some((t) => t.id === tabId)) {
        opened.current.delete(tabId);
        void queueCommand(modal, "close", { tabId }).catch(() => {});
      }
  }, [group.tabs, modal]);
  useLayoutEffect(() => {
    resetDraft();
    viewport.current
      ?.closest("section")
      ?.querySelector('.browserTab[data-active="true"]')
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
    return () => {
      if (task || opened.current.has(id)) void command("hide").catch(() => {});
    };
  }, [id]);
  useEffect(() => {
    if (!full || !expand || layer !== document.body) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || event.defaultPrevented)
        return;
      event.preventDefault();
      event.stopPropagation();
      expand(false);
    };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [full, expand, layer]);

  useEffect(() => {
    if (!loading || request.localFile) return;
    const timer = window.setTimeout(
      () =>
        failNavigation(
          uiText("网页加载时间较长，可以刷新或用系统浏览器打开。"),
        ),
      20000,
    );
    return () => window.clearTimeout(timer);
  }, [id, request, address, loading]);

  function resetDraft() {
    edit(undefined);
    setInvalid(false);
  }

  useLayoutEffect(() => {
    if (!ready || !request.url) return;
    const element = viewport.current!;
    // Native child views sit above the DOM, even above a modal scrim.
    if (hidden || !layer.contains(element) || element.closest("[inert]")) {
      void command("hide").catch(fail);
      return;
    }
    let previous = bounds(element);
    if (!task && opened.current.get(id) !== request) {
      opened.current.set(id, request);
      resetDraft();
      if (request.localFile) {
        const reset = (error = "") => {
          opened.current.delete(id);
          group.update(
            id,
            { request: { url: "" }, address: "", loading: false, error },
            request,
          );
        };
        void command("local", { bounds: previous })
          .then((title) => {
            if (typeof title === "string")
              group.update(
                id,
                { address: title, loading: false, error: "" },
                request,
              );
            else reset();
          })
          .catch((e) => reset(feedback(String(e))));
      } else if (request.preview) {
        void command("preview", { ...request.preview, bounds: previous })
          .then(() => group.update(id, { loading: false, error: "" }, request))
          .catch(failNavigation);
      } else {
        void command("open", {
          url: request.url,
          bounds: previous,
          desktopLayout,
        }).catch(failNavigation);
      }
    } else {
      void command("bounds", { bounds: previous, desktopLayout }).catch(fail);
    }
    const resize = () => {
      const next = bounds(element);
      if (next.every((value, i) => value === previous[i])) return;
      previous = next;
      void command("bounds", { bounds: next, desktopLayout }).catch(fail);
    };
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    window.addEventListener("resize", resize);
    return () => {
      window.removeEventListener("resize", resize);
      observer.disconnect();
    };
  }, [id, request, layer, ready, hidden, desktopLayout]);

  function button(
    name: string,
    icon: ReactNode,
    action: () => void,
    disabled = false,
  ) {
    return (
      <button
        type="button"
        aria-label={name}
        title={name}
        onClick={action}
        disabled={disabled}
      >
        {icon}
      </button>
    );
  }

  return (
    <section
      className="browserPane"
      hidden={hidden}
      aria-label={uiText("应用内浏览器")}
      aria-busy={loading}
      data-full={full}
      data-tab-id={id}
      data-offline={!!offline}
      data-task-tab={task?.tabId}
      data-task-running={task?.running}
      style={
        workspace && !full && panelWidth
          ? { width: `clamp(360px, ${panelWidth}px, var(--browser-max))` }
          : undefined
      }
    >
      {workspace && !full && (
        <div
          className="browserDivider"
          role="separator"
          aria-label={uiText("调整浏览器宽度")}
          aria-orientation="vertical"
          title={uiText("拖动调整宽度，双击还原")}
          tabIndex={0}
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            event.preventDefault();
          }}
          onPointerMove={(event) => {
            if (event.currentTarget.hasPointerCapture(event.pointerId))
              setPanelWidth(Math.max(360, window.innerWidth - event.clientX));
          }}
          onDoubleClick={() => setPanelWidth(undefined)}
          onKeyDown={(event) => {
            if (event.key === "Enter") setPanelWidth(undefined);
            else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
              event.preventDefault();
              const current = event.currentTarget.parentElement!.clientWidth;
              setPanelWidth(
                Math.max(360, current + (event.key === "ArrowLeft" ? 32 : -32)),
              );
            }
          }}
        />
      )}
      <div
        className="browserTabs"
        role="group"
        aria-label={uiText("浏览器标签页")}
      >
        <div className="browserTabStrip">
          {group.tabs.map((t, i) => (
            <div
              className="browserTab"
              key={t.id}
              data-active={id === t.id}
              data-task={!!t.task}
            >
              <button
                type="button"
                aria-pressed={id === t.id}
                aria-label={
                  t.request.preview
                    ? uiText("离线预览 ") + previewName(t.request.preview)
                    : t.address || uiText("新标签页")
                }
                title={
                  t.task
                    ? (t.task.running
                        ? uiText("任务执行中")
                        : uiText("已保留的任务页")) +
                      " · " +
                      t.address
                    : t.request.preview
                      ? previewName(t.request.preview)
                      : t.address || uiText("新标签页")
                }
                onClick={() => group.select(t.id)}
              >
                {t.task && (
                  <small className="taskTabBadge" data-running={t.task.running}>
                    {uiText("任务")} {t.task.tabId}
                  </small>
                )}
                {!t.task &&
                  t.address &&
                  (t.request.preview || t.request.localFile ? (
                    <FolderOpen className="browserTabIcon" aria-hidden="true" />
                  ) : (
                    <Globe className="browserTabIcon" aria-hidden="true" />
                  ))}
                {labels[i]}
              </button>
              {button(uiText("关闭标签页"), <X />, () => {
                if (t.task) {
                  void queueCommand(false, "close", {
                    tabId: t.id,
                    agentKey: t.task.key,
                  }).catch(fail);
                  return;
                }
                if (group.tabs.length === 1) close();
                else group.remove(t.id);
              })}
            </div>
          ))}
        </div>
        {button(uiText("新建标签页"), <Plus />, () => {
          group.open("");
          if (manualTabsFull(group.tabs)) return;
          requestAnimationFrame(() =>
            viewport.current
              ?.closest("section")
              ?.querySelector("input")
              ?.focus(),
          );
        })}
      </div>
      <div className="browserToolbar">
        {button(
          uiText("后退"),
          <ArrowLeft />,
          () => void command("back").catch(fail),
          !address || !!offline,
        )}
        {button(
          uiText("前进"),
          <ArrowRight />,
          () => void command("forward").catch(fail),
          !address || !!offline,
        )}
        {button(
          uiText("刷新"),
          <RotateCw />,
          () =>
            offline || (error && !task)
              ? navigate({ url: address, preview: request.preview })
              : void command("reload").catch(fail),
          !address || !!request.localFile,
        )}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (task || offline) return;
            const url = browserAddress(draft ?? address);
            if (!url) return setInvalid(true);
            navigate({ url });
          }}
        >
          <Globe aria-hidden="true" />
          <input
            ref={workspace?.input}
            aria-label={uiText("网页地址")}
            readOnly={!!task || !!offline}
            placeholder={uiText("输入网址")}
            aria-invalid={invalid}
            data-escape-editing={draft !== undefined || invalid || undefined}
            dir="ltr"
            autoComplete="off"
            spellCheck={false}
            value={draft ?? displayAddress}
            title={
              task
                ? uiText("任务页地址 · 点击 + 新建普通标签页")
                : displayAddress
            }
            onFocus={(e) => e.target.select()}
            onChange={(e) => {
              edit(e.target.value);
              setInvalid(false);
            }}
            onBlur={(event) => {
              if (!event.relatedTarget?.closest("[data-chrome-action]"))
                resetDraft();
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape" && (draft !== undefined || invalid)) {
                e.stopPropagation();
                if (e.nativeEvent.isComposing) return;
                e.preventDefault();
                resetDraft();
              }
            }}
          />
        </form>
        {!offline && (
          <button
            type="button"
            aria-label={uiText("桌面版布局")}
            title={
              desktopLayout
                ? uiText("恢复网页原始比例")
                : uiText("按桌面宽度显示网页")
            }
            aria-pressed={!!desktopLayout}
            disabled={!address}
            onClick={() =>
              group.update(id, { desktop: !desktopLayout, error: "" }, request)
            }
          >
            <Monitor />
          </button>
        )}
        {button(
          uiText("用系统浏览器打开"),
          <ExternalLink />,
          () => handoff(false),
          invalid || !!offline || !webUrl(address),
        )}
        {chrome && (
          <button
            type="button"
            data-chrome-action
            aria-label={uiText("用已登录的 Chrome 打开")}
            title={uiText("用已登录的 Chrome 打开")}
            disabled={
              openingChrome ||
              (draft !== undefined ? !typedUrl : !webUrl(address))
            }
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => handoff(true)}
          >
            <CircleUserRound />
          </button>
        )}
        {workspace &&
          button(
            full ? uiText("还原浏览器") : uiText("放大浏览器"),
            full ? <Minimize2 /> : <Maximize2 />,
            () => workspace.expand(!full),
          )}
        {workspace &&
          button(uiText("收起浏览器"), <PanelRightClose />, workspace.hide)}
      </div>
      {stitch && (
        <button
          type="button"
          data-chrome-action
          className="browserStitch"
          title={uiText("全选导出 Stitch 项目 ") + stitch}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            window.dispatchEvent(
              new CustomEvent("request-stitch-export", { detail: stitch }),
            );
            workspace?.expand(false);
            resetDraft();
          }}
        >
          <Download /> {uiText("用 Chrome 导出全部页面")}
        </button>
      )}
      {(invalid || group.limitReached || error) && (
        <div className="browserError" role="alert">
          {invalid
            ? uiText("请输入有效的网页地址")
            : group.limitReached
              ? uiText("最多打开 {0} 个普通标签页，请先关闭一个再试。", maxTabs)
              : error}
        </div>
      )}
      <div className="browserViewport" ref={viewport}>
        {!address && (
          <div className="browserEmpty">
            <Globe aria-hidden="true" />
            <strong>{uiText("在应用内浏览网页")}</strong>
            <span>{uiText("在上方输入网址，或点击对话中的链接。")}</span>
            {!modal && (
              <button
                type="button"
                className="browserLocal"
                onClick={() =>
                  navigate({ url: "local-preview:" + id, localFile: true })
                }
              >
                <FolderOpen />
                {uiText("打开本地 HTML 或 ZIP")}
              </button>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
