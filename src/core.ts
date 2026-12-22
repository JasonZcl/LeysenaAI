import { sheetText, readSheets } from "./sheets";
import { invoke } from "@tauri-apps/api/core";
export const api = <T = void>(op: string, params: object = {}) =>
  invoke<T>("action", { a: { op, ...params } });
export type Profile = {
  id: string;
  name: string;
  protocol: string;
  url: string;
  model: string;
  remember: number;
};
export type Folder = {
  id: string;
  name: string;
  kind: "group" | "project";
  instructions: string;
  root?: string;
  docs?: string;
  recent?: number;
};
export type Chat = {
  id: string;
  title: string;
  pinned: number;
  secondary?: string;
  updated: number;
  folder: string;
  profile: string;
  folderName?: string;
};
export type Job = {
  id: string;
  name: string;
  at: number;
  prompt: string;
  profile: string;
  workflow: number | null;
  repeat: string;
  enabled: number;
  last_chat: string;
  minutes?: number;
  delivery?: string;
  docs?: string;
  tool?: string;
};
export type Meta = {
  profiles: Profile[];
  folders: Folder[];
  jobs: Job[];
  paused: string[];
};
export type Doc = {
  id: string;
  name: string;
  preview: string;
  length: number;
  created: number;
};
export type Attachment = { name: string; text: string };
export type Picture = { name: string; mediaType: string; data: string };
export type Msg = {
  id: number;
  user: number;
  body: string;
  created: number;
  model: string;
  state: string;
  notice: string;
  workflow: number | null;
  favorite: number;
  input: number | null;
  output: number | null;
  elapsed: number | null;
  filenames: string;
  pictures: number;
  tool?: string;
  category?: string;
  job?: string;
  original?: string;
};
export type Task = Msg & {
  filename?: string;
  chat: string;
  title: string;
  preview: string;
};
export type Draft = {
  tool?: string;
  paths?: string[];
  body: string;
  files: Attachment[];
  images: Picture[];
  workflow: number | null;
};
export const empty = (): Draft => ({
  body: "",
  files: [],
  images: [],
  workflow: null,
});
export const labels: Record<string, string> = {
  running: "进行中",
  done: "已完成",
  stopped: "已停止",
  failed: "失败",
};
export const repeats: Record<string, string> = {
  once: "单次",
  daily: "每天",
  weekdays: "工作日",
  weekly: "每周",
  interval: "间隔",
};
export const when = (t: number) =>
  new Date(t).toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
