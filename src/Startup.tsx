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
import "./startup.css";

type Status = "checking" | "ready" | "locked" | "error";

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
  const sequence = useRef(0);
  const announced = useRef(false);
  const read = useCallback(async () => {
    const request = ++sequence.current;
    setStatus("checking");
    try {
      const result = await api<{ ready: boolean }>("startupStatus");
      if (request === sequence.current)
        setStatus(result.ready ? "ready" : "locked");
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
      const appearance = ["system", "light", "dark"].includes(
        localStorage.appearance,
      )
        ? localStorage.appearance
        : localStorage.getItem("dark") == null
          ? "system"
          : localStorage.dark === "true"
            ? "dark"
            : "light";
      const dark =
        appearance === "system" ? media.matches : appearance === "dark";
      document.documentElement.dataset.mode = dark ? "dark" : "light";
      localStorage.appearance = appearance;
      localStorage.dark = String(dark);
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

  if (status === "ready") return children;
  const locked = status === "locked";
  return (
    <>
      <div className="startupScreen">
        <img src="/logo.png" alt="" />
        <strong>LeysenaAI</strong>
        {status === "checking" && <p role="status">正在打开工作区…</p>}
      </div>
      {status !== "checking" && (
        <Modal
          title={locked ? "工作区正在使用" : "暂时无法启动"}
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
                {locked
                  ? "LeysenaAI 已在另一个窗口中打开。请切回已启动的窗口继续使用。"
                  : "暂时无法连接本机服务。请重试；如果仍无法打开，请关闭此窗口后重新启动。"}
              </p>
              {locked && <small>关闭此窗口不会影响正在使用的工作区。</small>}
            </div>
          </div>
          {closeError && (
            <p className="startupError" role="alert">
              未能关闭窗口，请使用右上角的窗口关闭按钮。
            </p>
          )}
          <div className="startupActions">
            {!locked && (
              <button
                type="button"
                className="outline"
                onClick={() => void read()}
              >
                重试
              </button>
            )}
            <button
              type="button"
              className="primary"
              data-dialog-autofocus
              disabled={closing}
              onClick={() => void close()}
            >
              {closing ? "正在关闭…" : "关闭此窗口"}
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
