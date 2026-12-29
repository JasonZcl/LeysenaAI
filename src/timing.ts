import type { Draft, Job } from "./core.ts";
import { tr } from "./language.ts";
const days = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

// Parse the optional English clock in the scheduling form, leaving both
// the original message and any quoted task instructions untouched.
function englishTime(text: string) {
  const match =
    /(?<![:：])\b(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i.exec(text) ??
    /\bat\s+(\d{1,2}):(\d{2})\b/i.exec(text);
  if (!match) return;
  const [, hour, minute, period] = match;
  const invalid = period && (Number(hour) < 1 || Number(hour) > 12);
  const adjusted = invalid
    ? "24"
    : period
      ? String((Number(hour) % 12) + (period.toLowerCase() === "pm" ? 12 : 0))
      : hour;
  return [match[0], "", adjusted, ":", minute || "00"];
}
function number(raw: string) {
  if (!raw) return 0;
  if (/^\d+$/.test(raw)) return Number(raw);
  const digits = "零一二三四五六七八九";
  raw = raw.replace("两", "二").replaceAll("〇", "零");
  if (raw.includes("十")) {
    if (!/^[一二三四五六七八九]?十[一二三四五六七八九]?$/.test(raw)) return -1;
    const [a, b] = raw.split("十");
    return (a ? digits.indexOf(a) : 1) * 10 + (b ? digits.indexOf(b) : 0);
  }
  return raw.length === 2 && raw.startsWith("零")
    ? digits.indexOf(raw[1])
    : digits.indexOf(raw);
}
export function scheduleDraft(
  d: Draft,
  model: string,
  chat: string,
  now = new Date(),
): Job {
  const b = d.body.trim();

  const interval = b.match(
    /(?:每\s*(?:隔)?|\bevery\b)\s*(\d+|[一二三四五六七八九十两]+)\s*(分钟|小时|(?:min(?:ute)?s?|h(?:ou)?rs?|h)\b)/i,
  );
  const weekdays = b.match(
    /每?个?工作日|每?\s*(?:周|星期)一\s*(?:到|至|[-~–—～])\s*(?:周|星期)?五|\b(?:every\s+)?weekdays?\b/i,
  );
  const enDay = b.match(
    /\b(every|next|this|weekly\s+on)\s+(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)\b/i,
  );
  const week =
    !weekdays &&
    (b.match(/(每|下|本)?(?:周|星期)([一二三四五六日天])/) ??
      (enDay && [
        enDay[0],
        /^this$/i.test(enDay[1])
          ? "本"
          : /^next$/i.test(enDay[1])
            ? "下"
            : "每",
        "一二三四五六日"[days.indexOf(enDay[2].slice(0, 3).toLowerCase())],
      ]));
  const daily = b.match(/每天|每日|\b(?:daily|every\s+day)\b/i);
  const date = b.match(/(\d{4})[-年/](\d{1,2})[-月/](\d{1,2})日?/);
  const relative = b.match(
    /今天|今晚|今早|明天|明晚|明早|后天|\b(?:the day after tomorrow|today|tomorrow)\b/i,
  );
  const repeat = interval
    ? "interval"
    : weekdays
      ? "weekdays"
      : /每\s*(?:周|星期)/.test(b) || (week && week[1] === "每")
        ? "weekly"
        : daily
          ? "daily"
          : "once";
  const minutes = interval
    ? number(interval[1]) * (/^(?:小时|h)/i.test(interval[2]) ? 60 : 1)
    : 5;
  let prompt = b.replace(
    /^(?:请|帮我|给我|请帮我)?(?:创建|新建|新增|添加|设置|安排)?(?:一个)?(?:定时任务|定时提醒)?[：:,，\s]*/,
    "",
  );
  for (const part of [interval, weekdays, week, daily, date, relative])
    if (part) prompt = prompt.replace(part[0], "");
  const clock =
    englishTime(prompt) ??
    prompt.match(
      /(凌晨|上午|下午|晚上|早上|中午|傍晚)?\s*(\d+|[零〇一二三四五六七八九十两]+)\s*(点|时|:|：)\s*(半|\d+|[零〇一二三四五六七八九十两]+)?分?/,
    );
  const t = new Date(now);
  let valid = !!clock && (repeat !== "weekly" || !!week);
  if (clock) {
    let hr = number(clock[2]);
    const min = clock[4] === "半" ? 30 : number(clock[4] || "");
    const period = clock[1] || relative?.[0] || "";
    if (
      hr < 0 ||
      hr > 23 ||
      min < 0 ||
      min > 59 ||
      (/[:：]/.test(clock[3]) && !/^\d{2}$/.test(clock[4] || ""))
    )
      valid = false;
    if (
      (/下午|晚上|傍晚|今晚|明晚/.test(period) ||
        (period === "中午" && hr <= 2)) &&
      hr >= 1 &&
      hr < 12
    )
      hr += 12;
    if (/凌晨|早上|上午/.test(period) && hr === 12) hr = 0;
    if (date) {
      t.setFullYear(+date[1], +date[2] - 1, +date[3]);
      valid =
        valid && t.getMonth() === +date[2] - 1 && t.getDate() === +date[3];
    } else if (relative)
      t.setDate(
        t.getDate() +
          (/后天|after tomorrow/i.test(relative[0])
            ? 2
            : /^(?:明|tomorrow)/i.test(relative[0])
              ? 1
              : 0),
      );
    t.setHours(hr, min, 0, 0);
    if (t.getHours() !== hr) valid = false;
    if (week) {
      const day = "一二三四五六日".indexOf(week[2].replace("天", "日"));
      const delta = day - ((t.getDay() + 6) % 7);
      t.setDate(t.getDate() + delta + (week[1] === "下" ? 7 : 0));
      if (+t <= +now && week[1] !== "本") t.setDate(t.getDate() + 7);
    } else if (+t <= +now && !relative && !date) t.setDate(t.getDate() + 1);
    if (weekdays)
      while ([6, 0].includes(t.getDay())) t.setDate(t.getDate() + 1);
    prompt = prompt.replace(clock[0], "");
  }
  prompt = prompt.replace(/^[，,：:\s]+/, "");
  return {
    id: "",
    name:
      b.match(
        /(?:定时任务|任务名称?|名称|命名为|名为|叫做?)\s*(?:为|是|[：:])?\s*[「『“"]([^」』”"\r\n]{1,80})[」』”"]/,
      )?.[1] ||
      prompt.slice(0, 32) ||
      tr("定时任务", "Scheduled task"),
    at: interval
      ? minutes >= 1 && minutes <= 525600
        ? +now + minutes * 60000
        : 0
      : valid && +t > +now
        ? +t
        : 0,
    prompt,
    profile: model,
    repeat,
    minutes,
    delivery: chat,
    workflow: d.workflow ?? null,
    docs: JSON.stringify(d.files.map((f) => f.id).filter(Boolean)),
    tool: d.tool === "search" ? "search" : "",
    enabled: 1,
    last_chat: "",
  };
}
