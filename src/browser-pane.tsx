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
  ExternalLink,
  Globe,
  Maximize2,
  Minimize2,
  PanelRightClose,
  Plus,
  RotateCw,
  X,
} from "lucide-react";
import { api } from "./core";
import { Modal, useActiveLayer } from "./dialogs";
import { browserAddress, webUrl } from "./web-url";
import "./browser-pane.css";

type OpenLink = (url: string) => void;
const WebLinks = createContext<OpenLink | null>(null);
export function useOpenWebLink() {
  const open = useContext(WebLinks);
  if (!open) throw Error("缺少应用内浏览器");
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

type Request = { url: string };
type Tab = {
  id: number;
  request: Request;
  address: string;
  landing?: string;
  loading: boolean;
  error: string;
};
const maxTabs = 24;
type State = { tabs: Tab[]; active: number; limitReached?: boolean };
const empty: State = { tabs: [], active: 0 };
let serial = 0;

function addTab(prev: State, url: string, id: number): State {
  // Reuse the landing page for a redirect, but never jump to a page
  // that has since navigated away from the original destination.
  const existing =
    url &&
    prev.tabs.find(
      (t) =>
        t.address === url || (t.request.url === url && t.landing === t.address),
    );
  if (existing) return { tabs: prev.tabs, active: existing.id };
  const blank = url
    ? prev.tabs.find((t) => t.id === prev.active && !t.address)
    : undefined;
  if (!blank && prev.tabs.length >= maxTabs)
    return { ...prev, limitReached: true };
  const tab = {
    id: blank?.id ?? id,
    request: { url },
    address: url,
    loading: !!url,
    error: "",
  };
  return {
    tabs: blank
      ? prev.tabs.map((t) => (t === blank ? tab : t))
      : [...prev.tabs, tab],
    active: tab.id,
  };
}

function useTabs() {
  const [state, set] = useState<State>(empty);
  const current = state.tabs.find((t) => t.id === state.active);
  function open(url: string) {
    const id = ++serial;
    set((prev) => addTab(prev, url, id));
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
  function update(id: number, patch: Partial<Tab>) {
    set((prev) => ({
      ...prev,
      tabs: prev.tabs.map((t) => {
        if (t.id !== id) return t;
        const next = { ...t, ...patch };
        if (!next.loading && !next.error) next.landing ??= next.address;
        return next;
      }),
    }));
  }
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

export function useBrowserPane() {
  const main = useTabs(),
    dialog = useTabs();
  const request = main.current,
    preview = dialog.current;
  const [hidden, collapse] = useState(false);
  const [full, expand] = useState(false);
  const [focus, setFocus] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const layer = useActiveLayer();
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
      setFocus(main.tabs.length < maxTabs);
    },
    focusAddress() {
      if (!request) main.open("");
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
          <Modal title="浏览器" close={closePreview} className="browserDialog">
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

function bounds(element: HTMLElement) {
  const { x, y, width, height } = element.getBoundingClientRect();
  return [x, y, width, height, window.innerHeight].map((value) =>
    Math.max(0, Math.round(value * window.devicePixelRatio)),
  );
}

function tabLabels(tabs: Tab[]) {
  const urls = tabs.map(({ address }) => {
    const valid = webUrl(address);
    return valid ? new URL(valid) : undefined;
  });
  return urls.map((url) => {
    if (!url) return "新标签页";
    const others = urls.filter((u) => u !== url && u?.host === url.host);
    if (!others.length) return <span>{url.host}</span>;
    // Preserve room for the part that distinguishes two local previews.
    const samePath = others.filter((u) => u?.pathname === url.pathname);
    let detail = url.pathname;
    if (samePath.length) {
      const param = [...url.searchParams].find(([key, value]) =>
        samePath.some((u) => u?.searchParams.get(key) !== value),
      );
      detail = param ? " · " + (param[1] || param[0]) : url.hash || detail;
    }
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
  const { id, request, address, loading, error } = group.current!;
  const labels = useMemo(() => tabLabels(group.tabs), [group.tabs]);
  const command = (mode: string, params?: object) =>
    queueCommand(modal, mode, { tabId: id, ...params });
  const navigate = (next: Request) =>
    group.update(id, {
      request: next,
      address: next.url,
      landing: undefined,
      loading: true,
      error: "",
    });
  const [draft, edit] = useState<string>();
  const [invalid, setInvalid] = useState(false);
  const [ready, setReady] = useState(false);
  const opened = useRef(new Map<number, Request>());
  const fail = (reason: unknown) =>
    group.update(id, { loading: false, error: String(reason) });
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
      if (source !== id || urls.size >= maxTabs || urls.has(url) || !webUrl(url))
        return;
      // Native callbacks can arrive several frames apart. Wait for a quiet
      // period, but never let a stream of requests postpone the switch forever.
      const now = performance.now();
      if (!urls.size) deadline = now + 250;
      urls.add(url);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (!element.closest("[hidden], [inert]")) group.openPopups(id, urls);
        urls.clear();
      }, Math.max(0, Math.min(80, deadline - now)));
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
      listen<EventData>("browser-navigation", ({ payload: v }) => {
        if (live && v.modal === modal)
          group.update(v.tabId, {
            address: v.url,
            loading: v.loading,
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
      if (opened.current.has(id)) void command("hide").catch(() => {});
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
    if (!loading) return;
    const timer = window.setTimeout(
      () => fail("网页加载时间较长，可以刷新或用系统浏览器打开。"),
      20000,
    );
    return () => window.clearTimeout(timer);
  }, [id, address, loading]);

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
    if (opened.current.get(id) !== request) {
      opened.current.set(id, request);
      resetDraft();
      void command("open", { url: request.url, bounds: previous }).catch(fail);
    } else {
      void command("bounds", { bounds: previous }).catch(fail);
    }
    const resize = () => {
      const next = bounds(element);
      if (next.every((value, i) => value === previous[i])) return;
      previous = next;
      void command("bounds", { bounds: next }).catch(fail);
    };
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    window.addEventListener("resize", resize);
    return () => {
      window.removeEventListener("resize", resize);
      observer.disconnect();
    };
  }, [id, request, layer, ready, hidden]);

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
      aria-label="应用内浏览器"
      aria-busy={loading}
      data-full={full}
      data-tab-id={id}
    >
      <div className="browserTabs" role="group" aria-label="浏览器标签页">
        <div className="browserTabStrip">
          {group.tabs.map((t, i) => (
            <div className="browserTab" key={t.id} data-active={id === t.id}>
              <button
                type="button"
                aria-pressed={id === t.id}
                aria-label={t.address || "新标签页"}
                title={t.address || "新标签页"}
                onClick={() => group.select(t.id)}
              >
                {labels[i]}
              </button>
              {button("关闭标签页", <X />, () =>
                group.tabs.length === 1 ? close() : group.remove(t.id),
              )}
            </div>
          ))}
        </div>
        {button("新建标签页", <Plus />, () => {
          group.open("");
          if (group.tabs.length >= maxTabs) return;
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
          "后退",
          <ArrowLeft />,
          () => void command("back").catch(fail),
          !address,
        )}
        {button(
          "前进",
          <ArrowRight />,
          () => void command("forward").catch(fail),
          !address,
        )}
        {button(
          "刷新",
          <RotateCw />,
          () =>
            error
              ? navigate({ url: address })
              : void command("reload").catch(fail),
          !address,
        )}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const url = browserAddress(draft ?? address);
            if (!url) return setInvalid(true);
            navigate({ url });
          }}
        >
          <Globe aria-hidden="true" />
          <input
            ref={workspace?.input}
            aria-label="网页地址"
            placeholder="输入网址"
            aria-invalid={invalid}
            data-escape-editing={draft !== undefined || invalid || undefined}
            dir="ltr"
            autoComplete="off"
            spellCheck={false}
            value={draft ?? address}
            title={address}
            onFocus={(e) => e.target.select()}
            onChange={(e) => {
              edit(e.target.value);
              setInvalid(false);
            }}
            onBlur={resetDraft}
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
        {button(
          "用系统浏览器打开",
          <ExternalLink />,
          () => {
            void command("external", { url: address }).catch(fail);
          },
          invalid || !webUrl(address),
        )}
        {workspace &&
          button(
            full ? "还原浏览器" : "放大浏览器",
            full ? <Minimize2 /> : <Maximize2 />,
            () => workspace.expand(!full),
          )}
        {workspace && button("收起浏览器", <PanelRightClose />, workspace.hide)}
        {button("关闭浏览器", <X />, close)}
      </div>
      {(invalid || group.limitReached || error) && (
        <div className="browserError" role="alert">
          {invalid
            ? "请输入有效的网页地址"
            : group.limitReached
              ? `最多打开 ${maxTabs} 个标签页，请先关闭一个再试。`
              : error}
        </div>
      )}
      <div className="browserViewport" ref={viewport}>
        {!address && (
          <div className="browserEmpty">
            <Globe aria-hidden="true" />
            <strong>在应用内浏览网页</strong>
            <span>在上方输入网址，或点击对话中的链接。</span>
          </div>
        )}
      </div>
    </section>
  );
}
