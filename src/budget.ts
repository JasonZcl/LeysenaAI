import { uiText } from "./language.ts";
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
export function providerHost(url?: string): string {
  if (!url) return "";
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}
export function useBudget(tick: number, p?: Profile) {
  const [notice, set] = useState("");
  const id = p?.id;
  const host = providerHost(p?.url);
  const currentMonth = month();
  useEffect(() => {
    let active = true;
    set("");
    async function loadBudget() {
      try {
        const budgets = await get<Record<string, Budget> | null>("budgets");
        if (!active || !budgets) return;
        const relevant = Object.entries(budgets)
          .map(([raw, value]) => ({ key: providerKey(raw), value }))
          .filter(({ key, value }) => {
            const amount = typeof value === "number" ? value : value?.amount;
            return (
              !!key &&
              (key === "all" || key === host || key === id) &&
              Number.isFinite(amount) &&
              amount > 0
            );
          });
        if (!relevant.length) return;
        const needsRate = relevant.some(
          ({ value }) => typeof value !== "number" && value.unit === "CNY",
        );
        const [rows, currency] = await Promise.all([
          api<Row[]>("ledger", range(currentMonth)),
          needsRate ? get<Currency | null>("currency") : null,
        ]);
        if (!active) return;
        const rate =
          currency && Number.isFinite(currency.rate) && currency.rate > 0
            ? currency.rate
            : blank.rate;
        const messages: string[] = [];
        for (const { key, value } of relevant) {
          const budget = dollars(value, rate);
          const total = rows.reduce((sum, row) => {
            if (
              row.tool === "member" ||
              row.cost == null ||
              !Number.isFinite(row.cost)
            )
              return sum;
            return key === "all" ||
              row.profile === key ||
              providerKey(row.provider) === key
              ? sum + row.cost
              : sum;
          }, 0);
          if (total >= budget * 0.8)
            messages.push(
              (key === "all"
                ? uiText("本月")
                : key === id
                  ? uiText("当前连接")
                  : uiText("服务商")) +
                uiText("预算已用 ") +
                Math.floor((total / budget) * 100) +
                "%",
            );
        }
        set(messages.join(" · "));
      } catch {
        if (active) set(uiText("预算提醒暂不可用"));
      }
    }
    void loadBudget();
    return () => {
      active = false;
    };
  }, [id, host, currentMonth, tick]);
  return notice;
}
