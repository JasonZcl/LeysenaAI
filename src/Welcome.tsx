import { useState, useSyncExternalStore } from "react";
import { ArrowRight, Check, ShieldCheck, X } from "lucide-react";
import { language, setLanguage, tr, watchLanguage } from "./language";
import { preference, savePreference } from "./preferences";
import "./support.css";

export function LanguageChoice() {
  const locale = useSyncExternalStore(watchLanguage, language);
  return (
    <div
      className="languageChoice"
      role="group"
      aria-label={tr("界面语言", "Language")}
    >
      {(["zh-CN", "en"] as const).map((code) => (
        <button
          key={code}
          type="button"
          lang={code}
          data-language={code}
          aria-pressed={locale === code}
          onClick={() => setLanguage(code)}
        >
          {code === "zh-CN" ? "简体中文" : "English"}
        </button>
      ))}
    </div>
  );
}
export function Welcome({
  connected,
  onConnect,
  onPrivacy,
  onSample,
}: {
  connected: boolean;
  onConnect: () => void;
  onPrivacy: () => void;
  onSample: (body: string) => void;
}) {
  const [dismissed, dismiss] = useState(
    () =>
      preference("welcome") === "done" ||
      (connected && preference("welcome") !== "started"),
  );
  if (dismissed) return null;
  const done = () => {
    savePreference("welcome", "done");
    dismiss(true);
  };
  return (
    <section className="firstRun" data-step={connected ? "sample" : "connect"}>
      <div className="firstRunTop">
        <img src="/logo.png" alt="" width={30} height={30} />
        <strong>LeysenaAI</strong>
        <span className="grow" />
        <LanguageChoice />
        <button
          className="skipGuide"
          type="button"
          onClick={done}
          aria-label={tr("跳过引导", "Dismiss guide")}
        >
          <X />
        </button>
      </div>
      <h2>
        {connected
          ? tr("用一段示例，试试第一次对话", "Try your first conversation")
          : tr("先连接一个模型", "Connect your first model")}
      </h2>
      <p>
        {connected
          ? tr(
              "填入一段虚构的会议记录。检查回复后，从「查看与导出」或「查看成果」选择 PDF。",
              "Insert fictional meeting notes. Review the reply, then use View and export or View artifact to save a PDF.",
            )
          : tr(
              "用自己的 API 密钥、支持的账号或本机模型。部分账号需要安装官方客户端。",
              "Use your own API key, a supported account or a local model. Some accounts require a separate client.",
            )}
      </p>
      <ol>
        {[
          tr("配置连接", "Connect"),
          tr("发送示例", "Send a sample"),
          tr("导出结果", "Export"),
        ].map((label, i) => (
          <li
            key={i}
            aria-current={Number(connected) === i ? "step" : undefined}
          >
            {connected && i === 0 ? <Check /> : i + 1}
            <span>{label}</span>
          </li>
        ))}
      </ol>
      <p className="firstRunPrivacy">
        <ShieldCheck />
        {tr(
          "消息和附件可能发送给所选服务并产生费用。请用示例数据，保留「请求批准」。",
          "Messages and files may go to your provider and incur charges. Use sample data and keep Ask before acting enabled.",
        )}
      </p>
      <div className="supportActions">
        <button
          type="button"
          className="primary"
          data-welcome-action
          onClick={() => {
            if (!connected) {
              savePreference("welcome", "started");
              onConnect();
              return;
            }
            onSample(
              tr(
                "请整理为任务、负责人和截止时间三列表格，缺失的信息写待确认。小林周三前完成封面，阿澄周四前核对报价。周五发出邀请，负责人待定。",
                "Make a table of tasks, owners and due dates. Use TBD for missing details. Lin will finish the cover by Wednesday. Chen will review pricing by Thursday. Send invitations on Friday. The owner has not been assigned.",
              ),
            );
            done();
          }}
        >
          {connected
            ? tr("填入示例，不自动发送", "Insert sample without sending")
            : tr("选择模型服务商", "Choose a provider")}
          <ArrowRight />
        </button>
        <button type="button" onClick={onPrivacy}>
          {tr("了解隐私与权限", "Privacy & permissions")}
        </button>
      </div>
    </section>
  );
}