export const workflows = [
  "生成文档",
  "整理纪要",
  "提炼摘要",
  "起草周报",
  "生成幻灯片",
  "Word 文档",
  "Excel 表格",
  "PDF 文档",
  "CSV 表格",
];
export const formats = [
  "md",
  "md",
  "md",
  "md",
  "pptx",
  "docx",
  "xlsx",
  "pdf",
  "csv",
];
export const examples = [
  "根据以下材料整理一份结构清晰的工作文档。",
  "产品周会\n讨论了新版首页、试用反馈和上线节奏。\n决定先向 20 位种子用户开放新版首页。\n林悦负责周三前更新引导文案。\n陈晨负责周五前汇总试用反馈。\n待确认正式上线日期。",
  "新用户访谈小结\n本轮访谈覆盖 8 位试用用户。\n5 位用户提到首次配置时间过长。\n3 位用户希望能复用已有模板。\n当前样本来自同一行业，需补充其他行业的访谈。",
  "本周完成新版首页方案和内部评审。\n已整理 8 条用户反馈，其中 3 条进入设计排期。\n风险：埋点口径仍待数据团队确认。\n下周计划完成试用入口、补充引导文案并安排走查。",
  "面向采购团队负责人介绍采购智能体。用 6 页说明采购痛点、需求归类、比价与审批、人工复核和试点计划。",
];
export const presets = [
  ["OpenAI", "responses", "https://api.openai.com/v1"],
  ["DeepSeek", "chat", "https://api.deepseek.com"],
  [
    "通义千问 · 百炼",
    "chat",
    "https://dashscope.aliyuncs.com/compatible-mode/v1",
  ],
  ["Kimi · 月之暗面", "chat", "https://api.moonshot.cn/v1"],
  ["混元 · 腾讯云", "chat", "https://tokenhub.tencentmaas.com/v1"],
  ["智谱 GLM", "chat", "https://open.bigmodel.cn/api/paas/v4"],
  ["豆包 · 火山方舟", "chat", "https://ark.cn-beijing.volces.com/api/v3"],
  ["MiniMax", "chat", "https://api.minimax.cn/v1"],
  ["硅基流动", "chat", "https://api.siliconflow.cn/v1"],
  ["Anthropic Claude", "claude", "https://api.anthropic.com/v1"],
  [
    "Google Gemini",
    "gemini",
    "https://generativelanguage.googleapis.com/v1beta",
  ],
  ["OpenRouter", "chat", "https://openrouter.ai/api/v1"],
  ["Grok · xAI", "chat", "https://api.x.ai/v1"],
  ["Mistral", "chat", "https://api.mistral.ai/v1"],
  ["Ollama", "chat", "http://localhost:11434/v1"],
  ["LM Studio", "chat", "http://localhost:1234/v1"],
  ["自定义 API", "chat", ""],
];
export const docsAccept = ".txt,.md,.docx,.xlsx,.pptx,.csv,.tsv,.pdf";
export async function readFile(f: File): Promise<Attachment> {
  const ext = f.name.split(".").at(-1)?.toLowerCase();
  if (!ext || !docsAccept.split(",").includes("." + ext))
    throw Error("请选择 Word、Excel、PPT、PDF、TXT、MD、TSV 或 CSV 文件");
  const large = ["docx", "xlsx", "pptx", "pdf"].includes(ext);
  if (f.size > (large ? 32 * 1024 * 1024 : 96 * 1024))
    throw Error(f.name + " 超过 " + (large ? "32 MB" : "96 KB"));
  const data = await f.arrayBuffer();
  let text = "";
  if (ext === "xlsx") {
    text = sheetText(await readSheets(data));
  } else if (ext === "pptx") {
    text = (await slideText(data)).join("\n\n");
  } else if (ext === "docx") {
    const mammoth = await import("mammoth");
    text = (await mammoth.extractRawText({ arrayBuffer: data })).value;
  } else if (ext === "pdf") {
    const { extractText } = await import("unpdf");
    const result = await extractText(new Uint8Array(data));
    text = result.text
      .map((page, i) => "【第 " + (i + 1) + " 页】\n" + page)
      .join("\n");
    if (!result.text.join("").trim())
      throw Error("未找到 PDF 文字层，请先识别扫描件");
  } else text = new TextDecoder("utf-8", { fatal: true }).decode(data);
  if (!text.trim() || [...text].length > 96000)
    throw Error(f.name + " 的正文为空或超过 96,000 字");
  return { name: f.name, text };
}
export async function picture(f: File): Promise<Picture> {
  if (!["image/png", "image/jpeg"].includes(f.type) || f.size > 3 * 1024 * 1024)
    throw Error("请使用不超过 3 MB 的 PNG 或 JPEG 图片");
  const data = await new Promise<string>((ok, fail) => {
    const reader = new FileReader();
    reader.onload = () => ok(String(reader.result).split(",")[1]);
    reader.onerror = () => fail(Error("图片读取失败"));
    reader.readAsDataURL(f);
  });
  return { name: f.name || "截图.png", mediaType: f.type, data };
}
export async function copy(body: string) {
  try {
    await navigator.clipboard.writeText(body);
  } catch {
    const node = document.createElement("textarea");
    node.value = body;
    document.body.appendChild(node);
    node.select();
    const ok = document.execCommand("copy");
    node.remove();
    if (!ok) throw Error("无法访问剪贴板");
  }
}

export async function slideText(data: ArrayBuffer) {
  const { default: Zip } = await import("jszip");
  const zip = await Zip.loadAsync(data);
  const slides = Object.keys(zip.files)
    .filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  if (slides.length > 500) throw Error("演示文稿超过 500 页，请拆分后读取");
  const pages: string[] = [];
  let total = 0;
  for (const k of slides) {
    const raw = await zip.file(k)!.async("string");
    total += raw.length;
    if (total > 40000000 || /<!DOCTYPE/i.test(raw))
      throw Error("演示文稿内容过大或包含不支持的 XML 格式");
    const xml = new DOMParser().parseFromString(raw, "application/xml");
    const lines = Array.from(xml.getElementsByTagNameNS("*", "p"))
      .map((p) =>
        Array.from(p.getElementsByTagNameNS("*", "t"))
          .map((n) => n.textContent)
          .join(""),
      )
      .filter(Boolean);
    if (lines.length) pages.push("## " + lines.join("\n"));
  }
  return pages;
}
