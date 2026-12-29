import type { Profile } from "./core";
import { providers, fresh, loginMethods, type Login } from "./providers.ts";
import {
  initialImage,
  nativeCompute,
  referenceRestriction,
  toolRestriction,
  toolVendor,
  usesRetrieval,
} from "./tool-services.ts";

// These describe the adapter in this build. They are not vendor entitlements.
export const featureLabels = {
  text: ["文字对话", "Text chat"],
  stream: ["流式回复", "Streaming"],
  models: ["模型目录", "Model catalog"],
  images: ["看图", "Vision"],
  files: ["文档与资料库", "Files & library"],
  control: ["思考与速度", "Reasoning & speed"],
  search: ["联网搜索", "Search"],
  compute: ["云端计算", "Cloud compute"],
  automatic: ["智能工具", "Automatic tools"],
  draw: ["文生图", "Image generation"],
  edit: ["参考图编辑", "Image edits"],
  voice: ["实时语音", "Live voice"],
  jobs: ["定时任务", "Scheduled tasks"],
  project: ["项目与终端", "Project & terminal"],
  browser: ["网页任务", "Web tasks"],
  pricing: ["用量与费用", "Usage & cost"],
  balance: ["余额与套餐", "Balance & plans"],
  chat: ["历史、重试与追问", "History, retries & follow-ups"],
  export: ["文档导出", "Document export"],
  backup: ["备份与恢复", "Backup & restore"],
  browse: ["手动浏览", "Manual browsing"],
  stitch: ["Chrome 直导 Stitch", "Stitch via Chrome"],
} as const;
export const supportLabels = {
  adapter: ["已适配", "Adapter"],
  model: ["依型号与权限", "Model dependent"],
  external: ["可另绑 API", "Separate API"],
  textOnly: ["仅文本", "Text only"],
  blocked: ["此连接不提供", "Unavailable"],
  try: ["需网关支持", "Gateway dependent"],
  route: ["先判断再选工具", "Routed"],
  member: ["仅同连接单独搜索", "Standalone only"],
  retrieval: ["先检索再总结", "Retrieve then summarize"],
  account: ["由客户端提供", "Via client"],
  configured: ["需配置查询接口", "Configure a balance endpoint"],
  clientSite: ["在客户端查看", "Check in client"],
  windows: ["Windows + Chrome", "Windows + Chrome"],
  openai: ["需 OpenAI API", "OpenAI API required"],
  local: ["应用本地功能", "Local feature"],
  estimate: ["按回执估算", "Estimated from receipts"],
  subscription: ["会员用量", "Subscription usage"],
} as const;
export type Feature = keyof typeof featureLabels;
export type Support = keyof typeof supportLabels;
export type Connection = Pick<
  Profile,
  | "id"
  | "url"
  | "model"
  | "protocol"
  | "member"
  | "memberToolsOnly"
  | "access"
  | "envKey"
>;

export function forLogin(p: Connection, login?: Login): Connection {
  if (!login) return { ...p, url: canonicalEndpoint(p.url) };
  switch (login) {
    case "chatgpt":
      return { ...p, member: 1, protocol: "responses" };
    case "openrouter":
      return {
        ...p,
        url: "https://openrouter.ai/api/v1",
        member: 0,
        memberToolsOnly: false,
        protocol: "chat",
        access: login,
      };
    default:
      return {
        ...p,
        protocol: "acp",
        url: "acp://" + login,
        access: login,
        member: 0,
        memberToolsOnly: false,
      };
  }
}
export function compatibility(p: Connection): Record<Feature, Support> {
  const client = p.protocol === "acp";
  const subscription = !!p.member || !!p.memberToolsOnly;
  const vendor = toolVendor(p.url);
  const generic = !vendor && !client && !subscription;
  const image = (editing: boolean): Support => {
    const target = { ...p, model: initialImage(p, editing) };
    if (
      toolRestriction(target, "image", p) ||
      referenceRestriction(target, editing ? 1 : 0)
    )
      return "external";
    return generic ? "try" : "adapter";
  };
  const cloud = nativeCompute(p);
  // Mirrors the two read-only paths in usage_status.rs, plan_supported
  // and balance_config. All other API balances require an explicit mapping.
  const balance = subscription
    ? "subscription"
    : client
      ? "clientSite"
      : [
            "glm",
            "minimax",
            "openrouter",
            "deepseek",
            "siliconflow",
            "kimi",
          ].includes(vendor)
        ? "adapter"
        : "configured";
  return {
    text: client ? "account" : "adapter",
    stream: client ? "account" : "model",
    models: client || subscription ? "account" : generic ? "try" : "adapter",
    images: client ? "blocked" : "model",
    files: client ? "textOnly" : "adapter",
    control: "model",
    search: toolRestriction(p, "search", p)
      ? "external"
      : subscription
        ? "member"
        : usesRetrieval(p)
          ? "retrieval"
          : generic || ["bytedance", "siliconflow"].includes(vendor)
            ? "try"
            : "adapter",
    compute: !cloud ? "external" : generic ? "try" : "adapter",
    automatic: cloud ? (generic ? "try" : "adapter") : "route",
    draw: image(false),
    edit: image(true),
    voice: toolRestriction(p, "voice", p) ? "openai" : "adapter",
    jobs: client ? "blocked" : "adapter",
    project: "model",
    browser: "model",
    pricing: subscription ? "subscription" : client ? "clientSite" : "estimate",
    balance,
    chat: "local",
    export: "local",
    backup: "local",
    browse: "local",
    stitch: "windows",
  };
}
// Match URL normalization on save. This only affects the overview and
// anonymous probe. Never convert an unrecognized URL into an official base.
function canonicalEndpoint(url: string) {
  try {
    return new URL(url.trim()).href.replace(/\/+$/, "");
  } catch {
    return url;
  }
}

// Include every offered sign-in combination, not just one example per brand.
export function allConnections() {
  return providers.flatMap((provider) => {
    const base = { ...fresh(provider), id: provider.id, model: "default" };
    const methods = loginMethods(provider).map((login) => ({
      name: provider.id + "/" + login,
      login,
      profile: forLogin(base, login),
    }));
    const protocols =
      provider.id === "custom"
        ? ["responses", "claude", "gemini"].map((protocol) => ({
            name: "custom/" + protocol,
            login: undefined,
            profile: { ...base, protocol },
          }))
        : [];
    return [
      { name: provider.id, login: undefined, profile: base },
      ...methods,
      ...protocols,
    ];
  });
}
export function endpointIssue(url: string) {
  try {
    const parsed = new URL(url);
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname);
    if (
      parsed.username ||
      parsed.password ||
      url.includes("?") ||
      url.includes("#") ||
      !parsed.hostname ||
      !["https:", ...(local ? ["http:"] : [])].includes(parsed.protocol)
    )
      return "address";
    if (
      /\/(?:chat\/completions|messages|responses|models|images\/generations)\/?$/i.test(
        parsed.pathname,
      )
    )
      return "operation";
    return "";
  } catch {
    return "address";
  }
}
export function httpMeaning(status: number) {
  if (status >= 200 && status < 300) return "reachable";
  if (status >= 300 && status < 400) return "redirect";
  if (status === 401 || status === 403) return "auth";
  if (status === 404 || status === 405) return "head";
  if (status === 407) return "proxy";
  if (status === 429) return "limit";
  return "other";
}
