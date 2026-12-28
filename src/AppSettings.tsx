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
} from "lucide-react";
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
  | "data";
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
    description: "导入旧工作区，补齐已导入的成果。",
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
  ...shared
}: Shared & {
  initial?: SettingsSection;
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
    <Modal title="设置" close={shared.close} wide>
      <div className="appSettings">
        <nav className="appSettingsNav" aria-label="设置分类">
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
              <span>{label}</span>
            </button>
          ))}
          <small className="appSettingsVersion">
            {desktop.productName} {desktop.version}
          </small>
        </nav>
        <div className="appSettingsMain" data-settings-page={section}>
          <div className="appSettingsHeading">
            <h3>{current.label}</h3>
            <p>{current.description}</p>
          </div>
          {section === "general" ? (
            <div className="appGeneral">
              <section className="appPreference">
                <div>
                  <strong>外观</strong>
                  <p>窗口和标题栏一起切换。</p>
                </div>
                <div
                  className="appearanceChoices"
                  role="group"
                  aria-label="外观"
                >
                  {(
                    [
                      ["system", "跟随系统", Monitor],
                      ["light", "浅色", Sun],
                      ["dark", "深色", Moon],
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
                  <strong>回复统计</strong>
                  <p>在回复上方显示模型、Token 和耗时。用量记录始终保留。</p>
                </div>
                <button
                  type="button"
                  className="appSettingsSwitch"
                  role="switch"
                  aria-label="显示回复统计"
                  aria-checked={details}
                  onClick={() => onDetails(!details)}
                >
                  <span />
                </button>
              </section>
              <section className="appPreference projectFollowupSetting">
                <div>
                  <strong>项目任务进行时按 Enter</strong>
                  <p>
                    {projectFollowup === "queue"
                      ? "当前任务完成后再发送。"
                      : "将新要求加入当前任务，尚未执行的旧提议会失效。"}
                    普通对话始终排队。
                  </p>
                </div>
                <div
                  className="appearanceChoices"
                  role="group"
                  aria-label="项目追问方式"
                >
                  {(
                    [
                      ["queue", "排队发送", ListEnd],
                      ["steer", "补充本轮", CornerUpLeft],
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
                <strong>快捷键</strong>
                <p>
                  <span>发送消息</span>
                  <kbd>Enter</kbd>
                </p>
                <p>
                  <span>消息换行</span>
                  <kbd>Shift + Enter</kbd>
                </p>
                <p>
                  <span>
                    项目追问时临时
                    {projectFollowup === "queue" ? "补充本轮" : "排队发送"}
                  </span>
                  <kbd>
                    {navigator.platform.includes("Mac") ? "⌘" : "Ctrl + "}Enter
                  </kbd>
                </p>
                <p>
                  <span>新建对话</span>
                  <kbd>Ctrl + N</kbd>
                </p>
                <p>
                  <span>搜索会话</span>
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
