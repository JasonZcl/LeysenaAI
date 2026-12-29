import { uiText } from "./language.ts";
export type UsageWindow = {
  minutes?: number;
  label?: string;
  used: number;
  reset?: number;
};
export type Reading = {
  plan: string;
  price: string;
  balance?: string;
  resetCredits?: number;
  windows: UsageWindow[];
  at: number;
};
const marker =
  /^(?:resets?\b(?:\s+(?:time|in|at|on)\b)?|重置(?:时间|倒计时|于)?|将在|于)\s*[:：]?\s*/i;
const ending = /(?:后重置|重置)$/;
const duration =
  /^(?:(\d{1,2})\s*(?:days?|d|天)\s*)?(?:(\d{1,3})\s*(?:hours?|hrs?|h|小时)\s*)?(?:(\d{1,4})\s*(?:minutes?|mins?|m|分钟|分)\s*)?(?:(\d{1,4})\s*(?:seconds?|secs?|s|秒))?\s*后?$/i;
const months =
  "january february march april may june july august september october november december".split(
    " ",
  );
function resetTime(raw: string, minutes: number, now: number) {
  if (!marker.test(raw) && !ending.test(raw)) return;
  const s = raw
    .replace(marker, "")
    .replace(ending, "")
    .replace(/[（(]本地时间[）)]/, "")
    .trim();
  const span = duration.exec(s);
  if (span) {
    const seconds = span
      .slice(1)
      .reduce((sum, v, i) => sum + Number(v || 0) * [86400, 3600, 60, 1][i], 0);
    return seconds > 0 && seconds <= minutes * 60
      ? now + seconds * 1000
      : undefined;
  }
  // A time with no date cannot identify the day of reset.
  const numeric =
    /^(\d{4})[-/年](\d\d?)[-/月](\d\d?)日?\s+(\d\d?):(\d\d)(?::(\d\d))?$/.exec(
      s,
    );
  const named =
    /^([a-z]+) (\d\d?), (\d{4}),? (?:at )?(\d\d?):(\d\d)(?: ([ap]m))?$/i.exec(
      s,
    );
  if (!numeric && !named) return;
  const n = (numeric || named)!;
  const year = +n[numeric ? 1 : 3],
    day = +n[numeric ? 3 : 2],
    month = numeric
      ? +n[2] - 1
      : months.findIndex((m) =>
          [m, m.slice(0, 3)].includes(n[1].toLowerCase()),
        );
  let h = +n[4];
  const min = +n[5],
    sec = numeric ? +(n[6] || 0) : 0;
  if (named && n[6]) {
    if (h > 12 || h === 0) return;
    h = (h % 12) + (n[6].toLowerCase() === "pm" ? 12 : 0);
  }
  if (year < 100 || year >= 9999) return;
  const d = new Date(year, month, day, h, min, sec);
  if (
    d.getFullYear() !== year ||
    d.getMonth() !== month ||
    d.getDate() !== day ||
    d.getHours() !== h ||
    d.getMinutes() !== min ||
    d.getSeconds() !== sec
  )
    return;
  const overlap =
    new Date(+d + 86400000).getTimezoneOffset() - d.getTimezoneOffset();
  if (
    overlap > 0 &&
    new Date(+d + overlap * 60000).getHours() === h &&
    new Date(+d + overlap * 60000).getMinutes() === min
  )
    return;
  return d.getTime();
}
const other =
  /^(?:app(?:lication)?s? (?:weekly )?(?:limits?|usage|caps?)|connected apps|limits for apps|credits?\b|code reviews?\b|additional usage|recent plan usage|(?:各个?|每个|第三方)?应用(?:程序)?(?:的)?(?:每周|周)?(?:限制|限额|上限|用量|额度)|已连接的应用|点数|积分|余额|额外用量|代码审查|最近的?套餐用量)/i;
const planSection =
  /^(?:(?:your |chatgpt |plan |subscription )?(?:usage limits?|plan usage|rate limits?)|plan limits?|(?:会员|套餐|订阅|ChatGPT)\s*(?:用量|额度|限额)(?:上限|限制)?)$/i;
const current = /^(?:当前套餐|当前方案|(?:your )?current plan)\s*[:：]?$/i;
const tier =
  /^(?:ChatGPT )?(?:Pro(?: Lite| \d{1,4})?|Plus|Go|Free|Business|Enterprise|Edu|Team)$/i;
const price =
  /^(?:每月\s*(?:US\$|[$€£¥￥])\s*\d{1,6}(?:[.,]\d{1,2})?|(?:US\$|[$€£¥￥])\s*\d{1,6}(?:[.,]\d{1,2})?\s*(?:\/|per)\s*(?:mo(?:nth)?|月))$/i;
const credit =
  /^(?:(?:可用|剩余)?(?:额度|点数|积分)(?:余额)?|(?:remaining |available )?credits?(?: remaining| balance)?)\s*[:：]?\s*(\d{1,12}(?:\.\d{1,6})?)$/i;
const resetCredit =
  /^(?:(?:可用|可|剩余)(?:额度)?重置次数|(?:available |remaining )(?:rate[- ]limit )?reset credits?)\s*[:：]?\s*(\d{1,5})\s*次?$/i;
