import { uiText } from "./language.ts";
import type { Profile } from "./core";
import { toolVendor } from "./tool-services.ts";
export const providers = [
  {
    id: "openai",
    name: "OpenAI",
    protocol: "responses",
    url: "https://api.openai.com/v1",
  },
  {
    id: "deepseek",
    name: "DeepSeek",
    protocol: "chat",
    url: "https://api.deepseek.com",
  },
  {
    id: "qwen",
    get name() {
      return uiText("通义千问 · 百炼");
    },
    protocol: "chat",
    url: "https://dashscope.aliyuncs.com/compatible-mode/v1",
  },
  {
    id: "kimi",
    get name() {
      return uiText("Kimi · 月之暗面");
    },
    protocol: "chat",
    url: "https://api.moonshot.cn/v1",
  },
  {
    id: "tencent",
    get name() {
      return uiText("混元 · 腾讯云");
    },
    protocol: "chat",
    url: "https://tokenhub.tencentmaas.com/v1",
  },
  {
    id: "glm",
    get name() {
      return uiText("智谱 GLM");
    },
    protocol: "chat",
    url: "https://open.bigmodel.cn/api/paas/v4",
  },
  {
    id: "bytedance",
    get name() {
      return uiText("豆包 · 火山方舟");
    },
    protocol: "chat",
    url: "https://ark.cn-beijing.volces.com/api/v3",
  },
  {
    id: "minimax",
    name: "MiniMax",
    protocol: "chat",
    url: "https://api.minimax.cn/v1",
  },
  {
    id: "siliconflow",
    get name() {
      return uiText("硅基流动");
    },
    protocol: "chat",
    url: "https://api.siliconflow.cn/v1",
  },
  {
    id: "claude",
    name: "Anthropic Claude",
    protocol: "claude",
    url: "https://api.anthropic.com/v1",
  },
  {
    id: "gemini",
    name: "Google Gemini",
    protocol: "gemini",
    url: "https://generativelanguage.googleapis.com/v1beta",
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    protocol: "chat",
    url: "https://openrouter.ai/api/v1",
  },
  {
    id: "grok",
    name: "Grok · xAI",
    protocol: "chat",
    url: "https://api.x.ai/v1",
  },
  {
    id: "mistral",
    name: "Mistral",
    protocol: "chat",
    url: "https://api.mistral.ai/v1",
  },
  {
    id: "ollama",
    name: "Ollama",
    protocol: "chat",
    url: "http://localhost:11434/v1",
  },
  {
    id: "lmstudio",
    name: "LM Studio",
    protocol: "chat",
    url: "http://localhost:1234/v1",
  },
  {
    id: "custom",
    get name() {
      return uiText("自定义 API");
    },
    protocol: "chat",
    url: "",
  },
] as const;
export const presets = providers.map(({ name, protocol, url }) => [
  name,
  protocol,
  url,
]);
export type Provider = (typeof providers)[number];
export type Access = "gemini" | "qwen" | "kimi" | "mistral" | "openrouter";
export type Login = "chatgpt" | Access;
export const loginNames: Record<Login, string> = {
  chatgpt: "ChatGPT",
  gemini: "Google · Antigravity",
  qwen: "Qwen Code",
  kimi: "Kimi Code",
  mistral: "Mistral Vibe",
  openrouter: "OpenRouter",
};
export const agentInfo = {
  gemini: {
    command: "agy acp",
    get help() {
      return uiText("使用 Google 账号授权。首次使用请安装 Antigravity CLI。");
    },
    docs: "https://antigravity.google/docs/ide/extensions/acp/",
  },
  qwen: {
    command: "qwen --acp",
    get help() {
      return uiText("先在终端运行 qwen，通过 /auth 选择 Qwen 账号，再连接。");
    },
    docs: "https://qwenlm.github.io/qwen-code-docs/en/users/configuration/auth/",
  },
  kimi: {
    command: "kimi acp",
    get help() {
      return uiText("先在终端运行 kimi login，完成设备授权后再连接。");
    },
    docs: "https://github.com/MoonshotAI/kimi-code/blob/main/docs/en/reference/kimi-command.md",
  },
  mistral: {
    command: "vibe-acp",
    get help() {
      return uiText(
        "使用 Mistral AI Studio 账号授权。首次使用请安装 Mistral Vibe。",
      );
    },
    docs: "https://docs.mistral.ai/vibe/code/use-vibe-in-other-ides",
  },
};
export function localService(p: Provider) {
  return p.id === "ollama" || p.id === "lmstudio";
}
export function loginMethods(provider: Provider): Login[] {
  switch (provider.id) {
    case "openai":
      return ["chatgpt", "openrouter"];
    case "gemini":
    case "qwen":
    case "kimi":
    case "mistral":
      return [provider.id, "openrouter"];
    case "custom":
    case "siliconflow":
    case "ollama":
    case "lmstudio":
      return [];
    default:
      return ["openrouter"];
  }
}
export function serviceOf(p: Profile): Provider {
  const id = p.access ? p.family : toolVendor(p.url);
  return (
    providers.find((v) =>
      id ? v.id === id : v.url === p.url.replace(/\/+$/, ""),
    ) ?? providers[providers.length - 1]
  );
}
export function fresh(provider: Provider): Profile {
  return {
    id: "",
    name: provider.name,
    protocol: provider.protocol,
    url: provider.url,
    model: "",
    remember: 0,
  };
}
export function connectionLabel(p: Profile) {
  if (p.member) return "ChatGPT";
  if (p.access) return loginNames[p.access];
  return localService(serviceOf(p)) ? uiText("本地") : "API";
}
