import { uiText } from "./language.ts";
import type { Profile } from "./core";
import directory from "../src-tauri/tool-providers.json" with { type: "json" };

type Service = Pick<
  Profile,
  "id" | "url" | "protocol" | "model" | "member" | "memberToolsOnly"
>;
type Routes = Record<string, { id: string; model: string }>;

// Address recognition only selects a serializer. Keep the user's exact
// destination, particularly for regional and workspace credentials.
export function toolVendor(url: string): string {
  const base = url.replace(/\/+$/, "");
  for (const [vendor, addresses] of Object.entries(directory.endpoints)) {
    if (addresses.includes(base)) return vendor;
  }
  const match =
    /^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.([a-z0-9-]+)\.maas\.aliyuncs\.com\/compatible-mode\/v1$/.exec(
      base,
    );
  return match && directory.qwenRegions.includes(match[1]) ? "qwen" : "";
}

export const usesRetrieval = (p: Service) =>
  p.protocol === "chat" && toolVendor(p.url) === "kimi";

export function nativeCompute(p: Service) {
  const vendor = toolVendor(p.url);
  if (
    p.member ||
    p.memberToolsOnly ||
    ["deepseek", "minimax", "kimi"].includes(vendor)
  )
    return false;
  if (vendor === "qwen" && p.model.startsWith("qwen3.8-omni-flash"))
    return false;
  return (
    ["responses", "gemini", "claude"].includes(p.protocol) ||
    (p.protocol === "chat" && directory.chatCompute.includes(vendor))
  );
}

export function splitAuto(p: Service, tools: Routes) {
  const fixed = (key: string) => !!(tools[key]?.id || tools[key]?.model);
  return (
    !fixed("auto") && (!nativeCompute(p) || fixed("compute") || fixed("search"))
  );
}

// A subscription can search within its own turn. It cannot serve as a
// secondary API or supply the first stage of a search + calculation.
export function toolRestriction(
  p: Service,
  tool: string,
  primary?: Service,
  combined = false,
) {
  if (!["search", "compute", "auto", "image", "voice"].includes(tool))
    return "";
  const vendor = toolVendor(p.url);
  if (p.protocol === "acp")
    return uiText("客户端账号不能直接提供远程工具，请另选 API 连接");
  if (
    (p.member || p.memberToolsOnly) &&
    !(
      tool === "search" &&
      !combined &&
      primary?.id === p.id &&
      primary.model === p.model
    )
  )
    return uiText("会员仅支持当前连接单独搜索，请另选 API 连接");
  if (tool === "voice" && vendor !== "openai")
    return uiText("实时语音需要 OpenAI 官方 API");
  if (
    tool === "image" &&
    vendor &&
    !Object.hasOwn(directory.imageModels, vendor)
  )
    return uiText("此连接没有直接绘图接口，请另选绘图 API");
  if ((tool === "compute" || tool === "auto") && !nativeCompute(p)) {
    return tool === "compute"
      ? uiText("此连接或型号不支持云端计算，请在工具与权限中绑定数据分析 API")
      : uiText(
          "此连接不能同时声明搜索和计算，请将智能工具设为跟随聊天并分别绑定所需服务",
        );
  }
  return "";
}

export function referenceRestriction(p: Service, count: number) {
  if (count > 4) return uiText("单轮最多使用四张参考图");
  const all: Record<
    string,
    Record<string, { min: number; max: number }>
  > = directory.imageRules;
  const rules = all[toolVendor(p.url)];
  const rule = rules?.[p.model] ?? rules?.["*"];
  if (!rule) return "";
  if (count < rule.min)
    return p.model + uiText(" 至少需要 ") + rule.min + uiText(" 张参考图");
  if (count > rule.max)
    return rule.max
      ? p.model + uiText(" 最多接受 ") + rule.max + uiText(" 张参考图")
      : p.model + uiText(" 仅支持文生图，请为编辑另选绘图服务或型号");
  return "";
}

// Use the same precedence as the scheduler. An explicit service can
// inherit a saved tool model only when the connection also matches.
export function plannedSearchRestriction(
  main: Service | undefined,
  target: Service | undefined,
  job: { fixedModel?: string; service?: string; service_model?: string },
  settings: { searchService?: string; searchModel?: string },
) {
  if (!main || !target) return uiText("请重新选择计划的模型和搜索连接");
  if (main.protocol === "acp")
    return uiText("客户端账号不支持定时任务，请选择其他主连接");
  const model = job.fixedModel?.trim() || main.model;
  const route =
    !job.service || job.service === settings.searchService
      ? settings.searchModel?.trim()
      : "";
  const search =
    job.service_model?.trim() ||
    route ||
    (main.id === target.id ? model : target.model);
  return toolRestriction({ ...target, model: search }, "search", {
    ...main,
    model,
  });
}

export function initialImage(p: Service, editing: boolean) {
  const vendor = toolVendor(p.url);
  if (vendor === "siliconflow") {
    if (editing) {
      return /-edit|kolors|sensenova|z-image.*edit/i.test(p.model)
        ? p.model
        : "Qwen/Qwen-Image-Edit-2509";
    }
    if (/-edit/i.test(p.model)) return directory.imageModels.siliconflow;
  }
  if (/image|seedream|kolors|sensenova/i.test(p.model)) return p.model;
  if (p.protocol === "gemini") return directory.imageModels.gemini;
  return (directory.imageModels as Record<string, string>)[vendor] || p.model;
}

// Choosing a service and choosing its tool model are separate steps. A
// restriction on the default model must not disable an entire connection.
export function toolBindingOption(p: Service, tool: string, override = "") {
  const model = override.trim() || p.model;
  const reason = toolRestriction({ ...p, model }, tool);
  if (!reason) return { disabled: false, reason: "", model };
  const disabled = !!toolRestriction({ ...p, model: "" }, tool);
  return {
    disabled,
    reason: disabled ? reason : uiText("请填写支持云端计算的模型 ID"),
    model,
  };
}
