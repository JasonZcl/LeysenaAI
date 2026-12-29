import { feedback } from "./native-feedback";
import { useEffect, useState } from "react";
import { Archive, History, RotateCcw, RefreshCw } from "lucide-react";
import { api } from "./core";
import { confirm } from "./dialogs";
import { tr, language } from "./language";

type Status = {
  items: { id: string; active: boolean; next: boolean; modified: number }[];
  pending: boolean;
};
const restoreNotice = () =>
  tr(
    "只选择自己信任的备份。恢复会创建独立工作区，重启后生效。原工作区可随时切回。新副本会暂停定时任务，解除项目目录和默认会员账号绑定，恢复「请求批准」。请重新检查账号登录、密钥和代理。",
    "Choose a trusted backup. Restart to open it as a separate workspace. You can switch back at any time. The copy pauses schedules, unlinks project folders and the default subscription account, and restores Ask before acting. Review sign-ins, keys and proxy settings.",
  );
export function WorkspaceBackup({
  busy,
  run,
  info,
}: {
  busy: boolean;
  run: (action: () => Promise<string | undefined>) => Promise<void>;
  info: (message: string) => void;
}) {
  const [state, status] = useState<Status>();
  useEffect(() => {
    let live = true;
    api<Status>("workspaceCopies")
      .then((v) => {
        if (live) status(v);
      })
      .catch((e) => {
        if (live) info(feedback(String(e)));
      });
    return () => {
      live = false;
    };
  }, [info]);
  async function backup() {
    if (
      !(await confirm(
        tr(
          "备份包含会话、附件、资料、成果、网页导出和连接配置，未加密。请存到受保护的位置，不要用于反馈。",
          "This unencrypted backup includes chats, attachments, library items, outputs, web exports and connection settings. Save it privately and never send it as a support report.",
        ),
        {
          title: tr("创建工作区备份", "Create a workspace backup"),
          confirmLabel: tr("选择保存位置", "Choose destination"),
        },
      ))
    )
      return;
    const saved = await api<{ files: number; bytes: number } | null>(
      "backupWorkspace",
    );
    if (saved)
      return tr(
        "备份已保存。请妥善保管 .leysena 文件。",
        "Backup saved. Keep the .leysena file private.",
      );
  }
  async function restore() {
    if (
      !(await confirm(restoreNotice(), {
        title: tr("从备份恢复副本", "Restore a copy"),
        confirmLabel: tr("选择备份", "Choose backup"),
      }))
    )
      return;
    const restored = await api<{ chats: number; files: number } | null>(
      "restoreWorkspace",
      { confirmed: true },
    );
    if (!restored) return;
    status(await api<Status>("workspaceCopies"));
    return tr(
      "已校验并恢复 " + restored.chats + " 个会话，重启后切换到副本。",
      "Verified and restored " +
        restored.chats +
        " chats. Restart to open the copy.",
    );
  }
  async function switchTo(id: string, cancel = false) {
    if (
      !cancel &&
      !(await confirm(
        tr(
          "重启后将打开另一个工作区。它原有的权限与已启用的定时任务会生效。当前工作区将保留。",
          "The other workspace and its existing permissions and enabled schedules will be active after restart. Your current workspace will remain available.",
        ),
        {
          title: tr("切换工作区", "Switch workspace"),
          confirmLabel: tr("准备切换", "Switch on restart"),
        },
      ))
    )
      return;
    status(await api<Status>("switchWorkspace", { id, confirmed: true }));
    return cancel
      ? tr("已取消切换", "Switch cancelled")
      : tr("请重启应用以切换工作区。", "Restart the app to switch workspaces.");
  }
  async function restart() {
    if (
      await confirm(
        tr(
          "请先保存草稿。重启会关闭当前窗口，未发送的内容可能丢失。",
          "Save your drafts first. Restart closes this window and may discard unsent text.",
        ),
        {
          title: tr("重启应用", "Restart app"),
          confirmLabel: tr("立即重启", "Restart now"),
        },
      )
    )
      await api("restartWorkspace", { confirmed: true });
    return undefined;
  }
  const current = state?.items.find((item) => item.active);
  return (
    <>
      <section className="dataSettingsItem backupSection">
        <div>
          <h3>{tr("备份与恢复", "Backup & restore")}</h3>
          <p>
            {tr(
              "将会话、资料、附件、成果版本、网页导出、计划和连接配置保存为 .leysena 文件。系统凭据、登录状态、外部项目和下载目录不包含在内。",
              "Save chats, library, attachments, revisions, web exports, schedules and connection settings in a .leysena file. Credentials, sign-ins, external projects and downloads are excluded.",
            )}
          </p>
          <div className="supportActions">
            <button
              type="button"
              className="primary"
              data-backup
              disabled={busy || state?.pending}
              onClick={() => void run(backup)}
            >
              <Archive />
              {tr("创建备份", "Create backup")}
            </button>
            <button
              type="button"
              className="outline"
              data-restore
              disabled={busy || state?.pending}
              onClick={() => void run(restore)}
            >
              <History />
              {tr("恢复到新副本", "Restore a copy")}
            </button>
          </div>
          {busy && (
            <p role="status">
              {tr("正在处理，请勿退出应用。", "Working. Keep the app open.")}
            </p>
          )}
          {state?.pending && (
            <div className="supportActions" role="status">
              <strong>{tr("等待重启", "Restart required")}</strong>
              <button
                type="button"
                disabled={busy}
                className="primary"
                onClick={() => void run(restart)}
              >
                <RefreshCw />
                {tr("立即重启", "Restart now")}
              </button>
              {current && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void run(() => switchTo(current.id, true))}
                >
                  {tr("取消切换", "Cancel switch")}
                </button>
              )}
            </div>
          )}
          {state && state.items.length > 1 && (
            <div className="workspaceList">
              {state.items.map((copy) => (
                <div key={copy.id}>
                  <span>
                    {copy.id === "original"
                      ? tr("原工作区", "Original workspace")
                      : tr("恢复副本", "Restored copy") +
                        " · " +
                        copy.id.slice(0, 8)}
                    <small>
                      {new Date(copy.modified).toLocaleString(language())}
                    </small>
                  </span>
                  {copy.active ? (
                    <strong>{tr("当前使用", "Active")}</strong>
                  ) : copy.next ? (
                    <strong>{tr("下次启动", "Next launch")}</strong>
                  ) : (
                    <button
                      type="button"
                      className="outline"
                      disabled={busy || state.pending}
                      onClick={() => void run(() => switchTo(copy.id))}
                    >
                      <RotateCcw />
                      {tr("切换", "Switch")}
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </section>
    </>
  );
}
