import { uiText } from "./language.ts";
export type UsageRow = {
  day: string;
  provider: string;
  profile: string;
  model: string;
  tool: string;
  calls: number;
  input: number | null;
  cached: number | null;
  output: number | null;
  tokens: number | null;
  reported: number;
  partial?: number;
  partialTokens?: number | null;
  toolCost?: number | null;
  feeOnly?: number;
  cost: number | null;
  priced: number;
};
export type UsagePeriod = "day" | "week" | "month";
export type UsageMetric = "calls" | "tokens" | "cost";

const localDate = (year: number, month: number, day = 1) => {
  const date = new Date(0);
  date.setFullYear(year, month, day);
  date.setHours(0, 0, 0, 0);
  return date;
};
const dateKey = (date: Date) =>
  String(date.getFullYear()).padStart(4, "0") +
  "-" +
  String(date.getMonth() + 1).padStart(2, "0") +
  "-" +
  String(date.getDate()).padStart(2, "0");

export function usageRange(month: string, annual = false) {
  if (!/^\d{4}-(?:0[1-9]|1[0-2])$/.test(month)) return { from: 0, to: 0 };
  const [year, n] = month.split("-").map(Number);
  if (!year) return { from: 0, to: 0 };
  return {
    from: +localDate(year, n - 1 - (annual ? 11 : 0)),
    to: +localDate(year, n),
  };
}

const emptyTotals = () => ({
  calls: 0,
  tokens: 0,
  cached: 0,
  cost: 0,
  reported: 0,
  partial: 0,
  toolCost: 0,
  feeOnly: 0,
  priced: 0,
  members: 0,
  unreported: 0,
  unknown: 0,
});
type Totals = ReturnType<typeof emptyTotals>;
export type UsagePoint = Totals & {
  start: string;
  end: string;
  label: string;
  value: number | null;
  incomplete: boolean;
};

function add(total: Totals, row: UsageRow) {
  const member = row.tool === "member";
  total.calls += row.calls;
  total.reported += row.reported;
  total.unreported += row.calls - row.reported;
  total.partial += row.partial ?? 0;
  total.tokens += (row.tokens ?? 0) + (row.partialTokens ?? 0);
  total.cached += row.cached ?? 0;
  total.members += member ? row.calls : 0;
  total.priced += member ? 0 : row.priced;
  total.unknown += member ? 0 : row.calls - row.priced;
  // cost already includes any known tool fees, even for unpriced requests.
  total.cost += member ? 0 : (row.cost ?? 0);
  total.toolCost += member ? 0 : (row.toolCost ?? 0);
  total.feeOnly += member ? 0 : (row.feeOnly ?? 0);
}

// Advance in local calendar days, never fixed 24-hour increments (DST).
export function usageTrend(
  rows: UsageRow[],
  month: string,
  period: UsagePeriod,
  metric: UsageMetric,
  scale = 1,
  now = Date.now(),
) {
  const { from, to } = usageRange(month, period === "month");
  const tomorrow = new Date(now);
  tomorrow.setHours(0, 0, 0, 0);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const end = Math.min(to, +tomorrow);
  const chart: UsagePoint[] = [];
  const days = new Map<string, UsagePoint>();
  const models: Record<string, number> = Object.create(null);
  const totals = emptyTotals();
  for (let start = new Date(from); +start < end;) {
    const next = new Date(start);
    if (period === "month") next.setMonth(next.getMonth() + 1);
    else
      next.setDate(
        next.getDate() +
          (period === "week" ? 7 - ((next.getDay() + 6) % 7) : 1),
      );
    if (+next > end) next.setTime(end);
    const last = new Date(next);
    last.setDate(last.getDate() - 1);
    const point: UsagePoint = {
      ...emptyTotals(),
      start: dateKey(start),
      end: dateKey(last),
      label:
        period === "month"
          ? dateKey(start).slice(0, 7)
          : period === "week" && +start !== +last
            ? uiText("{0}–{1} 日", start.getDate(), last.getDate())
            : `${start.getMonth() + 1}/${start.getDate()}`,
      value: 0,
      incomplete: false,
    };
    chart.push(point);
    for (
      const day = new Date(start);
      +day < +next;
      day.setDate(day.getDate() + 1)
    )
      days.set(dateKey(day), point);
    start = next;
  }
  for (const row of rows) {
    const point = days.get(row.day);
    if (!point) continue;
    add(point, row);
    add(totals, row);
    models[row.model] = (models[row.model] || 0) + row.calls;
  }
  for (const point of chart) {
    point.value =
      metric === "calls"
        ? point.calls
        : !point.calls
          ? 0
          : metric === "tokens"
            ? point.reported || point.partial
              ? point.tokens
              : null
            : point.priced || point.feeOnly
              ? point.cost * scale
              : null;
    point.incomplete =
      metric === "tokens"
        ? point.unreported > 0
        : metric === "cost"
          ? point.unknown > 0
          : false;
  }
  return {
    ...totals,
    chart,
    models,
    max: Math.max(0, ...chart.map((p) => p.value ?? 0)),
  };
}

export function usageDetail(point: UsagePoint, symbol: string, scale: number) {
  const date =
    point.start === point.end ? point.start : `${point.start} – ${point.end}`;
  if (!point.calls) return uiText("{0}\n暂无调用", date);
  const calls =
    uiText("调用 {0} 次", point.calls) +
    (point.members ? uiText(" · 会员 {0} 次", point.members) : "");
  const tokens =
    (point.reported || point.partial
      ? `${point.unreported ? uiText("已上报 ") : ""}Token ${point.tokens.toLocaleString()}`
      : uiText("Token 未返回")) +
    (point.unreported ? uiText(" · {0} 次未完整返回", point.unreported) : "") +
    (point.partial ? uiText("（其中 {0} 次部分返回）", point.partial) : "");
  const cost =
    point.members === point.calls
      ? uiText("会员调用不计入 API 费用")
      : (point.priced || point.feeOnly
          ? uiText(
              "API 预估费用 {0}{1}",
              symbol,
              (point.cost * scale).toFixed(5),
            )
          : uiText("API 费用未估价")) +
        (point.toolCost
          ? uiText(
              " · 含工具费 {0}{1}",
              symbol,
              (point.toolCost * scale).toFixed(5),
            )
          : "") +
        (point.feeOnly ? uiText(" · {0} 次仅计工具费", point.feeOnly) : "") +
        (point.unknown > point.feeOnly
          ? uiText(" · {0} 次未估价", point.unknown - point.feeOnly)
          : "");
  return `${date}\n${calls}\n${tokens}\n${cost}`;
}
