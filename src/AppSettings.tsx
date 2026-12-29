import { useState } from "react";
import {
  Palette,
  Plug,
  SlidersHorizontal,
  ChartNoAxesColumn,
  Tags,
  Globe,
  Wallet,
  Database,
  Sun,
  Moon,
  Monitor,
  ListEnd,
  CornerUpLeft,
  ShieldCheck,
  LifeBuoy,
} from "lucide-react";
import { LanguageChoice } from "./Welcome";
import { PrivacySettings, SupportSettings } from "./SupportSettings";
import { uiText, tr } from "./language";
import desktop from "../src-tauri/tauri.conf.json" with { type: "json" };
import type { FollowupMode } from "./followups";
import { Control } from "./control";
import { DataSettings } from "./DataSettings";
import { Settings, type Shared } from "./views";
import { Modal } from "./dialogs";
import "./app-settings.css";

export type Appearance = "system" | "light" | "dark";
export type SettingsSection =
  | "general"
  | "models"
  | "tools"
  | "usage"
  | "prices"
  | "network"
  | "account"
  | "data"
  | "privacy"
  | "support";
const sections = [
  {
    id: "general",
    label: "通用",
    icon: Palette,
    description: "设置界面外观、回复统计和项目追问方式。",
  },
  {
    id: "models",
    label: "模型连接",
    icon: Plug,
    description: "管理账号与 API 连接，聊天时直接切换模型。",
  },
  {
    id: "tools",
    label: "工具与权限",
    icon: SlidersHorizontal,
    description: "选择工具使用的连接和操作权限。",
  },
  {
    id: "usage",
    label: "用量与预算",
    icon: ChartNoAxesColumn,
    description: "查看本机记录的调用、Token 和费用估算。",
  },
  {
    id: "prices",
    label: "模型计价",
    icon: Tags,
    description: "配置费用估算所用的单价和币种。",
  },
  {
    id: "network",
    label: "网络代理",
    icon: Globe,
    description: "设置 API 请求的网络连接方式。",
  },
  {
    id: "account",
    label: "余额与会员",
    icon: Wallet,
    description: "按连接查看可用的余额、套餐与授权管理。",
  },
  {
    id: "data",
    label: "数据管理",
    icon: Database,
    description: "备份、恢复或迁移本机数据。",
  },
  {
    id: "privacy",
    label: "隐私与权限",
    icon: ShieldCheck,
    description: "了解数据去向，管理工具权限。",
  },
  {
    id: "support",
    label: "帮助与反馈",
    icon: LifeBuoy,
    description: "检查更新，查看使用说明和诊断报告。",
  },
] as const;
const controlTabs = { tools: 0, usage: 1, prices: 2, network: 3, account: 4 };

