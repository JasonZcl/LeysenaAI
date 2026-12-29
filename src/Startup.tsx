import { tr, uiText } from "./language";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { AppWindow, TriangleAlert } from "lucide-react";
import { api } from "./core";
import { Modal } from "./dialogs";
import {
  isDarkAppearance,
  readAppearance,
  savePreference,
} from "./preferences";
import "./startup.css";

type Status =
  "checking" | "ready" | "locked" | "error" | "unavailable" | "recovery";

export function StartupGate({
  children,
  onReady,
}: {
  children: ReactNode;
  onReady?: () => void;
}) {
  const [status, setStatus] = useState<Status>("checking");
  const [closing, setClosing] = useState(false);
  const [closeError, setCloseError] = useState(false);
  const [confirmReturn, setConfirmReturn] = useState(false);
  const [returning, setReturning] = useState(false);
  const [returnError, setReturnError] = useState(false);
  const sequence = useRef(0);
  const announced = useRef(false);
  const read = useCallback(async () => {
    const request = ++sequence.current;
    setStatus("checking");
    try {
      const result = await api<{
        ready: boolean;
        failed?: boolean;
        canReturn?: boolean;
      }>("startupStatus");
      if (request === sequence.current)
        setStatus(
          result.ready
            ? "ready"
            : result.failed
              ? result.canReturn
                ? "recovery"
                : "unavailable"
              : "locked",
        );
    } catch {
      if (request === sequence.current) setStatus("error");
    }
  }, []);

  useEffect(() => {
    void read();
    return () => {
      sequence.current++;
    };
  }, [read]);
  useEffect(() => {
    if (status === "ready" && !announced.current) {
      announced.current = true;
      onReady?.();
    }
  }, [status, onReady]);
  useLayoutEffect(() => {
    if (status === "ready") return;
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const sync = () => {
      const appearance = readAppearance();
      const dark = isDarkAppearance(appearance, media.matches);
      document.documentElement.dataset.mode = dark ? "dark" : "light";
      savePreference("appearance", appearance);
      savePreference("dark", String(dark));
      void api("appearance", { dark }).catch(() => {});
    };
    sync();
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, [status === "ready"]);

  async function close() {
    if (closing) return;
    setClosing(true);
    setCloseError(false);
    try {
      await api("closeStartup");
    } catch {
      setCloseError(true);
      setClosing(false);
    }
  }

  async function returnToOriginal() {
    if (returning || closing) return;
    if (!confirmReturn) return setConfirmReturn(true);
    setReturning(true);
    try {
      await api("returnToOriginal", { confirmed: true });
    } catch {
      setReturnError(true);
      setConfirmReturn(false);
      setReturning(false);
    }
  }

  if (status === "ready") return children;
  const locked = status === "locked";
  const recovery = status === "recovery";
  return (
    <>
      <div className="startupScreen">
        <img src="/logo.png" alt="" />
        <strong>LeysenaAI</strong>
        {status === "checking" && (
          <p role="status">{uiText("正在打开工作区…")}</p>
        )}
      </div>
      {status !== "checking" && (
        <Modal
          title={locked ? uiText("工作区正在使用") : uiText("暂时无法启动")}
          close={() => void close()}
          className="startupDialog"
          role="alertdialog"
          descriptionId="startup-description"
        >
          <div className="startupNotice">
            <span className="startupNoticeIcon" aria-hidden="true">
              {locked ? <AppWindow /> : <TriangleAlert />}
            </span>
            <div id="startup-description">
              <p>
                {recovery
                  ? tr(
                      "无法打开所选工作区副本。你可以关闭窗口，或返回原工作区。所有副本都会保留。",
                      "The selected workspace copy could not be opened. Close this window or return to the original workspace. All copies will be kept.",
                    )
                  : status === "unavailable"
                    ? tr(
                        "无法打开本机工作区。请关闭应用，检查磁盘空间、文件访问权限和工作区文件是否完整。请保留现有文件。",
                        "The workspace could not be opened. Close the app and check disk space, file permissions and missing workspace files. Keep the existing files.",
                      )
                    : locked
                      ? uiText(
                          "LeysenaAI 已在另一个窗口中打开。请切回已启动的窗口继续使用。",
                        )
                      : uiText(
                          "暂时无法连接本机服务。请重试；如果仍无法打开，请关闭此窗口后重新启动。",
                        )}
              </p>
              {locked && (
                <small>{uiText("关闭此窗口不会影响正在使用的工作区。")}</small>
              )}
              {recovery && confirmReturn && (
                <small role="alert">
                  {tr(
                    "重启后，原工作区的账号和定时任务将恢复生效，可能产生费用。",
                    "After restart, accounts and scheduled tasks in the original workspace will be active again. Charges may apply.",
                  )}
                </small>
              )}
            </div>
          </div>
          {closeError && (
            <p className="startupError" role="alert">
              {uiText("未能关闭窗口，请使用右上角的窗口关闭按钮。")}
            </p>
          )}
          <div className="startupActions">
            {recovery && !returnError && (
              <button
                type="button"
                className="outline"
                onClick={() => void returnToOriginal()}
                disabled={returning || closing}
              >
                {returning
                  ? tr("正在重启…", "Restarting…")
                  : confirmReturn
                    ? tr("确认切换并重启", "Confirm and restart")
                    : tr("返回原工作区", "Return to original")}
              </button>
            )}
            {returnError && (
              <p className="startupError" role="alert">
                {tr(
                  "无法切换，请关闭应用并检查原工作区文件。",
                  "Unable to switch. Close the app and check the original workspace files.",
                )}
              </p>
            )}
            {status === "error" && (
              <button
                type="button"
                className="outline"
                onClick={() => void read()}
              >
                {uiText("重试")}
              </button>
            )}
            <button
              type="button"
              className="primary"
              data-dialog-autofocus
              disabled={closing}
              onClick={() => void close()}
            >
              {closing ? uiText("正在关闭…") : uiText("关闭此窗口")}
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
