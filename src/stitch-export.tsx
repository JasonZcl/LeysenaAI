import { useEffect, useRef, useState } from "react";
import {
  Download,
  FolderCog,
  FolderOpen,
  PanelsTopLeft,
  RefreshCw,
  LayoutTemplate,
  X,
} from "lucide-react";
import { api } from "./core";
import { showWebPreview } from "./browser-pane";
import { stitchProject } from "./web-url";

export type StitchRequest = { projectId: string } & (
  | { useChrome: true; stitchKey?: never }
  | { stitchKey: string; useChrome?: never }
);
const windows = navigator.platform.startsWith("Win");
const tip = "使用已登录的 Chrome 全选导出。无需密钥，文件只保存在本机。";

function ChromeDirectory({ disabled }: { disabled: boolean }) {
  const [path, setPath] = useState("");
  const [issue, setIssue] = useState("");
  const [choosing, setChoosing] = useState(false);
  useEffect(() => {
    let alive = true;
    const read = () =>
      void api<string>("chromeDownloadDirectory")
        .then((value) => {
          if (alive) {
            setPath(value);
            setIssue("");
          }
        })
        .catch((reason) => {
          if (alive) setIssue(String(reason));
        });
    read();
    window.addEventListener("chrome-folder-changed", read);
    return () => {
      alive = false;
      window.removeEventListener("chrome-folder-changed", read);
    };
  }, []);
  async function choose() {
    setChoosing(true);
    try {
      const folder = await api<string>("chromeDownloadDirectory", {
        choose: true,
      });
      setPath(folder);
      setIssue("");
      window.dispatchEvent(new Event("chrome-folder-changed"));
    } catch (reason) {
      setIssue(String(reason));
    } finally {
      setChoosing(false);
    }
  }
  return (
    <>
      <button
        type="button"
        aria-label="Chrome 下载目录"
        disabled={disabled || choosing}
        title={
          (path || "选择 Chrome 实际使用的下载目录") +
          "\n只在 LeysenaAI 中记录位置，不会更改 Chrome。"
        }
        onClick={() => void choose()}
      >
        <FolderCog />
        下载目录
      </button>
      {issue && <small role="alert">{issue}</small>}
    </>
  );
}