export function AppSettings({
  initial = "general",
  model,
  choose,
  signIn,
  appearance,
  onAppearance,
  details,
  onDetails,
  projectFollowup,
  onProjectFollowup,
  replay,
  ...shared
}: Shared & {
  initial?: SettingsSection;
  replay: () => void;
  model: string;
  choose: (id: string) => void;
  signIn: (id: string) => void;
  appearance: Appearance;
  onAppearance: (value: Appearance) => void;
  details: boolean;
  onDetails: (value: boolean) => void;
  projectFollowup: FollowupMode;
  onProjectFollowup: (value: FollowupMode) => void;
}) {
  const [section, navigate] = useState<SettingsSection>(initial);
  const [accountId, selectAccount] = useState(model);
  const current = sections.find((item) => item.id === section)!;
  return (
    <Modal title={uiText("设置")} close={shared.close} wide>
      <div className="appSettings">
        <nav className="appSettingsNav" aria-label={uiText("设置分类")}>
          {sections.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              data-settings-section={id}
              aria-current={id === section ? "page" : undefined}
              className={id === section ? "active" : ""}
              onClick={() => navigate(id)}
            >
              <Icon />
              <span>{uiText(label)}</span>
            </button>
          ))}
          <small className="appSettingsVersion">
            {desktop.productName} {desktop.version}
          </small>
        </nav>
        <div className="appSettingsMain" data-settings-page={section}>
          <div className="appSettingsHeading">
            <h3>{uiText(current.label)}</h3>
            <p>{uiText(current.description)}</p>
          </div>
          {section === "general" ? (
            <div className="appGeneral">
              <section className="appPreference">
                <div>
                  <strong>{tr("界面语言", "Display language")}</strong>
                  <p>
                    {tr(
                      "切换语言不会翻译你的对话和文件。",
                      "Your conversations and files stay in their original language.",
                    )}
                  </p>
                </div>
                <LanguageChoice />
              </section>
              <section className="appPreference">
                <div>
                  <strong>{uiText("外观")}</strong>
                  <p>{uiText("窗口和标题栏一起切换。")}</p>
                </div>
                <div
                  className="appearanceChoices"
                  role="group"
                  aria-label={uiText("外观")}
                >
                  {(
                    [
                      ["system", uiText("跟随系统"), Monitor],
                      ["light", uiText("浅色"), Sun],
                      ["dark", uiText("深色"), Moon],
                    ] as const
                  ).map(([value, label, Icon]) => (
                    <button
                      key={value}
                      type="button"
                      data-appearance={value}
                      aria-pressed={appearance === value}
                      className={appearance === value ? "active" : ""}
                      onClick={() => onAppearance(value)}
                    >
                      <Icon />
                      {label}
                    </button>
                  ))}
                </div>
              </section>
              <section className="appPreference">
                <div>
                  <strong>{uiText("回复统计")}</strong>
                  <p>
                    {uiText(
                      "在回复上方显示模型、Token 和耗时。用量记录始终保留。",
                    )}
                  </p>
                </div>
                <button
                  type="button"
                  className="appSettingsSwitch"
                  role="switch"
                  aria-label={uiText("显示回复统计")}
                  aria-checked={details}
                  onClick={() => onDetails(!details)}
                >
                  <span />
                </button>
              </section>
              <section className="appPreference projectFollowupSetting">
                <div>
                  <strong>{uiText("项目任务进行时按 Enter")}</strong>
                  <p>
                    {projectFollowup === "queue"
                      ? uiText("当前任务完成后再发送。")
                      : uiText(
                          "将新要求加入当前任务，尚未执行的旧提议会失效。",
                        )}
                    {uiText("普通对话始终排队。")}
                  </p>
                </div>
                <div
                  className="appearanceChoices"
                  role="group"
                  aria-label={uiText("项目追问方式")}
                >
                  {(
                    [
                      ["queue", uiText("排队发送"), ListEnd],
                      ["steer", uiText("补充本轮"), CornerUpLeft],
                    ] as const
                  ).map(([value, label, Icon]) => (
                    <button
                      type="button"
                      key={value}
                      data-followup-mode={value}
                      aria-pressed={projectFollowup === value}
                      className={projectFollowup === value ? "active" : ""}
                      onClick={() => onProjectFollowup(value)}
                    >
                      <Icon />
                      {label}
                    </button>
                  ))}
                </div>
              </section>
              <div className="appSettingsShortcuts">
                <strong>{uiText("快捷键")}</strong>
                <p>
                  <span>{uiText("发送消息")}</span>
                  <kbd>Enter</kbd>
                </p>
                <p>
                  <span>{uiText("消息换行")}</span>
                  <kbd>Shift + Enter</kbd>
                </p>
                <p>
                  <span>
                    {uiText("项目追问时临时")}
                    {projectFollowup === "queue"
                      ? uiText("补充本轮")
                      : uiText("排队发送")}
                  </span>
                  <kbd>
                    {navigator.platform.includes("Mac") ? "⌘" : "Ctrl + "}Enter
                  </kbd>
                </p>
                <p>
                  <span>{uiText("新建对话")}</span>
                  <kbd>Ctrl + N</kbd>
                </p>
                <p>
                  <span>{uiText("搜索会话")}</span>
                  <kbd>Ctrl + K</kbd>
                </p>
              </div>
            </div>
          ) : section === "models" ? (
            <Settings
              {...shared}
              embedded
              active={model}
              choose={choose}
              signIn={signIn}
              manage={(id) => {
                selectAccount(id || model);
                navigate("account");
              }}
            />
          ) : section === "data" ? (
            <DataSettings refresh={shared.refresh} info={shared.info} />
          ) : section === "privacy" ? (
            <PrivacySettings
              openTools={() => navigate("tools")}
              openData={() => navigate("data")}
            />
          ) : section === "support" ? (
            <SupportSettings
              info={shared.info}
              connect={() => navigate("models")}
              privacy={() => navigate("privacy")}
              replay={replay}
            />
          ) : (
            <Control
              {...shared}
              embedded
              initial={controlTabs[section]}
              model={section === "account" ? accountId : model}
            />
          )}
        </div>
      </div>
    </Modal>
  );
}
