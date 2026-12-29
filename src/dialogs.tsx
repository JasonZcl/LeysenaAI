import { uiText } from "./language";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { CircleHelp, TriangleAlert, X } from "lucide-react";
import { workspaceShortcut } from "./workspace-shortcuts";
import "./dialogs.css";

type Layer = {
  element: HTMLElement;
  scrim: HTMLElement;
  restore: HTMLElement | null;
};
const layers: Layer[] = [];
const layerListeners = new Set<() => void>();
const currentFeedbackTarget = () => layers.at(-1)?.element ?? document.body;
export function useActiveLayer() {
  return useSyncExternalStore(subscribeLayers, currentFeedbackTarget);
}
function subscribeLayers(listener: () => void) {
  layerListeners.add(listener);
  return () => {
    layerListeners.delete(listener);
  };
}
const hidden = new Map<HTMLElement, { inert: boolean; aria: string | null }>();
const controls =
  'button:not(:disabled), a[href], input:not(:disabled):not([type="hidden"]), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';
const visible = (element: HTMLElement) =>
  element.getClientRects().length > 0 &&
  !element.closest('[hidden], [inert], [aria-hidden="true"]');
function focusLayer(layer: Layer) {
  const preferred = layer.element.querySelector<HTMLElement>(
    "[data-dialog-autofocus], input:not([type=hidden]):not(:disabled), textarea:not(:disabled), select:not(:disabled)",
  );
  const first = [...layer.element.querySelectorAll<HTMLElement>(controls)].find(
    visible,
  );
  (preferred && visible(preferred) ? preferred : first || layer.element).focus({
    preventScroll: true,
  });
}
function syncLayers() {
  const top = layers.at(-1);
  for (const [element, original] of hidden) {
    element.inert = original.inert;
    if (original.aria == null) element.removeAttribute("aria-hidden");
    else element.setAttribute("aria-hidden", original.aria);
  }
  hidden.clear();
  if (!top) {
    layerListeners.forEach((listener) => listener());
    return;
  }
  for (const child of document.body.children) {
    if (!(child instanceof HTMLElement) || child === top.scrim) continue;
    hidden.set(child, {
      inert: child.inert,
      aria: child.getAttribute("aria-hidden"),
    });
    child.inert = true;
    child.setAttribute("aria-hidden", "true");
  }
  layers.forEach((layer, index) => {
    layer.scrim.style.zIndex = String(100 + index * 2);
    layer.element.setAttribute("aria-modal", String(layer === top));
  });
  layerListeners.forEach((listener) => listener());
}

/** Keep feedback in the active accessible layer without taking focus. */
export function FeedbackToast({
  message,
  onDismiss,
}: {
  message: string;
  onDismiss: () => void;
}) {
  const target = useActiveLayer();
  return message
    ? createPortal(
        <div
          className="toast appFeedbackToast"
          role="status"
          aria-live="polite"
          aria-atomic="true"
          onClick={(event) => {
            if (event.target === event.currentTarget) onDismiss();
          }}
        >
          <span>{message}</span>
          <button
            type="button"
            aria-label={uiText("关闭提示")}
            title={uiText("关闭提示")}
            onClick={onDismiss}
          >
            <X aria-hidden="true" />
          </button>
        </div>,
        target,
      )
    : null;
}

export function Modal({
  title,
  close,
  children,
  wide = false,
  className = "",
  role = "dialog",
  descriptionId,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
  wide?: boolean;
  className?: string;
  role?: "dialog" | "alertdialog";
  descriptionId?: string;
}) {
  const dialog = useRef<HTMLElement>(null);
  const scrim = useRef<HTMLDivElement>(null);
  const onClose = useRef(close);
  onClose.current = close;
  useLayoutEffect(() => {
    const layer: Layer = {
      element: dialog.current!,
      scrim: scrim.current!,
      restore:
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null,
    };
    layers.push(layer);
    focusLayer(layer);
    syncLayers();
    const keydown = (event: KeyboardEvent) => {
      if (layers.at(-1) !== layer || event.isComposing || event.keyCode === 229)
        return;
      if (event.key === "Escape") {
        // An editor with an uncommitted draft handles Escape first.
        if (
          event.target instanceof Element &&
          event.target.matches("[data-escape-editing]")
        )
          return;
        event.preventDefault();
        event.stopImmediatePropagation();
        onClose.current();
      } else if (event.key === "Tab") {
        const items = [
          ...layer.element.querySelectorAll<HTMLElement>(controls),
        ].filter(visible);
        const first = items[0],
          last = items.at(-1);
        if (
          !first ||
          (event.shiftKey &&
            (document.activeElement === first ||
              !layer.element.contains(document.activeElement))) ||
          (!event.shiftKey &&
            (document.activeElement === last ||
              !layer.element.contains(document.activeElement)))
        ) {
          event.preventDefault();
          (event.shiftKey ? last : first)?.focus();
        }
      } else if (workspaceShortcut(event)) {
        // Global chat shortcuts must not move the underlying workspace during a decision.
        event.preventDefault();
        event.stopPropagation();
      }
    };
    const focusin = (event: FocusEvent) => {
      if (
        layers.at(-1) === layer &&
        !layer.element.contains(event.target as Node)
      )
        focusLayer(layer);
    };
    document.addEventListener("keydown", keydown, true);
    document.addEventListener("focusin", focusin);
    return () => {
      document.removeEventListener("keydown", keydown, true);
      document.removeEventListener("focusin", focusin);
      const wasTop = layers.at(-1) === layer;
      const index = layers.indexOf(layer);
      if (index >= 0) layers.splice(index, 1);
      syncLayers();
      if (wasTop) {
        if (
          layer.restore?.isConnected &&
          visible(layer.restore) &&
          !layer.restore.matches(":disabled")
        )
          layer.restore.focus({ preventScroll: true });
        else if (layers.length) focusLayer(layers.at(-1)!);
      }
    };
  }, []);
  return createPortal(
    <div
      ref={scrim}
      className="scrim appScrim"
      onMouseDown={(event) => {
        if (
          event.target === event.currentTarget &&
          layers.at(-1)?.element === dialog.current
        )
          close();
      }}
    >
      <section
        ref={dialog}
        role={role}
        aria-label={title}
        aria-modal="true"
        aria-describedby={descriptionId}
        tabIndex={-1}
        className={`dialog ${wide ? "wide" : ""} ${className}`.trim()}
      >
        <header>
          <h2>{title}</h2>
          <button
            type="button"
            onClick={close}
            title={uiText("关闭")}
            aria-label={uiText("关闭")}
          >
            <X />
          </button>
        </header>
        {children}
      </section>
    </div>,
    document.body,
  );
}

