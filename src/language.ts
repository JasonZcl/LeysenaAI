import { english } from "./english.ts";
import { preference, savePreference } from "./preferences.ts";

export type Language = "zh-CN" | "en";
const listeners = new Set<() => void>();
const stored = preference("language");
let selected: Language =
  stored === "en" || stored === "zh-CN"
    ? stored
    : typeof document !== "undefined" &&
        import.meta.env?.MODE !== "smoke" &&
        navigator.language.toLowerCase().startsWith("en")
      ? "en"
      : "zh-CN";
export const language = () => selected;
export function watchLanguage(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
export function setLanguage(locale: Language) {
  selected = locale;
  savePreference("language", locale);
  if (typeof document !== "undefined") document.documentElement.lang = locale;
  for (const fn of listeners) fn();
}
if (typeof document !== "undefined") document.documentElement.lang = selected;

// Translate UI copy only. Data, messages, provider IDs and model prompts must not change.
export function tr(zh: string, en: string) {
  return selected === "en" ? en : zh;
}

export function uiText(label: string, ...values: unknown[]) {
  const template =
    selected === "en" && Object.hasOwn(english, label) ? english[label] : label;
  return values.length
    ? template.replace(/\{(\d+)\}/g, (match, index) =>
        Number(index) < values.length ? String(values[Number(index)]) : match,
      )
    : template;
}
