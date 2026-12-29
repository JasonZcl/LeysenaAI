import { uiText } from "./language.ts";
export const approvalChoices = [
  {
    id: "ask",
    get label() {
      return uiText("请求批准");
    },
    get hint() {
      return uiText("改动文件、运行命令或使用联网工具前询问");
    },
  },
  {
    id: "assist",
    get label() {
      return uiText("帮我批准");
    },
    get hint() {
      return uiText("自动处理常规操作，敏感改动和命令先询问");
    },
  },
  {
    id: "fullAccess",
    get label() {
      return uiText("完全访问权限");
    },
    get hint() {
      return uiText("项目可改文件和运行命令，网页任务可自动读取指定站点");
    },
  },
] as const;

// "full" predates automatic terminal access. Keep it file-only until the
// user deliberately selects a new policy.
export type ApprovalMode = (typeof approvalChoices)[number]["id"] | "full";
export function approvalMode(value: unknown): ApprovalMode {
  return value === "assist" || value === "full" || value === "fullAccess"
    ? value
    : "ask";
}

export function automaticWrite(
  initial: ApprovalMode,
  current: ApprovalMode,
  sensitive: boolean,
) {
  return [initial, current].every(
    (mode) =>
      mode === "fullAccess" ||
      mode === "full" ||
      (mode === "assist" && !sensitive),
  );
}

export const fullAccessWarning = () =>
  uiText(
    "此设置会记住并应用于所有项目和模型连接。项目编程中，描述故障或提出需求即可直接修改或删除文件、执行终端命令并访问网络。\n\n网页任务可自动访问本轮指定的网址，将同站点的页面快照和读取的导出内容发送给所选模型。登录、点击和下载仍需确认。\n\n命令以你的系统账号运行，可能访问项目外的文件。源码和命令输出会发给所选模型，命令造成的改动无法一键撤销。仅对可信的项目和连接启用。",
  );
