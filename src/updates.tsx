import { useEffect, useSyncExternalStore } from "react";
import { ArrowDownToLine, ExternalLink, RefreshCw } from "lucide-react";
import { api } from "./core";
import { confirm } from "./dialogs";
import { tr } from "./language";
import { preference, savePreference } from "./preferences";
import { updateDue, updateMode, type UpdateMode } from "./update-policy";
import desktop from "../src-tauri/tauri.conf.json" with { type: "json" };

type Offer = {
  state: "current" | "new" | "ready";
  version: string;
  size?: number;
  sha?: string;
};
type Progress = "check" | "download" | "install";
let snapshot: {
  mode: UpdateMode;
  offer?: Offer;
  busy?: Progress;
  issue?: string;
  launched?: boolean;
} = {
  mode: updateMode(preference("updates.mode")),
};
let lastCheck = preference("updates.checked");
const listeners = new Set<() => void>();
function publish(change: Partial<typeof snapshot>) {
  snapshot = { ...snapshot, ...change };
  listeners.forEach((fn) => fn());
}
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
const read = () => snapshot;
function failure(cause: unknown) {
  const message = String(cause);
  if (message.includes("公开版本")) return "unpublished";
  if (message.includes("SHA-256")) return "verify";
  if (message.includes("等待任务")) return "active";
  if (message.includes("安装包") || message.includes("下载来源"))
    return "package";
  if (message.includes("限制")) return "limit";
  return "network";
}
function problem(code: string) {
  switch (code) {
    case "unpublished":
      return tr(
        "暂时没有可读取的公开版本。请向邀请人确认内测版本。",
        "No public release is visible. Check the beta version with your host.",
      );
    case "active":
      return tr(
        "请先等待任务和网页导出结束。",
        "Wait for active tasks and web exports to finish.",
      );
    case "verify":
      return tr(
        "安装包校验失败，已阻止安装。请从发布页核对文件。",
        "Verification failed. Installation was blocked. Check the release page.",
      );
    case "package":
      return tr(
        "缺少对应平台的可验证安装包，请查看发布页。",
        "No verifiable package for this platform. Check the release page.",
      );
    case "limit":
      return tr(
        "已达到 GitHub 请求限制，请稍后再试。",
        "GitHub rate limit reached. Try again later.",
      );
    default:
      return tr(
        "操作未完成，请核对网络和本机存储空间，稍后重试。",
        "Operation failed. Check your network and disk space, then retry.",
      );
  }
}
export async function update(action: Progress) {
  if (snapshot.busy) return;
  let offer = snapshot.offer;
  publish({ busy: action, issue: undefined, launched: false });
  try {
    if (action === "check") {
      lastCheck = String(Date.now());
      savePreference("updates.checked", lastCheck);
      offer = await api<Offer>("checkUpdate");
      publish({ offer });
      if (!offer || offer.state !== "new" || snapshot.mode !== "download")
        return;
      action = "download";
      publish({ busy: action });
    }
    if (!offer) return;
    if (action === "download") {
      publish({
        offer: await api<Offer>("downloadUpdate", { version: offer.version }),
      });
    } else if (action === "install" && offer.state === "ready") {
      const ok = await confirm(
        tr(
          "安装包已经过 SHA-256 校验，但没有数字签名。请先保存工作、备份资料。系统拦截时请暂停并核对来源，不要关闭系统防护。",
          "The file matches its SHA-256 digest but is not digitally signed. Save your work and back up your workspace. If blocked, stop and verify the source. Keep system protections enabled.",
        ),
        {
          title: tr("打开安装包", "Open installer") + " " + offer.version + "?",
          confirmLabel: tr("打开安装包", "Open installer"),
        },
      );
      if (ok) {
        await api("installUpdate", { confirmed: true, version: offer.version });
        publish({ launched: true });
      }
    }
  } catch (e) {
    publish({
      issue: failure(e),
      offer: action === "check" || failure(e) === "verify" ? undefined : offer,
    });
  } finally {
    publish({ busy: undefined });
  }
}
export function useUpdates() {
  const status = useSyncExternalStore(subscribe, read);
  useEffect(() => {
    const poll = () => {
      if (updateDue(snapshot.mode, lastCheck, Date.now())) void update("check");
    };
    if (status.mode === "off") return;
    poll();
    const timer = window.setInterval(poll, 3_600_000);
    window.addEventListener("focus", poll);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", poll);
    };
  }, [status.mode]);
  return status.offer?.state === "new" || status.offer?.state === "ready"
    ? status.offer.version
    : undefined;
}
export function UpdateSettings() {
  const { mode, busy, offer, issue, launched } = useSyncExternalStore(
    subscribe,
    read,
  );
  return (
    <section className="supportBox">
      <header>
        <h3>
          {tr("软件更新", "Software updates")} · {desktop.version}
        </h3>
        <select
          aria-label={tr("更新方式", "Update preference")}
          value={mode}
          disabled={!!busy}
          onChange={(e) => {
            const choice = updateMode(e.currentTarget.value);
            savePreference("updates.mode", choice);
            publish({ mode: choice });
            if (choice === "download" && snapshot.offer?.state === "new")
              void update("download");
          }}
        >
          <option value="off">{tr("仅手动检查", "Check manually")}</option>
          <option value="check">{tr("每天自动检查", "Check daily")}</option>
          <option value="download">
            {tr("自动检查并下载", "Check & download")}
          </option>
        </select>
      </header>
      <p>
        {tr(
          "可向 GitHub 查询本项目最新公开正式版。自动检查每天最多一次，下载校验后由你确认安装。不会提交账号或对话。",
          "Checks this project's latest public stable release on GitHub. Automatic checks run at most once daily. Installation requires confirmation after verification. No account or conversation data is sent.",
        )}
      </p>
      <div className="supportActions">
        <button
          type="button"
          data-check-update
          className="outline"
          disabled={!!busy}
          onClick={() => void update("check")}
        >
          <RefreshCw />
          {tr("检查更新", "Check for updates")}
        </button>
        {offer && offer.state !== "current" && (
          <button
            type="button"
            disabled={!!busy}
            className="primary"
            onClick={() =>
              void update(offer.state === "ready" ? "install" : "download")
            }
          >
            <ArrowDownToLine />
            {offer.state === "ready"
              ? tr("打开安装包", "Open installer")
              : tr("下载并校验", "Download & verify")}{" "}
            {offer.version}
          </button>
        )}
        <button
          type="button"
          onClick={() =>
            void api("openExternalLink", {
              url: "https://github.com/JasonZcl/LeysenaAI/releases",
            }).catch(() => publish({ issue: "network" }))
          }
        >
          <ExternalLink />
          GitHub Releases
        </button>
      </div>
      <div role="status" className="updateStatus">
        {busy
          ? busy === "check"
            ? tr("正在检查更新…", "Checking for updates…")
            : busy === "download"
              ? tr("正在下载并校验…", "Downloading and verifying…")
              : tr("等待确认安装…", "Waiting for approval…")
          : issue
            ? problem(issue)
            : launched
              ? tr(
                  "已请求打开安装包，请按系统提示操作。",
                  "Installer requested. Follow the system prompts.",
                )
              : offer?.state === "current"
                ? tr(
                    "没有发现更新的公开正式版。",
                    "No newer stable release found.",
                  )
                : offer?.state === "ready"
                  ? tr("已下载并校验。", "Downloaded and verified.")
                  : offer
                    ? tr("发现新版本", "New release") +
                      " " +
                      offer.version +
                      " · " +
                      ((offer.size ?? 0) / 1048576).toFixed(1) +
                      " MiB"
                    : null}
      </div>
      {offer?.sha && <code>SHA-256 · {offer.sha}</code>}
    </section>
  );
}
