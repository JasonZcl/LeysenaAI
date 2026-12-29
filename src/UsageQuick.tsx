import { feedback } from "./native-feedback";
import { uiText } from "./language";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
} from "react";
import { createPortal } from "react-dom";
import { ChevronRight, RefreshCw } from "lucide-react";
import { api, type Profile } from "./core";
import { connectionLabel } from "./providers";
import { usageRange, type UsageRow } from "./usage";
import {
  localSummary,
  remainingPercent,
  ringSnapshot,
  type ConnectionUsage,
} from "./usage-summary";
import { createUsageCache, usageIdentity } from "./usage-cache";
import "./usage-quick.css";

type Props = {
  profile?: Profile;
  tick: number;
  onManage: () => void;
  onConnect: () => void;
};
const usageCache = createUsageCache({
  remote: (profile) =>
    api<ConnectionUsage>("connectionUsage", { id: profile.id }),
  local: async (profile, month) => {
    const [rows, preference] = await Promise.allSettled([
      api<UsageRow[]>("ledger", usageRange(month)),
      api<{ unit?: string; rate?: number } | null>("pref", { id: "currency" }),
    ]);
    if (rows.status !== "fulfilled") throw Error("local usage unavailable");
    const currency =
      preference.status === "fulfilled" ? preference.value : null;
    const cny =
      currency?.unit === "CNY" &&
      typeof currency.rate === "number" &&
      Number.isFinite(currency.rate) &&
      currency.rate > 0;
    return {
      ...localSummary(rows.value, profile.id, month, Date.now()),
      unit: cny ? "CNY" : "USD",
      scale: cny ? currency!.rate! : 1,
    };
  },
});
// Keep disconnected entries invalidatable as well as the visible sidebar entry.
window.addEventListener("connection-config-changed", (event) =>
  usageCache.invalidate((event as CustomEvent<{ id?: string }>).detail?.id),
);
window.addEventListener("connection-usage-changed", (event) =>
  usageCache.changed((event as CustomEvent<{ id?: string }>).detail?.id),
);
const emptyUsage = {
  snapshot: undefined as ConnectionUsage | undefined,
  local: undefined as ReturnType<typeof usageCache.get>["state"]["local"],
  remoteError: "",
  localError: false,
  loading: false,
};
const monthKey = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
const number = (value: number) =>
  value.toLocaleString(undefined, { maximumSignificantDigits: 8 });
