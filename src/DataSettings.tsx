import { useState } from "react";
import { Database, FolderSync } from "lucide-react";
import { confirm } from "./dialogs";
import { api } from "./core";
import "./data-settings.css";

type Props = { refresh: () => void; info: (message: string) => void };

export function DataSettings({ refresh, info }: Props) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  async function run(action: () => Promise<string | undefined>) {
    setBusy(true);
    setMessage("");
    try {
      const result = await action();
      if (result) {
        refresh();
        setMessage(result);
        info(result);
      }
    } catch (cause) {
      setMessage(String(cause));
    } finally {
      setBusy(false);
    }
  }
  async function migrate() {
    const stat = await api<{
      extra?: { profiles: number; plans: number; usage: number };
      added: number;
      duplicates: number;
      folders: number;
      skipped: number;
    } | null>("import");
    if (stat)
      return `导入会话与资料 ${stat.added} 条，项目与分组 ${stat.folders} 个，重复 ${stat.duplicates} 条，跳过 ${stat.skipped} 条。连接 ${stat.extra?.profiles || 0} 个，暂停的计划 ${stat.extra?.plans || 0} 个，用量 ${stat.extra?.usage || 0} 条`;
  }
  async function repair() {
    if (
      !(await confirm(
        "从旧工作区补齐已导入会话的成果原件、缓存和分类，并恢复原收藏及回收状态？已有修订会保留。",
        { title: "补齐旧版成果", confirmLabel: "开始补齐" },
      ))
    )
      return;
    const status = await api<{ matched: number; skipped: number } | null>(
      "repairArtifacts",
    );
    if (status)
      return `已核对 ${status.matched} 个会话，跳过 ${status.skipped} 个未匹配的会话`;
  }
  return (
    <div className="dataSettings" aria-busy={busy}>
      <section className="dataSettingsItem">
        <div>
          <h3>导入旧版数据</h3>
          <p>
            选择旧工作区，复制会话、资料、成果和模型配置。导入的定时任务默认暂停，密钥与代码目录需要重新设置。
          </p>
        </div>
        <button
          type="button"
          className="outline"
          disabled={busy}
          onClick={() => void run(migrate)}
        >
          <Database />
          导入旧版数据
        </button>
      </section>
      <section className="dataSettingsItem">
        <div>
          <h3>补齐旧版成果</h3>
          <p>
            为已导入的会话补齐成果原件、缓存、分类和收藏，保留现有修订。只处理能够匹配的旧记录。
          </p>
        </div>
        <button
          type="button"
          className="outline"
          disabled={busy}
          onClick={() => void run(repair)}
        >
          <FolderSync />
          补齐旧版成果
        </button>
      </section>
      {(busy || message) && (
        <p className="feedback" role="status">
          {busy ? "正在处理数据…" : message}
        </p>
      )}
    </div>
  );
}
