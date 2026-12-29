import { feedback } from "./native-feedback";
import { uiText } from "./language";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { Check, ShieldCheck, ShieldAlert, ShieldQuestion } from "lucide-react";
import { api } from "./core";
import { confirm } from "./dialogs";
import {
  approvalChoices,
  approvalMode,
  fullAccessWarning,
  type ApprovalMode,
} from "./approval";
import { useComposerPopover } from "./use-composer-popover";
import "./approval-menu.css";

export function authorizeFullAccess() {
  return confirm(fullAccessWarning(), {
    title: uiText("启用完全访问权限？"),
    confirmLabel: uiText("启用完全访问"),
    tone: "danger",
  });
}

type Props = {
  mode?: ApprovalMode;
  onSettings: () => void;
  onError: (message: string) => void;
  onSaving: (pending: boolean) => void;
  saving: boolean;
  running: boolean;
};

export function useApprovalMode(onError: Props["onError"]) {
  const [mode, setMode] = useState<ApprovalMode>();
  useEffect(() => {
    let active = true;
    const change = (event: Event) => {
      active = false;
      setMode(approvalMode((event as CustomEvent).detail));
    };
    window.addEventListener("approval-changed", change);
    void api<unknown>("pref", { id: "approval" })
      .then((value) => {
        if (active) setMode(approvalMode(value));
      })
      .catch((error) => {
        if (active)
          onError(uiText("无法读取操作权限，") + feedback(String(error)));
      });
    return () => {
      active = false;
      window.removeEventListener("approval-changed", change);
    };
  }, [onError]);
  return mode;
}

export function ApprovalMenu({
  mode,
  onSettings,
  onError,
  onSaving,
  saving,
  running,
}: Props) {
  const { open, setOpen, trigger, panel, position, close } = useComposerPopover(
    326,
    "left",
  );
  const menuId = useId();
  const pending = useRef(false);

  useEffect(() => {
    if (!open) return;
    const current =
      panel.current?.querySelector<HTMLButtonElement>(
        '[aria-checked="true"]',
      ) ?? panel.current?.querySelector<HTMLButtonElement>("[data-mode]");
    current?.focus({ preventScroll: true });
  }, [open, panel]);

  async function choose(next: ApprovalMode) {
    if (pending.current || saving) return;
    close(true);
    if (next === mode) return;
    pending.current = true;
    try {
      if (next === "fullAccess" && !(await authorizeFullAccess())) return;
      onSaving(true);
      await api("savePref", { id: "approval", value: next });
    } catch (error) {
      onError(uiText("权限未更改，") + feedback(String(error)));
    } finally {
      pending.current = false;
      onSaving(false);
    }
  }

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    const items = [
      ...event.currentTarget.querySelectorAll<HTMLButtonElement>("[data-mode]"),
    ];
    const i = items.indexOf(document.activeElement as HTMLButtonElement);
    const moves: Record<string, number> = {
      ArrowDown: (i + 1) % items.length,
      ArrowUp: (i + items.length - 1) % items.length,
      Home: 0,
      End: items.length - 1,
    };
    if (Object.hasOwn(moves, event.key)) {
      event.preventDefault();
      items[moves[event.key]].focus();
    }
  }

  const current = approvalChoices.find((item) => item.id === mode);
  const label =
    mode === "fullAccess"
      ? uiText("完全访问")
      : mode === "full"
        ? uiText("自动修改")
        : current?.label || uiText("操作权限");
  const Icon =
    mode === "fullAccess"
      ? ShieldAlert
      : mode === "ask"
        ? ShieldQuestion
        : ShieldCheck;
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="approvalTrigger"
        data-mode={mode}
        title={
          current?.hint ||
          (mode === "full"
            ? uiText("旧版自动修改，终端命令仍需批准")
            : uiText("操作权限"))
        }
        aria-label={uiText("操作权限")}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-busy={saving}
        disabled={saving}
        onClick={() => setOpen(!open)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            setOpen(true);
          }
        }}
      >
        <Icon aria-hidden="true" />
        <span>{label}</span>
      </button>
      {open &&
        createPortal(
          <div className="approvalPopover" ref={panel} style={position}>
            <header>
              <span>{uiText("如何批准操作？")}</span>
              <button
                type="button"
                onClick={() => {
                  close(true);
                  onSettings();
                }}
              >
                {uiText("权限设置")}
              </button>
            </header>
            <div
              id={menuId}
              role="menu"
              aria-label={uiText("操作权限")}
              onKeyDown={navigate}
            >
              {approvalChoices.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="menuitemradio"
                  data-mode={item.id}
                  aria-checked={mode === item.id}
                  onClick={() => void choose(item.id)}
                >
                  <span>
                    <strong>{item.label}</strong>
                    <small>{item.hint}</small>
                  </span>
                  {mode === item.id && <Check aria-hidden="true" />}
                </button>
              ))}
            </div>
            {mode === "full" && (
              <p>{uiText("当前沿用旧版自动修改，运行命令仍需批准。")}</p>
            )}
            {running && (
              <p>{uiText("放宽权限从下一轮生效，收紧权限对后续步骤生效。")}</p>
            )}
          </div>,
          document.body,
        )}
    </>
  );
}