export type ConfirmOptions = {
  title?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: "default" | "danger";
};
type Confirmation = {
  id: number;
  message: string;
  options: ConfirmOptions;
  field?: { label: string; value: string; limit: number };
  resolve: (value: boolean, text?: string) => void;
};
let nextId = 0;
let queue: Confirmation[] = [];
let hosts = 0;
const listeners = new Set<() => void>();
function notify() {
  listeners.forEach((listener) => listener());
}
export function confirm(
  message: string,
  options: ConfirmOptions = {},
): Promise<boolean> {
  return new Promise((resolve) => {
    queue = [...queue, { id: ++nextId, message, options, resolve }];
    notify();
  });
}
export function confirmText(
  message: string,
  field: NonNullable<Confirmation["field"]>,
  options: ConfirmOptions = {},
): Promise<string | undefined> {
  return new Promise((resolve) => {
    const accept = (ok: boolean, text?: string) =>
      resolve(ok ? text : undefined);
    queue = [
      ...queue,
      { id: ++nextId, message, options, field, resolve: accept },
    ];
    notify();
  });
}
function settle(id: number, accepted: boolean, text?: string) {
  if (queue[0]?.id !== id) return;
  const current = queue[0];
  queue = queue.slice(1);
  notify();
  current.resolve(accepted, text);
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
const currentConfirmation = () => queue[0];

function ConfirmationDialog({ item }: { item: Confirmation }) {
  const descriptionId = useId();
  const [value, setValue] = useState(item.field?.value || "");
  const count = Array.from(value.trim()).length;
  const invalid = !!item.field && (!count || count > item.field.limit);
  const danger = item.options.tone === "danger";
  const Icon = danger ? TriangleAlert : CircleHelp;
  return (
    <Modal
      title={item.options.title || uiText("请确认")}
      close={() => settle(item.id, false)}
      role="alertdialog"
      className={`appConfirm${danger ? " appConfirmDanger" : ""}`}
      descriptionId={descriptionId}
    >
      <div className="appConfirmContent">
        <div className="appConfirmIcon" aria-hidden="true">
          <Icon />
        </div>
        <div id={descriptionId} className="appConfirmMessage">
          {item.message}
        </div>
      </div>
      {item.field && (
        <label className="appConfirmText">
          <span>
            {item.field.label}
            <small aria-live="polite">
              {count} / {item.field.limit} {uiText("字")}
            </small>
          </span>
          <textarea
            data-dialog-autofocus
            rows={4}
            value={value}
            aria-invalid={invalid}
            onChange={(e) => setValue(e.target.value)}
          />
          {invalid && (
            <small>
              {uiText("请输入 1 至")} {item.field.limit}{" "}
              {uiText("个字，原问题会保留。")}
            </small>
          )}
        </label>
      )}
      <footer className="appConfirmActions">
        <button
          type="button"
          className="outline"
          data-dialog-autofocus={item.field ? undefined : true}
          data-confirm-action="cancel"
          onClick={() => settle(item.id, false)}
        >
          {item.options.cancelLabel || uiText("取消")}
        </button>
        <button
          type="button"
          className={danger ? "appConfirmDestructive" : "primary"}
          data-confirm-action="accept"
          disabled={invalid}
          onClick={() => settle(item.id, true, value.trim())}
        >
          {item.options.confirmLabel || uiText("确认继续")}
        </button>
      </footer>
    </Modal>
  );
}
export function ConfirmationHost() {
  const item = useSyncExternalStore(subscribe, currentConfirmation);
  useEffect(() => {
    hosts++;
    return () => {
      hosts--;
      // React's development effect replay must not cancel an active request.
      queueMicrotask(() => {
        if (hosts) return;
        const pending = queue;
        queue = [];
        notify();
        pending.forEach((item) => item.resolve(false));
      });
    };
  }, []);
  return item ? <ConfirmationDialog key={item.id} item={item} /> : null;
}