// Keep credentials out of chat drafts, application preferences and history.
export function StitchExport({
  projectId,
  chromeOnly,
  pending,
  submit,
}: {
  projectId: string;
  chromeOnly?: boolean;
  pending: boolean;
  submit: (request: StitchRequest) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  if (!open)
    return (
      <>
        {windows && (
          <button
            type="button"
            title={tip}
            disabled={pending}
            onClick={() => void submit({ projectId, useChrome: true })}
          >
            <Download /> 用 Chrome 导出全部页面
          </button>
        )}
        {windows && <ChromeDirectory disabled={pending} />}
        {!chromeOnly && (
          <button
            type="button"
            disabled={pending}
            onClick={() => setOpen(true)}
          >
            {windows ? "使用 Stitch API Key" : "从 Stitch 直接导出"}
          </button>
        )}
      </>
    );
  return (
    <section className="stitchExport">
      <strong>
        只读导出 Stitch 项目 <bdi>{projectId}</bdi>
      </strong>
      <small>
        使用 Stitch 设置中的 API Key 获取本项目页面。密钥仅随本次请求发送给
        Google，不保存到应用，也不传给模型。
      </small>
      <input
        type="password"
        ref={input}
        autoComplete="off"
        spellCheck={false}
        aria-label="Stitch API Key"
        placeholder="Stitch API Key"
        disabled={pending}
        maxLength={512}
      />
      <div>
        <button type="button" disabled={pending} onClick={() => setOpen(false)}>
          取消
        </button>
        <button
          className="primary"
          type="button"
          disabled={pending}
          onClick={async () => {
            const field = input.current;
            if (!field) return;
            const key = field.value.trim();
            if (!key) {
              field.focus();
              return;
            }
            field.value = "";
            await submit({ projectId, stitchKey: key });
            setOpen(false);
          }}
        >
          <Download /> {pending ? "正在导出…" : "读取并导出"}
        </button>
      </div>
    </section>
  );
}

type Edition = { design: boolean; mapped: boolean; links?: number | null };
type Receipt = {
  edition?: Edition;
  receipt: string;
  folder: string;
  offline: boolean;
  pageCount: number;
  loaded: number;
  ok: boolean;
};
type Job = { id: string; status: string };

export function ChromeExport({ body }: { body: string }) {
  const suggested = windows ? stitchProject(body) : undefined;
  const [requested, setRequested] = useState<string>();
  const project = requested || suggested;
  const [running, setRunning] = useState<string>();
  const [applying, setApplying] = useState(false);
  const [job, setJob] = useState<Job>();
  const [result, setResult] = useState<Receipt & { projectId: string }>();
  const [error, setError] = useState("");
  const [dismissed, dismiss] = useState(false);
  const lock = useRef(false);
  useEffect(() => {
    setRequested(undefined);
  }, [suggested]);
  useEffect(() => {
    if (!windows) return;
    const fromBrowser = (event: Event) => {
      const id = (event as CustomEvent).detail;
      if (typeof id !== "string" || !/^\d{1,32}$/.test(id) || lock.current)
        return;
      setRequested(id);
      dismiss(false);
      void start(id);
    };
    window.addEventListener("request-stitch-export", fromBrowser);
    return () =>
      window.removeEventListener("request-stitch-export", fromBrowser);
  }, []);
  useEffect(() => {
    dismiss(false);
    if (!running) {
      setResult(undefined);
      setError("");
    }
  }, [project]);
  useEffect(() => {
    if (!running) return;
    let live = true;
    let timer: number;
    const poll = async () => {
      try {
        const status = await api<Job | null>("quickStitchStatus");
        if (live && status) setJob(status);
      } catch {
        // The invocation below carries the authoritative result or error.
      }
      if (live) timer = window.setTimeout(poll, 500);
    };
    void poll();
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [running]);
  if (!windows || dismissed || (!project && !running && !result && !error))
    return null;

  function preview(receipt: string, stitchProject: string, edition?: Edition) {
    showWebPreview({
      mid: 0,
      path: receipt,
      local: true,
      gallery: true,
      stitchProject,
      canvas: edition?.design,
    });
  }
  async function applyLayout() {
    if (!result || lock.current) return;
    lock.current = true;
    setApplying(true);
    setError("");
    try {
      const next = await api<{ receipt: string; edition: Edition } | null>(
        "applyStitchLayout",
        { receipt: result.receipt },
      );
      if (next) {
        setResult({ ...result, ...next, offline: true });
        preview(next.receipt, result.projectId, next.edition);
      }
    } catch (reason) {
      setError(String(reason));
    } finally {
      setApplying(false);
      lock.current = false;
    }
  }
  async function start(id: string) {
    if (!id || lock.current) return;
    lock.current = true;
    setRunning(id);
    setResult(undefined);
    setError("");
    setJob(undefined);
    try {
      const response = await api<Receipt>("quickStitchChrome", {
        projectId: id,
      });
      setResult({ ...response, projectId: id });
      if (response.offline) preview(response.receipt, id, response.edition);
    } catch (reason) {
      setError(String(reason));
    } finally {
      setRunning(undefined);
      lock.current = false;
    }
  }
  return (
    <div className="chromeExport" data-running={!!running}>
      <div role="status">
        <strong>
          {running
            ? "正在从 Chrome 导出"
            : result
              ? "Stitch 已导出 " + result.pageCount + " 页"
              : "Stitch 项目"}
        </strong>
        <span>
          {running
            ? job?.status || "正在连接 Chrome，请保留项目标签页"
            : result
              ? (result.ok ? "静态检查通过" : "请核对未验证页面") +
                " · 已加载 " +
                result.loaded +
                " / " +
                result.pageCount +
                " · " +
                result.folder
              : "使用已登录的 Chrome，无需密钥或模型"}
        </span>
        {result?.edition?.design && (
          <span>
            {result.edition.mapped ? "已还原画布布局" : "已自动排列画布"}
            {result.edition.links != null
              ? " · 已修复 " +
                result.edition.links +
                " 处跳转，详见离线源码.zip"
              : result.edition.mapped
                ? " · 未生成独立离线源码，原始文件已保留"
                : ""}
          </span>
        )}
        {error && <span role="alert">{error}</span>}
      </div>
      {running ? (
        <button
          type="button"
          disabled={!job}
          onClick={() =>
            void api("cancelWebImport", { mid: 0, jobId: job?.id }).catch(
              (reason) => setError(String(reason)),
            )
          }
        >
          停止
        </button>
      ) : result ? (
        <>
          {result.edition?.design && !result.edition.mapped && (
            <button
              type="button"
              title="选择含原坐标和分组的参考画布 HTML。仅在本机保存匹配布局和离线样式，页面仍取自本次导出。"
              disabled={applying}
              onClick={() => void applyLayout()}
            >
              <LayoutTemplate />
              {applying ? "匹配中…" : "套用参考画布"}
            </button>
          )}
          {result.offline && (
            <button
              type="button"
              onClick={() =>
                preview(result.receipt, result.projectId, result.edition)
              }
            >
              <PanelsTopLeft />
              预览
            </button>
          )}
          <button
            type="button"
            title={result.folder}
            onClick={() =>
              void api("quickStitchFolder", { receipt: result.receipt }).catch(
                (reason) => setError(String(reason)),
              )
            }
          >
            <FolderOpen />
            打开目录
          </button>
          {project && (
            <button
              type="button"
              disabled={applying}
              title="在 Chrome 中重新全选并下载，不读取上次的文件"
              onClick={() => void start(project)}
            >
              <RefreshCw />
              {project === result.projectId ? "重新导出" : "导出当前项目"}
            </button>
          )}
        </>
      ) : project ? (
        <>
          <button
            type="button"
            className="primary"
            title={tip}
            onClick={() => void start(project)}
          >
            <Download />用 Chrome 导出全部页面
          </button>
          <ChromeDirectory disabled={false} />
        </>
      ) : null}
      {!running && (
        <button
          type="button"
          aria-label="收起 Stitch 导出"
          onClick={() => dismiss(true)}
        >
          <X />
        </button>
      )}
    </div>
  );
}
