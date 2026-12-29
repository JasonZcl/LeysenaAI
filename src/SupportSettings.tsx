import { useState } from "react";
import { Clipboard, Download, FileHeart, ShieldCheck } from "lucide-react";
import { api } from "./core";
import { tr } from "./language";
import { UpdateSettings } from "./updates";

export function PrivacySettings({
  openTools,
  openData,
}: {
  openTools: () => void;
  openData: () => void;
}) {
  const blocks = [
    [
      tr("本机数据", "On this device"),
      tr(
        "对话、资料、用量、任务和配置保存在本机。记住 API 密钥会使用系统凭据库。官方客户端独立管理登录。移除连接后，如需撤销授权，请到对应服务商处理。",
        "Chats, library, usage, tasks and settings stay on this device. Remembered API keys use the system credential store. Official clients manage their own sessions. To revoke an authorization after removing a connection, use the provider's controls.",
      ),
    ],
    [
      tr("模型与联网工具", "Models and online tools"),
      tr(
        "发送消息时，问题、相关上下文、所选附件和项目内容可能发给所选服务。另绑的搜索、计算或绘图服务也会收到完成任务所需的输入。账号登录可能使用第三方网关，请核对授权来源。",
        "Prompts, relevant history, selected files and project context may go to the chosen provider. Separate search, compute and image services also receive the inputs they need. Check who provides an account login, including third-party gateways.",
      ),
    ],
    [
      tr("项目权限", "Project permissions"),
      tr(
        "默认请求批准。完全访问会记住并应用到所有项目和连接。命令以你的系统账号运行，可能读写项目之外的文件。命令输出可能发给模型，终端操作不保证能撤销。",
        "Ask before acting is the default. Full access persists across all projects and connections. Commands run as your system user and may read or modify files outside the project. Output may go to the model. Terminal actions may not be reversible.",
      ),
    ],
    [
      tr("网页、语音与计划", "Browser, voice and schedules"),
      tr(
        "手动浏览不会自动把页面发给模型。网页任务可能发送页面快照和导出内容。Chrome 快捷导出使用现有浏览器会话。实时语音开始后会传输麦克风音频。已启用的计划在应用运行时可能自动调用服务并计费。",
        "Manual browsing does not automatically send pages to the model. Web tasks may send snapshots and exported content. Chrome export uses your existing session. Live voice sends microphone audio while active. Enabled schedules may call paid services while this app runs.",
      ),
    ],
    [
      tr("更新与反馈", "Updates and feedback"),
      tr(
        "自动更新默认关闭。启用后会联系 GitHub，传递应用版本及正常的网络请求信息。诊断只在本机生成，不自动发送。备份未加密，包含个人内容，请妥善保存。",
        "Automatic updates are off by default. Enabling them contacts GitHub with the app version and standard network metadata. Diagnostics are generated locally and never submitted automatically. Backups contain private material and are not encrypted.",
      ),
    ],
  ];
  return (
    <div className="supportStack">
      <section className="supportBox">
        <h3>
          <ShieldCheck />
          {tr("使用前确认数据范围", "Review your data before sending")}
        </h3>
        <p>
          {tr(
            "先使用虚构示例，不要上传密码、验证码、密钥或未经授权的客户数据。服务费用和留存政策由所选服务商决定。",
            "Start with fictional examples. Do not send passwords, codes, keys or unauthorized customer data. Charges and retention depend on the selected service.",
          )}
        </p>
        <div className="supportActions">
          <button className="outline" onClick={openTools}>
            {tr("检查操作权限", "Review permissions")}
          </button>
          <button className="outline" onClick={openData}>
            {tr("管理本机数据", "Manage local data")}
          </button>
        </div>
      </section>
      {blocks.map(([name, description]) => (
        <section className="supportArticle" key={name}>
          <h3>{name}</h3>
          <p>{description}</p>
        </section>
      ))}
    </div>
  );
}
const template = () =>
  tr(
    "想完成的任务：\n复现步骤：\n预期结果：\n实际结果（请脱敏）：\n是否可以重复出现：\n",
    "Task\nSteps to reproduce\nExpected behavior\nObserved behavior (redacted)\nFrequency\n",
  );
