import { usageTrend, type UsageRow } from "./usage.ts";

export type UsageWindow = {
  label: string;
  usedPercent?: number;
  remaining?: string;
  maximum?: string;
  resetAt?: number | null;
  observedAt?: number;
  kind: "quota" | "rate";
  stale?: boolean;
};
export type ConnectionUsage = {
  kind: "member" | "api" | "gateway" | "client" | "local";
  sourceLabel: string;
  plan?: string;
  observedAt: number;
  windows: UsageWindow[];
  balances: { label: string; value: number; unit?: string }[];
  status: "ready" | "partial" | "unavailable";
  resetCredits?: number;
  note?: string;
};

export function remainingPercent(window: UsageWindow, now: number) {
  const used = window.usedPercent;
  if (
    window.stale ||
    typeof used !== "number" ||
    !Number.isFinite(used) ||
    used < 0 ||
    used > 100 ||
    (window.resetAt != null &&
      (!Number.isFinite(window.resetAt) || window.resetAt <= now)) ||
    (window.observedAt != null &&
      (!Number.isFinite(window.observedAt) ||
        window.observedAt > now + 60_000)) ||
    (!window.resetAt &&
      (!window.observedAt || now - window.observedAt > 15 * 60_000))
  )
    return null;
  return +(100 - used).toFixed(1);
}

export function ringSnapshot(value: ConnectionUsage | undefined, now: number) {
  if (!value || value.status === "unavailable") return null;
  const known = value.windows.flatMap((window) => {
    const percent = remainingPercent(window, now);
    return percent == null ? [] : [{ percent, kind: window.kind }];
  });
  // A subscription quota and an API rate limit describe different resources.
  const quota = known.filter((window) => window.kind === "quota");
  const windows = quota.length
    ? quota
    : known.filter((window) => window.kind === "rate");
  if (!windows.length) return null;
  return {
    percent: Math.min(...windows.map((window) => window.percent)),
    kind: windows[0].kind,
  };
}

export function localSummary(
  rows: UsageRow[],
  profile: string,
  month: string,
  now: number,
) {
  const totals = usageTrend(
    rows.filter((row) => row.profile === profile),
    month,
    "day",
    "calls",
    1,
    now,
  );
  return {
    calls: totals.calls,
    tokens:
      totals.calls && !totals.reported && !totals.partial
        ? null
        : totals.tokens,
    unreported: totals.unreported,
    members: totals.members,
    apiCalls: totals.calls - totals.members,
    cost: !totals.calls
      ? 0
      : totals.priced || totals.feeOnly
        ? totals.cost
        : null,
    unpriced: totals.unknown - totals.feeOnly,
    feeOnly: totals.feeOnly,
    toolCost: totals.toolCost,
  };
}