const header =
  /^(?:(?:ChatGPT|Codex)\s+)?(?:(5[\s‐‑–-]*(?:hours?|hrs?|h|小时))|7[\s‐‑–-]*(?:days?|d|天)|weekly\b|每周|本周)\s*(?:(?:usage\s+)?limits?|(?:使用量|使用|用量)?(?:上限|限制|限额|额度)|使用量|用量)?[\s:：·,，]*(.*)$/i;
const reading =
  /(used\b|已使用|已用|已消耗|remaining\b|left\b|剩余|还剩)\s*[:：]?\s*(\d{1,3}(?:\.\d{1,4})?)\s*%|(\d{1,3}(?:\.\d{1,4})?)\s*%\s*(used\b|已使用|已用|已消耗|remaining\b|left\b|剩余|还剩)/i;
const resetLabel = (s: string) => marker.test(s) || ending.test(s);
export function parseUsage(
  input: string,
  at = Date.now(),
  expected = "",
): Reading | null {
  if (!input.trim() || input.length > 65536) return null;
  if (
    expected &&
    input
      .split(/\s+/)
      .filter((x) => x.includes("@"))
      .some((s) => {
        const email = /[\w.+-]{1,128}@[\w.-]{1,253}\.[a-z]{2,}/i.exec(s);
        return email && email[0].toLowerCase() !== expected.toLowerCase();
      })
  )
    throw Error(uiText("页面邮箱与绑定账号不符，请核对后重试"));
  const lines = input
    .replaceAll("％", "%")
    .split(/[\r\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (lines.length > 1024) return null;
  const result: Reading = { at, plan: "ChatGPT", price: "", windows: [] };
  let ignore = false,
    planUntil = -1;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i],
      next = lines[i + 1] || "",
      pair = line + " " + next;
    if (line.length > 512) continue;
    if (current.test(line) || planSection.test(line)) {
      ignore = false;
      planUntil = current.test(line) ? i + 6 : -1;
      continue;
    }
    if (ignore) continue;
    if (i <= planUntil && tier.test(line)) {
      result.plan = line;
      planUntil = -1;
      result.price =
        [next, next + " " + lines[i + 2]].find(
          (x) => x.length < 80 && price.test(x),
        ) || "";
      continue;
    }
    const source =
      /^额度来源\s*[:：]\s*你的\s*(.+?)\s*套餐$|^(?:(?:usage|limit) )?source:\s*your (.+) plan$/i.exec(
        line,
      );
    if (
      source &&
      result.plan === "ChatGPT" &&
      tier.test(source[1] || source[2])
    )
      result.plan = source[1] || source[2];
    const count =
      resetCredit.exec(line) || (next.length <= 12 && resetCredit.exec(pair));
    if (count) {
      if (result.resetCredits != null && result.resetCredits !== +count[1])
        return null;
      result.resetCredits = +count[1];
      continue;
    }
    const solo = credit.exec(line),
      balance = solo || (next.length <= 24 && credit.exec(pair));
    if (balance && !lines[i + (solo ? 1 : 2)]?.startsWith("%"))
      result.balance = balance[1];
    if (other.test(line)) {
      ignore = true;
      continue;
    }
    const label = header.exec(line);
    if (!label) continue;
    const minutes = label[1] ? 300 : 10080;
    let body = label[2],
      last = i;
    while (!reading.test(body) && last < i + 7 && last + 1 < lines.length) {
      const part = lines[last + 1];
      if (
        part.length > 100 ||
        (header.test(part) && !ending.test(part)) ||
        other.test(part) ||
        current.test(part) ||
        planSection.test(part)
      )
        break;
      body = (body + " " + part).trim();
      last++;
    }
    const m = reading.exec(body);
    if (!m) continue;
    const prefix = body.slice(0, m.index).replace(/[\s·,，|–]+$/, ""),
      tail = body.slice(m.index + m[0].length).replace(/^[\s·,，|–-]+/, "");
    if (prefix.includes("%") || tail.includes("%") || (prefix && tail))
      return null;
    if (
      (prefix && !resetTime(prefix, minutes, at)) ||
      (tail && !resetLabel(tail))
    )
      continue;
    const pct = Number(m[2] || m[3]);
    if (pct > 100) return null;
    const used = /remaining|left|剩余|还剩/i.test(m[1] || m[4])
      ? +(100 - pct).toFixed(4)
      : pct;
    i = last;
    let reset = prefix || tail;
    const after = lines[i + 1] || "";
    if (after.includes("%") && !header.test(after) && !other.test(after))
      return null;
    if (!reset && resetLabel(after) && after.length <= 120) reset = lines[++i];
    if (
      reset &&
      reset.replace(marker, "") === "" &&
      lines[i + 1]?.length <= 100 &&
      !lines[i + 1].includes("%") &&
      !header.test(lines[i + 1])
    )
      reset += " " + lines[++i];
    const win = { used, minutes, reset: resetTime(reset, minutes, at) };
    const prev = result.windows.find((x) => x.minutes === minutes);
    if (prev && (prev.used !== used || prev.reset !== win.reset)) return null;
    if (!prev) result.windows.push(win);
  }
  result.windows.sort((a, b) => a.minutes! - b.minutes!);
  return result.windows.length ? result : null;
}