export function SupportSettings({
  info,
  connect,
  privacy,
  replay,
}: {
  info: (message: string) => void;
  connect: () => void;
  privacy: () => void;
  replay: () => void;
}) {
  const [report, setReport] = useState("");
  const [busy, wait] = useState(false);
  const act = async (task: () => Promise<void>) => {
    if (busy) return;
    wait(true);
    try {
      await task();
    } catch {
      info(
        tr(
          "操作没有完成，请重试或手动复制。",
          "Operation failed. Retry or copy manually.",
        ),
      );
    } finally {
      wait(false);
    }
  };
  return (
    <div className="supportStack">
      <UpdateSettings />
      <section className="supportBox">
        <h3>
          <FileHeart />
          {tr("反馈与本机诊断", "Feedback & local diagnostics")}
        </h3>
        <p>
          {tr(
            "报告只包含版本、系统类型、数据库检查和汇总计数。不会收集密钥、服务地址、文件路径、聊天正文或错误原文。报告不会自动上传，确认内容后再交给邀请人。",
            "Only version, OS type, database status and aggregate counts are included. No keys, endpoints, file paths, chat text or raw errors. Nothing is uploaded. Review the report before sharing with your host.",
          )}
        </p>
        <div className="supportActions">
          <button
            className="outline"
            type="button"
            data-diagnostic
            disabled={busy}
            onClick={() =>
              void act(async () =>
                setReport(JSON.stringify(await api("supportReport"), null, 2)),
              )
            }
          >
            {busy
              ? tr("正在处理…", "Working…")
              : tr("生成诊断报告", "Generate report")}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void act(async () => {
                await navigator.clipboard.writeText(
                  template() + (report ? "\n" + report : ""),
                );
                info(tr("反馈模板已复制", "Feedback template copied"));
              })
            }
          >
            <Clipboard />
            {tr("复制反馈模板", "Copy feedback template")}
          </button>
        </div>
        {report && (
          <>
            <pre className="reportPreview" tabIndex={0}>
              {report}
            </pre>
            <button
              className="outline"
              disabled={busy}
              onClick={() =>
                void act(async () => {
                  const saved = await api<boolean>("export", {
                    name: "LeysenaAI-diagnostics",
                    ext: "json",
                    encoded: btoa(report),
                  });
                  if (saved) info(tr("报告已保存", "Report saved"));
                })
              }
            >
              <Download />
              {tr("保存报告", "Save report")}
            </button>
          </>
        )}
      </section>
      <section className="supportBox">
        <h3>{tr("帮助中心", "Help center")}</h3>
        <div className="supportActions">
          <button onClick={replay}>
            {tr("重新显示新手引导", "Show getting started")}
          </button>
          <button onClick={connect}>
            {tr("打开模型连接", "Open connections")}
          </button>
          <button onClick={privacy}>
            {tr("隐私与权限", "Privacy & permissions")}
          </button>
        </div>
        {[
          [
            tr("如何开始第一次对话？", "How do I start a chat?"),
            tr(
              "在模型连接中选择服务商与授权方式。保存并使用后返回聊天，输入示例，检查回复后在「查看与导出」中选择 PDF、Word 或其他格式。",
              "Choose a provider and authorization method in Connections. Save and use it, send a sample, then choose PDF, Word or another format in View and export.",
            ),
          ],
          [
            tr(
              "网络有响应，为什么生成失败？",
              "Why can a reachable service still fail?",
            ),
            tr(
              "连接自检不发送模型密钥。请核对服务地址、协议、模型 ID 和剩余额度。测试 API 连接会发出实际请求，确认后可能计费。",
              "The network probe sends no model key. Check the URL, protocol, model ID and quota. Testing an API connection makes a real request after confirmation and may cost money.",
            ),
          ],
          [
            tr(
              "为什么有些模型不能绘图或计算？",
              "Why are some tools unavailable?",
            ),
            tr(
              "展开「连接自检与功能支持」查看当前连接的适配情况。在工具与权限中选择独立的绘图、搜索或计算连接。",
              "Open Connection check & features to review support. Select an independent image, search or compute provider in Tools & permissions.",
            ),
          ],
          [
            tr("如何保护原来的工作区？", "How can I keep my old workspace?"),
            tr(
              "在数据管理里先创建备份，再恢复到一个新副本。重启后可切换回原工作区。请另行保管外部项目和下载文件。",
              "Create a backup in Data, then restore into a separate copy. After restarting, you can switch back. Keep separate copies of external projects and downloaded files.",
            ),
          ],
        ].map(([question, answer]) => (
          <details key={question}>
            <summary>{question}</summary>
            <p>{answer}</p>
          </details>
        ))}
      </section>
    </div>
  );
}