const dateTime = (at: number) =>
  new Date(at).toLocaleString(undefined, {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

export function UsageQuick(props: Props) {
  const profile = props.profile;
  const key = profile ? usageIdentity(profile) : "none";
  return <ConnectionUsageQuick key={key} {...props} />;
}

function ConnectionUsageQuick({ profile, tick, onManage, onConnect }: Props) {
  const [open, setOpen] = useState(false);
  const entry = profile ? usageCache.get(profile) : undefined;
  const { snapshot, local, remoteError, localError, loading } =
    useSyncExternalStore(
      (notify) => {
        entry?.listeners.add(notify);
        return () => {
          entry?.listeners.delete(notify);
        };
      },
      () => entry?.state || emptyUsage,
    );
  const [now, setNow] = useState(Date.now);
  const [position, setPosition] = useState<CSSProperties>({
    visibility: "hidden",
  });
  const trigger = useRef<HTMLButtonElement>(null),
    panel = useRef<HTMLDivElement>(null);
  const month = monthKey(new Date(now));

  useEffect(() => {
    const timer = window.setInterval(
      () => setNow(Date.now()),
      open ? 1000 : 15_000,
    );
    return () => window.clearInterval(timer);
  }, [open]);

  function read(force = false) {
    if (!entry) return;
    void usageCache.remote(entry, force);
    void usageCache.local(entry, tick, month, force);
  }
  // The compact ring is useful before the card is opened. Keep its read-only
  // data warm, while all callers share the same in-flight request and snapshot.
  useEffect(() => {
    if (!entry) return;
    void usageCache.remote(entry);
    const refresh = () => {
      if (document.visibilityState !== "hidden") void usageCache.remote(entry);
    };
    const timer = window.setInterval(refresh, 60_000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [entry]);
  useEffect(() => {
    if (entry) void usageCache.local(entry, tick, month);
  }, [entry, tick, month]);
  useEffect(() => {
    if (open) read();
  }, [open, entry]);
  function close(focus = false) {
    setOpen(false);
    if (focus) trigger.current?.focus();
  }
  useEffect(() => {
    if (open && !loading)
      panel.current
        ?.querySelector<HTMLElement>("button:not(:disabled)")
        ?.focus();
  }, [open, loading]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      const target = event.target as Node;
      if (
        !panel.current?.contains(target) &&
        !trigger.current?.contains(target)
      )
        close();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        close(true);
      }
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", escape, true);
    };
  }, [open]);
  useLayoutEffect(() => {
    if (!open || !panel.current || !trigger.current) return;
    const place = () => {
      if (!panel.current || !trigger.current) return;
      const anchor = trigger.current.getBoundingClientRect();
      const width = Math.min(304, window.innerWidth - 16);
      const height = panel.current.offsetHeight;
      const left = Math.max(
        8,
        Math.min(anchor.right - width, window.innerWidth - width - 8),
      );
      const top = Math.max(
        8,
        Math.min(
          anchor.top >= height + 16
            ? anchor.top - height - 8
            : anchor.bottom + 8,
          window.innerHeight - height - 8,
        ),
      );
      setPosition((previous) =>
        previous.left === left &&
        previous.top === top &&
        previous.width === width
          ? previous
          : { left, top, width },
      );
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(panel.current);
    observer.observe(trigger.current);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open]);

  const ring = ringSnapshot(snapshot, now);
  const source =
    feedback(snapshot?.sourceLabel || "") ||
    (profile ? connectionLabel(profile) : uiText("尚未连接"));
  const title = ring
    ? uiText(
        "用量概览 · 上次读取{0}剩余 {1}%",
        ring.kind === "quota" ? uiText("套餐额度") : uiText("API 限流"),
        ring.percent,
      )
    : loading
      ? uiText("正在读取用量…")
      : uiText("用量概览");
  const balances =
    snapshot?.balances.filter((balance) => Number.isFinite(balance.value)) ||
    [];
  const resetCredits = snapshot?.resetCredits;
  const showCredits =
    typeof resetCredits === "number" &&
    Number.isFinite(resetCredits) &&
    resetCredits >= 0;
  const windows = snapshot?.windows || [];
  const hasRemoteData = !!ring || balances.length > 0;
  const showConnection = !profile || !hasRemoteData || !!remoteError;
  const go = (action: () => void) => {
    close();
    action();
  };
  const cost =
    local?.cost == null
      ? uiText("未估价")
      : `${number(local.cost * local.scale)} ${local.unit}`;
  const memberSource =
    snapshot?.kind === "member" ||
    !!profile?.member ||
    profile?.protocol === "acp";
  const compactLocal =
    snapshot?.kind === "member" &&
    windows.some(
      (window) =>
        window.kind === "quota" && remainingPercent(window, now) != null,
    );

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="usageQuickTrigger"
        aria-label={uiText("用量概览")}
        title={title}
        aria-busy={loading}
        aria-expanded={open}
        data-remaining={ring?.percent ?? "unknown"}
        data-kind={ring?.kind || "unknown"}
        onClick={() => {
          setNow(Date.now());
          setOpen(!open);
        }}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true" className="usageQuickRing">
          <circle className="usageQuickRingTrack" cx="12" cy="12" r="9" />
          {ring && (
            <circle
              className="usageQuickRingValue"
              cx="12"
              cy="12"
              r="9"
              pathLength="100"
              strokeDasharray="100"
              strokeDashoffset={100 - ring.percent}
            />
          )}
        </svg>
      </button>
      {open &&
        createPortal(
          <div
            ref={panel}
            className="usageQuickPopover"
            role="group"
            aria-label={uiText("用量概览")}
            aria-busy={loading}
            style={position}
          >
            <header className="usageQuickHeader">
              <div>
                <strong>{profile?.name || uiText("用量概览")}</strong>
                <small>
                  {source}
                  {snapshot?.plan ? ` · ${snapshot.plan}` : ""}
                </small>
              </div>
              {profile && (
                <button
                  type="button"
                  aria-label={uiText("刷新用量")}
                  title={uiText("刷新额度和用量")}
                  disabled={loading}
                  onClick={() => void read(true)}
                >
                  <RefreshCw className={loading ? "usageQuickSpinning" : ""} />
                </button>
              )}
            </header>
            {!profile ? (
              <p className="usageQuickNote">
                {uiText("连接模型后，可在这里查看服务额度和本机用量。")}
              </p>
            ) : (
              <>
                {loading && !snapshot && (
                  <p className="usageQuickNote" role="status">
                    {uiText("正在读取用量…")}
                  </p>
                )}
                {(["quota", "rate"] as const).map((kind) => {
                  const matching = windows.filter(
                    (window) => window.kind === kind,
                  );
                  return matching.length ? (
                    <section
                      className="usageQuickLimits"
                      key={kind}
                      aria-label={
                        kind === "quota"
                          ? uiText("套餐额度")
                          : uiText("API 限流")
                      }
                    >
                      {!(kind === "quota" && snapshot?.kind === "member") && (
                        <h3>
                          {kind === "quota"
                            ? uiText("套餐额度")
                            : uiText("API 限流")}
                        </h3>
                      )}
                      {matching.map((window, index) => {
                        const left = remainingPercent(window, now);
                        return (
                          <div
                            key={`${window.label}-${index}`}
                            className="usageQuickWindow"
                            data-stale={left == null}
                          >
                            <div className="usageQuickRow">
                              <span>{feedback(window.label)}</span>
                              <strong>
                                {left == null
                                  ? uiText("待刷新")
                                  : uiText("剩余 {0}%", left)}
                              </strong>
                            </div>
                            {left != null && (
                              <progress
                                aria-label={
                                  feedback(window.label) + uiText("剩余")
                                }
                                value={left}
                                max={100}
                              />
                            )}
                            {left != null &&
                              window.remaining != null &&
                              window.maximum != null && (
                                <small>
                                  {uiText("剩余")} {window.remaining} /{" "}
                                  {window.maximum}
                                </small>
                              )}
                            {!!window.resetAt &&
                              Number.isFinite(window.resetAt) && (
                                <small>
                                  {dateTime(window.resetAt)}{" "}
                                  {window.resetAt <= now
                                    ? uiText("已到重置时间")
                                    : uiText("重置")}
                                </small>
                              )}
                          </div>
                        );
                      })}
                    </section>
                  ) : null;
                })}
                {!!balances.length && (
                  <section
                    className="usageQuickBalances"
                    aria-label={uiText("账户余额")}
                  >
                    {balances.map((balance, index) => (
                      <div key={index} className="usageQuickRow">
                        <span>{feedback(balance.label)}</span>
                        <strong>
                          {number(balance.value)}
                          {balance.unit ? ` ${balance.unit}` : ""}
                        </strong>
                      </div>
                    ))}
                  </section>
                )}
                {showCredits && (
                  <div className="usageQuickRow usageQuickCredits">
                    <span>{uiText("可用重置次数")}</span>
                    <strong>{resetCredits}</strong>
                  </div>
                )}
                {!!remoteError && (
                  <p className="usageQuickError" role="alert">
                    {remoteError}
                  </p>
                )}
                {!!snapshot?.note && (
                  <p className="usageQuickNote">
                    {snapshot.note
                      .split(/(?<=。) /)
                      .map(feedback)
                      .join(" ")}
                  </p>
                )}
                {!loading &&
                  !remoteError &&
                  snapshot &&
                  !windows.length &&
                  !balances.length &&
                  !snapshot.note && (
                    <p className="usageQuickNote">
                      {uiText("此连接暂未提供可读取的服务额度。")}
                    </p>
                  )}
                {local && (
                  <section
                    className={`usageQuickLocal${compactLocal ? " usageQuickLocalCompact" : ""}`}
                    aria-label={uiText("本机本月用量")}
                  >
                    {compactLocal ? (
                      <p title={uiText("本机统计 · {0}", month)}>
                        {uiText("本月 ·")} {number(local.calls)}{" "}
                        {uiText("次调用 ·")}{" "}
                        {local.tokens == null
                          ? uiText("Token 未返回")
                          : `${local.unreported ? uiText("已上报 ") : ""}${number(local.tokens)} Token`}
                      </p>
                    ) : (
                      <>
                        <h3>
                          {uiText("本机本月")} <span>{month}</span>
                        </h3>
                        <div className="usageQuickRow">
                          <span>{uiText("调用")}</span>
                          <strong>
                            {number(local.calls)} {uiText("次")}
                          </strong>
                        </div>
                        <div className="usageQuickRow">
                          <span>
                            {local.unreported
                              ? uiText("已上报 Token")
                              : "Token"}
                          </span>
                          <strong>
                            {local.tokens == null
                              ? uiText("未返回")
                              : number(local.tokens)}
                          </strong>
                        </div>
                        {(local.apiCalls > 0 ||
                          (!local.calls && !memberSource)) && (
                          <div className="usageQuickRow">
                            <span>{uiText("API 预估费用")}</span>
                            <strong>{cost}</strong>
                          </div>
                        )}
                        {!!local.toolCost && (
                          <small>
                            {uiText("含工具费")}{" "}
                            {number(local.toolCost * local.scale)} {local.unit}
                            {local.feeOnly
                              ? uiText(" · {0} 次仅计工具费", local.feeOnly)
                              : ""}
                          </small>
                        )}
                        {!!local.members && (
                          <small>
                            {local.members}{" "}
                            {uiText("次会员调用不计入 API 费用")}
                          </small>
                        )}
                        {(local.unreported > 0 || local.unpriced > 0) && (
                          <small>
                            {[
                              local.unreported
                                ? uiText(
                                    "{0} 次未完整返回 Token",
                                    local.unreported,
                                  )
                                : "",
                              local.unpriced
                                ? uiText("{0} 次未估价", local.unpriced)
                                : "",
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                          </small>
                        )}
                      </>
                    )}
                  </section>
                )}
                {localError && (
                  <p className="usageQuickNote">
                    {uiText("本机用量暂未读取成功。")}
                  </p>
                )}
                {snapshot?.observedAt &&
                Number.isFinite(snapshot.observedAt) ? (
                  <small className="usageQuickUpdated">
                    {uiText("服务数据读取于")} {dateTime(snapshot.observedAt)}
                  </small>
                ) : null}
              </>
            )}
            <footer className="usageQuickActions">
              {profile && (
                <button type="button" onClick={() => go(onManage)}>
                  {uiText("管理用量")}
                  <ChevronRight />
                </button>
              )}
              {showConnection && (
                <button type="button" onClick={() => go(onConnect)}>
                  {profile ? uiText("连接设置") : uiText("添加连接")}
                  <ChevronRight />
                </button>
              )}
            </footer>
          </div>,
          document.body,
        )}
    </>
  );
}
