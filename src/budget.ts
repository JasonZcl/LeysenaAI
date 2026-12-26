import { useState, useEffect } from "react";
import { api, type Profile } from "./core";
import { usageRange as range, type UsageRow as Row } from "./usage";

export type Currency = { unit: string; rate: number };
export type Budget = number | { amount: number; unit: string };
export const providerKey = (label: string) =>
  (
    ({
      openai: "api.openai.com",
      deepseek: "api.deepseek.com",
      anthropic: "api.anthropic.com",
      claude: "api.anthropic.com",
      gemini: "generativelanguage.googleapis.com",
      google: "generativelanguage.googleapis.com",
      kimi: "api.moonshot.cn",
      openrouter: "openrouter.ai",
      qwen: "dashscope.aliyuncs.com",
      glm: "open.bigmodel.cn",
      minimax: "api.minimax.cn",
      siliconflow: "api.siliconflow.cn",
      xai: "api.x.ai",
      mistral: "api.mistral.ai",
      doubao: "ark.cn-beijing.volces.com",
      hunyuan: "tokenhub.tencentmaas.com",
    }) as Record<string, string>
  )[label.toLowerCase()] || label;
export const dollars = (v: Budget, rate: number) =>
  typeof v === "number" ? v : v.amount / (v.unit === "CNY" ? rate : 1);
export const month = (d = new Date()) =>
  d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0");
const get = <T>(id: string) => api<T>("pref", { id });
export const blank = { unit: "USD", rate: 7 };
export function useBudget(tick: number, p?: Profile) {
  const [notice, set] = useState("");
  useEffect(() => {
    let ok = true;
    set("");
    void get<Record<string, Budget>>("budgets").then(async (budgets) => {
      if (!budgets || !ok) return;
      const rows = await api<Row[]>("ledger", range(month()));
      const host = p ? new URL(p.url).hostname : "";
      const messages: string[] = [];
      const rate = (await get<Currency>("currency"))?.rate || blank.rate;
      for (const [raw, value] of Object.entries(budgets)) {
        const key = providerKey(raw),
          budget = dollars(value, rate);
        if (!budget || !(key === "all" || key === host || key === p?.id))
          continue;
        const total = rows
          .filter(
            (x) =>
              key === "all" ||
              providerKey(x.provider) === key ||
              x.profile === key,
          )
          .reduce((s, x) => s + (x.cost || 0), 0);
        if (total >= budget * 0.8)
          messages.push(
            (key === "all" ? "本月" : key === p?.id ? "当前连接" : "服务商") +
              "预算已用 " +
              Math.floor((total / budget) * 100) +
              "%",
          );
      }
      if (ok) set(messages.join(" · "));
    });
    return () => {
      ok = false;
    };
  }, [p?.id, tick]);
  return notice;
}
