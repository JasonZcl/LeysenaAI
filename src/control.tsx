import { feedback } from "./native-feedback";
import { uiText } from "./language";
import { toolBindingOption, toolVendor } from "./tool-services";
import { useState, useEffect, useMemo } from "react";
import { WebsiteUsage, ApiLimits } from "./website";
import { confirm, Modal } from "./dialogs";
import { approvalMode, approvalChoices, type ApprovalMode } from "./approval";
import { authorizeFullAccess } from "./ApprovalMenu";
import {
  parseSubagentConcurrency,
  formatSubagentConcurrency,
} from "./subagents";
import { api, type Profile } from "./core";
import type { Shared } from "./views";
import {
  blank,
  dollars,
  month,
  providerHost,
  providerKey,
  type Budget,
  type Currency,
} from "./budget";
import { toolLabels, type Tools } from "./tools";
import {
  usageRange as range,
  usageTrend,
  usageDetail,
  type UsageRow as Row,
  type UsagePeriod,
  type UsageMetric,
} from "./usage";
import "./usage.css";
type MapOf<T> = Record<string, T>;
type Rate = { unit?: string; input: number; cached: number; output: number };
type Windows = {
  usedPercent: number;
  resetsAt?: number;
  windowDurationMins?: number;
};
type Quota = {
  account: { email: string; planType?: string };
  limits: {
    rateLimits: { primary?: Windows; secondary?: Windows; planType?: string };
    rateLimitResetCredits?: { availableCount: number };
  };
};
type Billing = MapOf<{ email: string; mode: string; isolated?: boolean }>;
type Proxy = {
  mode: string;
  url: string;
  user: string;
  domestic: boolean;
  saved?: boolean;
};
type Balance = {
  path: string;
  field: string;
  unit?: string;
  multiplier?: number;
};
const quotas = new Map<string, Quota>();
export function QuotaRing({
  id,
  open,
  tick,
}: {
  id: string;
  open: () => void;
  tick: number;
}) {
  const [gateway, read] = useState<number>();
  useEffect(() => {
    let live = true;
    read(undefined);
    if (id)
      void api<{ windows?: { used?: number; reset?: number }[] } | null>(
        "limits",
        { id },
      ).then((snapshot) => {
        const values = (snapshot?.windows || [])
          .filter(
            (w) =>
              w.used != null &&
              Number.isFinite(w.used) &&
              (!w.reset || w.reset > Date.now()),
          )
          .map((w) => w.used!);
        if (live && values.length) read(Math.max(...values));
      });
    return () => {
      live = false;
    };
  }, [id, tick]);
  const [, redraw] = useState(0);
  useEffect(() => {
    const render = () => redraw((n) => n + 1);
    window.addEventListener("quota-updated", render);
    return () => window.removeEventListener("quota-updated", render);
  }, []);
  const limits = quotas.get(id)?.limits.rateLimits;
  const windows = [limits?.primary, limits?.secondary].filter(
    (w): w is Windows =>
      !!w &&
      Number.isFinite(w.usedPercent) &&
      (!w.resetsAt || w.resetsAt * 1000 > Date.now()),
  );
  if (!windows.length && gateway == null) return null;
  const left = Math.max(
    0,
    Math.round(
      100 -
        (windows.length
          ? Math.max(...windows.map((w) => w.usedPercent))
          : gateway!),
    ),
  );
  return (
    <button
      title={
        uiText("上次读取的") +
        (windows.length ? uiText("会员额度") : uiText("API 限额")) +
        uiText("剩余 ") +
        left +
        "%"
      }
      onClick={open}
    >
      <span
        style={{
          borderRadius: "50%",
          width: 17,
          height: 17,
          background: "conic-gradient(currentColor " + left + "%,#9994 0)",
          mask: "radial-gradient(circle,transparent 44%,black 46%)",
        }}
      />
      {left}%
    </button>
  );
}
const save = (id: string, value: unknown) => api("savePref", { id, value });
const get = <T,>(id: string) => api<T>("pref", { id });
type PublicList = {
  document: string;
  source: {
    vendor: string;
    pattern: string | null;
    lower: boolean;
    exclude: string[];
    stop: string;
    ends: Record<string, string>;
  };
};
export function parsePublic({ document, source }: PublicList) {
  const ids = new Set<string>();
  const today = new Date().toISOString().slice(0, 10);
  if (!source.pattern) {
    const data = JSON.parse(document).data as { id: string }[];
    return data
      .map((x) => x.id)
      .filter(Boolean)
      .sort();
  }
  const parsed = source.stop ? document.split(source.stop)[0] : document;
  const input =
    source.vendor === "hunyuan" ? parsed.replace(/<[^>]*>/g, "\n") : parsed;
  for (const match of input.matchAll(new RegExp(source.pattern, "gmi"))) {
    const id = match.groups?.id;
    if (
      !id ||
      id.length > 200 ||
      source.exclude.some((s) => id.toLowerCase().includes(s))
    )
      continue;
    if (
      source.vendor === "hunyuan" &&
      !/^(?:hy[-0-9]|hunyuan|tencent)/i.test(id)
    )
      continue;
    const end = source.ends[id.toLowerCase()];
    if (end && end <= today) continue;
    ids.add(source.lower ? id.toLowerCase() : id);
  }
  return Array.from(ids);
}

export function Catalog({
  p,
  secret,
  onSelect,
}: {
  p: Profile;
  secret: string;
  onSelect: (model: string) => void;
}) {
  const [names, list] = useState<string[]>([]),
    [loading, wait] = useState(false);
  useEffect(() => list([]), [p.id, p.url, p.protocol]);
  const official = !!toolVendor(p.url);
  return (
    <div className="row">
      <button
        type="button"
        className="outline"
        disabled={loading || !p.url}
        onClick={async () => {
          wait(true);
          try {
            const a = await api<string[]>("catalog", { ...p, key: secret });
            list(a);
            if (!a.length) throw Error(uiText("网关没有返回可用模型"));
          } finally {
            wait(false);
          }
        }}
      >
        {loading
          ? uiText("正在读取…")
          : secret || p.id
            ? uiText("查账号模型")
            : uiText("拉取模型")}
      </button>
      {official && (
        <button
          type="button"
          className="outline"
          disabled={loading}
          title={uiText("不发送密钥，从服务商的公开文档提取型号")}
          onClick={async () => {
            wait(true);
            try {
              const values = parsePublic(
                await api<PublicList>("publicModels", { url: p.url }),
              );
              list(values);
              if (!values.length)
                throw Error(
                  uiText(
                    "公开文档未提供能识别的型号，请查询连接目录或手动填写",
                  ),
                );
            } finally {
              wait(false);
            }
          }}
        >
          {uiText("官网型号")}
        </button>
      )}
      {names.length > 0 ? (
        <select
          aria-label={uiText("模型目录")}
          value={p.model}
          onChange={(e) => onSelect(e.target.value)}
        >
          <option value="">
            {uiText("选择型号 ·")} {names.length}
          </option>
          {names.map((n) => (
            <option key={n}>{n}</option>
          ))}
        </select>
      ) : (
        <small>{uiText("从当前连接的模型目录获取")}</small>
      )}
    </div>
  );
}
function Provider({
  profiles,
  id,
  choose,
  follow = false,
  tool,
  override,
  disabled,
}: {
  profiles: Profile[];
  id: string;
  choose: (v: string) => void;
  follow?: boolean;
  tool?: string;
  override?: string;
  disabled?: boolean;
}) {
  return (
    <select
      aria-label={tool ? toolLabels[tool] + uiText("连接") : undefined}
      value={id}
      disabled={disabled}
      onChange={(e) => choose(e.target.value)}
    >
      {follow && <option value="">{uiText("跟随聊天连接")}</option>}
      {id && !profiles.some((p) => p.id === id) && (
        <option value={id} disabled>
          {uiText("连接已移除，请重新选择")}
        </option>
      )}
      {profiles.map((p) => {
        const choice = tool
          ? toolBindingOption(p, tool, p.id === id ? override : "")
          : undefined;
        return (
          <option
            key={p.id}
            value={p.id}
            disabled={choice?.disabled}
            title={choice?.reason}
          >
            {p.name} · {choice?.model || p.model}
            {choice?.reason ? "（" + choice.reason + "）" : ""}
          </option>
        );
      })}
    </select>
  );
}
const tabs = ["工具与权限", "用量与预算", "模型计价", "网络代理", "余额与会员"];
const balanceDefaults = (p?: Profile): Balance =>
  p?.url.includes("deepseek.com")
    ? { path: "/user/balance", field: "balance_infos.0.total_balance" }
    : p?.url.includes("siliconflow")
      ? { path: "/user/info", field: "data.balance" }
      : p?.url.includes("moonshot")
        ? { path: "/users/me/balance", field: "data.available_balance" }
        : { path: "/api/balance", field: "data.balance" };
export function Control({
  meta,
  close,
  refresh,
  tick,
  initial = 0,
  model,
  embedded = false,
}: Shared & { initial?: number; model: string; embedded?: boolean }) {
  const ps = meta.profiles;
  const [tab, go] = useState(initial),
    [id, pick] = useState(model || ps[0]?.id || "");
  const p = ps.find((x) => x.id === id);
  const [tools, routes] = useState<Tools>({}),
    [approval, approve] = useState<ApprovalMode>("ask"),
    [savedApproval, setSavedApproval] = useState<ApprovalMode>("ask"),
    [prices, fees] = useState<MapOf<Rate>>({}),
    [currency, convert] = useState<Currency>(blank),
    [budgets, limit] = useState<MapOf<Budget>>({}),
    [billing, bill] = useState<Billing>({}),
    [service, services] = useState<MapOf<Balance>>({});
  const [concurrencyText, setConcurrencyText] = useState("");
  const concurrency = parseSubagentConcurrency(concurrencyText);
  const [proxy, change] = useState<Proxy>({
      mode: "system",
      url: "",
      user: "",
      domestic: false,
    }),
    [password, secret] = useState("");
  const [ready, enable] = useState(false),
    [pending, wait] = useState(false),
    [result, note] = useState(""),
    [quota, account] = useState<Quota>();
  useEffect(() => {
    if (embedded) {
      go(initial);
      note("");
    }
  }, [embedded, initial]);
  const [memberModels, setMemberModels] = useState<string[]>([]);
  useEffect(() => {
    setMemberModels([]);
    if (id && quota) {
      quotas.set(id, quota);
      window.dispatchEvent(new Event("quota-updated"));
    }
  }, [quota]);
  const [priceModel, name] = useState(p?.model || ""),
    [scope, scopeSet] = useState(embedded && model ? model : "all"),
    [date, setDate] = useState(month()),
    [unit, period] = useState<UsagePeriod>("day"),
    [metric, metricSet] = useState<UsageMetric>("calls");
  const [ledgerAttempt, retryLedger] = useState(0);
  const annual = unit === "month";
  const ledgerQuery = useMemo(
    () => (ready && tab === 1 && date ? range(date, annual) : null),
    [ready, tab, date, annual, tick, ledgerAttempt],
  );
  const [ledger, setLedger] = useState<{
    query: ReturnType<typeof range>;
    rows: Row[];
    error?: string;
  }>();
  const currentLedger = ledger?.query === ledgerQuery ? ledger : undefined;
  const rows = currentLedger?.rows ?? [];
  const [amount, input] = useState(""),
    [resetKey, rekey] = useState(crypto.randomUUID());
  const [separate, setSeparate] = useState<boolean>();
  const [windows, planWindows] = useState<
    { title: string; used?: number; value?: number; reset?: number }[]
  >([]);
  const localProfile =
    p?.url === "https://api.openai.com/v1" &&
    (separate ?? billing[id]?.isolated ?? false)
      ? id
      : "";

  const host = providerHost(p?.url);
  const chatgptConnection =
    !!p &&
    p.url === "https://api.openai.com/v1" &&
    p.protocol !== "acp" &&
    !p.access;
  const memberOnly = chatgptConnection && billing[id]?.mode === "member";
  const scale = currency.unit === "CNY" ? currency.rate : 1;
  const symbol = currency.unit === "CNY" ? "¥" : "$";
  const priceKey = id + "/" + priceModel;
  const f = service[id] || balanceDefaults(p);
  const priceScale =
    scale / (prices[priceKey]?.unit === "CNY" ? currency.rate : 1);
  const displayedRate = (key: "input" | "output" | "cached") =>
    prices[priceKey]?.[key] == null
      ? undefined
      : +(prices[priceKey][key] * priceScale).toFixed(8);
  const filtered = rows.filter(
    (x) => scope === "all" || x.profile === scope || x.provider === scope,
  );
  const [settingsError, setSettingsError] = useState("");
  useEffect(() => {
    if (ready || settingsError) return;
    let active = true;
    async function loadSettings() {
      try {
        const [t, a, r, c, b, n, m, s, concurrent] = await Promise.all([
          get<Tools>("tools"),
          get<string>("approval"),
          get<MapOf<Rate>>("prices"),
          get<Currency>("currency"),
          get<MapOf<Budget>>("budgets"),
          get<Proxy>("proxy"),
          get<Billing>("billing"),
          get<MapOf<Balance>>("services"),
          get<number | null>("subagentConcurrency"),
        ]);
        if (!active) return;
        const mode = approvalMode(a);
        const normalizedBudgets = b
          ? Object.fromEntries(
              Object.entries(b).map(([k, v]) => [providerKey(k), v]),
            )
          : {};
        const concurrencyValue = formatSubagentConcurrency(concurrent);
        if (t) routes(t);
        approve(mode);
        setSavedApproval(mode);
        if (r) fees(r);
        if (c) convert(c);
        limit(normalizedBudgets);
        if (n) change(n);
        if (m) bill(m);
        if (s) services(s);
        setConcurrencyText(concurrencyValue);
        enable(true);
      } catch (error) {
        if (!active) return;
        const message =
          error instanceof Error ? error.message : feedback(String(error));
        setSettingsError(message || uiText("无法读取本机设置"));
      }
    }
    void loadSettings();
    return () => {
      active = false;
    };
  }, [ready, settingsError]);
  useEffect(() => {
    if (!ledgerQuery) return;
    const query = ledgerQuery;
    let active = true;
    async function loadLedger() {
      try {
        const result = await api<Row[]>("ledger", query);
        if (!active) return;
        const rows = result.map((row) => ({
          ...row,
          provider: providerKey(row.provider),
        }));
        setLedger({ query, rows });
      } catch (error) {
        if (!active) return;
        const message =
          error instanceof Error ? error.message : feedback(String(error));
        setLedger({
          query,
          rows: [],
          error: message || uiText("无法读取用量记录"),
        });
      }
    }
    void loadLedger();
    return () => {
      active = false;
    };
  }, [ledgerQuery]);
  useEffect(() => {
    input(
      budgets[scope]
        ? String(+(dollars(budgets[scope], currency.rate) * scale).toFixed(6))
        : "",
    );
  }, [scope, budgets, scale, currency.rate]);
  const stats = useMemo(
    () => usageTrend(filtered, date, unit, metric, scale),
    [filtered, date, metric, unit, scale],
  );
  async function run(fn: () => Promise<void>) {
    wait(true);
    note("");
    try {
      await fn();
    } catch (e) {
      note(feedback(String(e)));
    } finally {
      wait(false);
    }
  }
  const saved = () => {
    refresh();
    note(uiText("已保存并应用"));
  };
  const modelIssue = (key: string) => {
    const route = tools[key];
    const target = ps.find((profile) => profile.id === route?.id);
    if (!target) return "";
    const choice = toolBindingOption(target, key, route?.model);
    return choice.disabled ? "" : choice.reason;
  };
  const provider = (
    <Provider
      profiles={ps}
      id={id}
      disabled={pending}
      choose={(v) => {
        pick(v);
        account(undefined);
        setSeparate(undefined);
        planWindows([]);
        name(ps.find((x) => x.id === v)?.model || "");
        note("");
      }}
    />
  );
  const button = (fn: () => Promise<void>, s = uiText("保存并应用")) => (
    <button className="primary" disabled={pending} onClick={() => void run(fn)}>
      {s}
    </button>
  );
  const changeUnit = (
    <div className="row">
      <select
        aria-label={uiText("币种")}
        value={currency.unit}
        onChange={(e) => convert({ ...currency, unit: e.target.value })}
      >
        <option value="USD">{uiText("美元")}</option>
        <option value="CNY">{uiText("人民币")}</option>
      </select>
      <small>1 USD =</small>
      <input
        className="short"
        aria-label={uiText("参考汇率")}
        type="number"
        min=".01"
        step=".01"
        value={currency.rate}
        onChange={(e) =>
          convert({ ...currency, rate: Math.max(0.01, +e.target.value) })
        }
      />
      <small>CNY</small>
    </div>
  );
  const content = (
    <>
      {!embedded && (
        <div className="tabs">
          {tabs.map((t, i) => (
            <button
              key={t}
              className={i === tab ? "active" : ""}
              disabled={pending}
              onClick={() => {
                go(i);
                note("");
              }}
            >
              {uiText(t)}
            </button>
          ))}
        </div>
      )}
      {settingsError ? (
        <div className="feedback" role="alert">
          <p>
            {uiText("读取设置失败：")}
            {settingsError}
          </p>
          <button
            type="button"
            className="outline"
            onClick={() => setSettingsError("")}
          >
            {uiText("重新读取设置")}
          </button>
        </div>
      ) : !ready ? (
        <small role="status">{uiText("读取设置中…")}</small>
      ) : (
        <div className="panel">
          {tab === 0 && (
            <>
              <h3>{uiText("工具服务")}</h3>
              <small>
                {uiText(
                  "独立工具接收本轮问题和附件。组合调用时，数据分析还会收到搜索结果。 绘图只发送提示词与图片，Kimi 检索只发送确认的检索词。 智能工具选择“跟随聊天连接”并留空模型 ID 时，可分别绑定搜索和数据分析。",
                )}
              </small>
              {["search", "compute", "auto", "image", "voice"].map((k) => (
                <div className="route" key={k}>
                  <span>{toolLabels[k]}</span>
                  <Provider
                    profiles={ps}
                    tool={k}
                    override={tools[k]?.model}
                    id={tools[k]?.id || ""}
                    disabled={pending}
                    follow
                    choose={(v) =>
                      routes({ ...tools, [k]: { id: v, model: "" } })
                    }
                  />
                  <input
                    aria-label={toolLabels[k] + uiText("模型 ID")}
                    aria-invalid={!!modelIssue(k)}
                    disabled={pending}
                    value={tools[k]?.model || ""}
                    placeholder={modelIssue(k) || uiText("模型 ID（可选）")}
                    onChange={(e) =>
                      routes({
                        ...tools,
                        [k]: { id: tools[k]?.id || "", model: e.target.value },
                      })
                    }
                  />
                </div>
              ))}
              <h3>{uiText("操作权限")}</h3>
              <select
                aria-label={uiText("默认操作权限")}
                disabled={pending}
                value={approval}
                onChange={(e) => approve(approvalMode(e.target.value))}
              >
                {approvalChoices.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                  </option>
                ))}
                {savedApproval === "full" && (
                  <option value="full">{uiText("自动修改（旧版）")}</option>
                )}
              </select>
              <small>
                {approval === "ask"
                  ? uiText(
                      "项目编程直接开始，改动文件、运行命令或使用联网工具前询问。",
                    )
                  : approval === "assist"
                    ? uiText(
                        "自动处理普通文件。删除、移动、清空文件，修改脚本和配置，或执行终端命令前询问。",
                      )
                    : approval === "fullAccess"
                      ? uiText(
                          "在项目编程里直接描述故障或需求即可修改文件、运行命令和联网。命令可访问项目外的文件，造成的改动无法一键撤销。",
                        )
                      : uiText(
                          "沿用旧版自动修改，允许自动写入和删除项目文件，终端命令仍需逐条批准。",
                        )}
                {uiText(
                  "权限适用于所有项目和连接，可在输入框旁切换。只读和预览任务仍保留限制。",
                )}
              </small>
              <h3>{uiText("子智能体并发数")}</h3>
              <div className="row subagentConcurrencySetting">
                <input
                  data-subagent-concurrency
                  aria-label={uiText("子智能体并发数")}
                  aria-describedby={
                    "subagent-concurrency-help" +
                    (concurrency.error ? " subagent-concurrency-error" : "")
                  }
                  aria-invalid={!!concurrency.error}
                  inputMode="numeric"
                  placeholder={uiText("自动")}
                  value={concurrencyText}
                  disabled={pending}
                  onChange={(event) => {
                    setConcurrencyText(event.target.value);
                    note("");
                  }}
                />
                <button
                  type="button"
                  data-subagent-concurrency-reset
                  disabled={pending || !concurrencyText}
                  onClick={() => {
                    setConcurrencyText("");
                    note("");
                  }}
                >
                  {uiText("恢复自动")}
                </button>
              </div>
              {concurrency.error && (
                <small
                  id="subagent-concurrency-error"
                  role="alert"
                  className="danger"
                >
                  {concurrency.error}
                </small>
              )}
              <small id="subagent-concurrency-help">
                {uiText(
                  "自动按本机可用逻辑处理器数安排并发，也可填写正整数。此设置限制每个会话同时运行的数量，超出时排队，不限制任务总数。保存后从下一批分工生效。",
                )}
              </small>
              <small>
                {uiText("每个子任务都会消耗模型额度；API 按服务商规则计费。")}
              </small>
              <div className="bar">
                {button(async () => {
                  if (concurrency.value === undefined) {
                    note(concurrency.error);
                    return;
                  }
                  const bindings: Tools = {};
                  for (const [key, route] of Object.entries(tools)) {
                    const reason = modelIssue(key);
                    if (reason) {
                      note(toolLabels[key] + " · " + reason);
                      return;
                    }
                    bindings[key] = {
                      ...route,
                      model: route.model?.trim() || "",
                    };
                  }
                  const changed = approval !== savedApproval;
                  if (
                    changed &&
                    approval === "fullAccess" &&
                    !(await authorizeFullAccess())
                  )
                    return;
                  if (
                    changed &&
                    approval === "assist" &&
                    savedApproval === "ask" &&
                    !(await confirm(
                      uiText(
                        "允许自动执行部分工具并修改项目普通文件？敏感改动和终端命令仍会先询问。",
                      ),
                      {
                        title: uiText("更改操作权限"),
                        confirmLabel: uiText("允许并保存"),
                      },
                    ))
                  )
                    return;
                  await api("saveToolSettings", {
                    tools: bindings,
                    subagentConcurrency: concurrency.value,
                    ...(changed ? { approval } : {}),
                  });
                  routes(bindings);
                  if (changed) {
                    setSavedApproval(approval);
                    window.dispatchEvent(
                      new CustomEvent("approval-changed", { detail: approval }),
                    );
                  }
                  setConcurrencyText(
                    formatSubagentConcurrency(concurrency.value),
                  );
                  saved();
                })}
              </div>
            </>
          )}
          {tab === 1 && (
            <>
              <div className="bar">
                <input
                  type="month"
                  aria-label={uiText("统计月份")}
                  max={month()}
                  value={date}
                  onChange={(e) => setDate(e.target.value || month())}
                />
                <select
                  aria-label={uiText("统计范围")}
                  value={scope}
                  onChange={(e) => scopeSet(e.target.value)}
                >
                  <option value="all">{uiText("全部服务商")}</option>
                  {Array.from(
                    new Set([
                      ...ps.map((p) => providerHost(p.url)),
                      ...rows.map((r) => r.provider),
                      ...(scope !== "all" && !ps.some((p) => p.id === scope)
                        ? [scope]
                        : []),
                    ]),
                  )
                    .filter(Boolean)
                    .map((h) => (
                      <option key={h}>{h}</option>
                    ))}
                  {ps.map((p) => (
                    <option key={p.id} value={p.id}>
                      {uiText("连接 ·")} {p.name}
                    </option>
                  ))}
                </select>
                {changeUnit}
              </div>
              <div className="bar">
                <select
                  aria-label={uiText("统计指标")}
                  value={metric}
                  onChange={(e) => metricSet(e.target.value as UsageMetric)}
                >
                  <option value="calls">{uiText("调用次数")}</option>
                  <option value="tokens">{uiText("Token 总量")}</option>
                  <option value="cost">{uiText("费用")}</option>
                </select>
                <select
                  aria-label={uiText("统计周期")}
                  value={unit}
                  onChange={(e) => period(e.target.value as UsagePeriod)}
                >
                  <option value="day">{uiText("每天")}</option>
                  <option value="week">{uiText("每周")}</option>
                  <option value="month">{uiText("近 12 个月")}</option>
                </select>
              </div>
              {!currentLedger ? (
                <small role="status">{uiText("正在读取用量记录…")}</small>
              ) : currentLedger.error ? (
                <div className="feedback" role="alert">
                  <p>
                    {uiText("读取用量失败：")}
                    {currentLedger.error}
                  </p>
                  <button
                    type="button"
                    className="outline"
                    onClick={() => retryLedger((attempt) => attempt + 1)}
                  >
                    {uiText("重新读取用量")}
                  </button>
                </div>
              ) : (
                <>
                  <div className="metrics">
                    {[
                      [uiText("调用次数"), stats.calls],
                      [
                        stats.unreported
                          ? uiText("已上报 Token")
                          : uiText("Token 总量"),
                        stats.calls && !stats.reported && !stats.partial
                          ? uiText("未返回")
                          : stats.tokens.toLocaleString(),
                      ],
                      [
                        uiText("API 预估费用"),
                        stats.calls && !stats.priced && !stats.feeOnly
                          ? stats.members === stats.calls
                            ? uiText("会员额度")
                            : uiText("未估价")
                          : symbol + (stats.cost * scale).toFixed(5),
                      ],
                    ].map(([t, v]) => (
                      <div key={t}>
                        <small>{t}</small>
                        <h2>{v}</h2>
                      </div>
                    ))}
                  </div>
                  <small>
                    {uiText("缓存读取")} {stats.cached}{" "}
                    {uiText("· Token 未完整返回")} {stats.unreported}{" "}
                    {uiText("次 · 未估价")} {stats.unknown - stats.feeOnly}{" "}
                    {uiText("次")}
                    {stats.toolCost > 0 &&
                      uiText(
                        " · 含工具费 {0}{1}",
                        symbol,
                        (stats.toolCost * scale).toFixed(5),
                      )}
                    {stats.feeOnly > 0 &&
                      uiText(" · {0} 次仅计工具费", stats.feeOnly)}
                    {stats.members > 0 &&
                      uiText(
                        " · 会员 {0} 次（不计入 API 费用）",
                        stats.members,
                      )}
                  </small>
                  <small>
                    {stats.chart.length
                      ? `${stats.chart[0].start} – ${stats.chart.at(-1)!.end}`
                      : uiText("此范围暂无调用记录")}
                    {metric !== "calls" &&
                      uiText(" · — 表示无可用统计值，斜纹表示部分数据缺失")}
                  </small>
                  {stats.chart.length > 0 && (
                    <div
                      className="chart usageChart"
                      role="list"
                      aria-label={uiText("用量趋势")}
                    >
                      {stats.chart.map((point) => {
                        const detail = usageDetail(point, symbol, scale);
                        return (
                          <div
                            className={`usagePoint${point.incomplete ? " incomplete" : ""}`}
                            title={detail}
                            aria-label={detail}
                            role="listitem"
                            tabIndex={0}
                            key={point.start}
                          >
                            <div className="usageTrack" aria-hidden="true">
                              {point.value === null ? (
                                <span>—</span>
                              ) : point.value === 0 ? (
                                <span>0</span>
                              ) : (
                                <i
                                  style={{
                                    height: Math.max(
                                      2,
                                      (90 * point.value) / stats.max,
                                    ),
                                  }}
                                />
                              )}
                            </div>
                            <small>{point.label}</small>
                          </div>
                        );
                      })}
                    </div>
                  )}
                  {!stats.calls && stats.chart.length > 0 && (
                    <small>{uiText("此范围暂无调用记录")}</small>
                  )}
                  {Object.entries(stats.models).map(([m, n]) => (
                    <div key={m} className="row">
                      <span>{m}</span>
                      <div className="grow" />
                      <small>
                        {n} {uiText("次")}
                      </small>
                    </div>
                  ))}
                </>
              )}
              <h3>
                {uiText("每月预算 ·")} {symbol}
              </h3>
              <small>
                {uiText(
                  "按所选范围设置。达到 80% 和 100% 提醒，留空关闭。仅统计本机有单价的调用，不会阻止发送。",
                )}
              </small>
              <div className="bar">
                <input
                  type="number"
                  min="0"
                  value={amount}
                  placeholder={uiText("未设置")}
                  onChange={(e) => input(e.target.value)}
                />
                {button(async () => {
                  const next = {
                    ...budgets,
                    [scope]: {
                      amount: Math.max(0, Number(amount) || 0),
                      unit: currency.unit,
                    },
                  };
                  await save("budgets", next);
                  limit(next);
                  await save("currency", currency);
                  saved();
                }, uiText("保存预算"))}
              </div>
            </>
          )}
          {tab === 2 && (
            <>
              <small>
                {uiText(
                  "按每百万 Token 计价。对部分官方模型沿用旧版静态费率，手动填写优先。单价保留填写时的币种，每次调用按当时设置的汇率折算为美元。修改单价不会改变已有账目。",
                )}
              </small>
              {changeUnit}
              <button
                className="outline"
                disabled={pending}
                onClick={() =>
                  void run(async () => {
                    const rate = await api<number>("exchange");
                    convert({ ...currency, rate: +rate.toFixed(6) });
                    note(uiText("汇率来自欧洲央行最近一份日表，保存后生效。"));
                  })
                }
              >
                {uiText("从欧洲央行更新参考汇率")}
              </button>
              {provider}
              <label>
                {uiText("模型 ID")}
                <input
                  value={priceModel}
                  onChange={(e) => name(e.target.value)}
                />
              </label>
              <div className="metrics">
                {(["input", "cached", "output"] as const).map((key, i) => (
                  <label key={key}>
                    {[uiText("输入"), uiText("缓存读取"), uiText("输出")][i]} ·{" "}
                    {symbol}
                    <input
                      type="number"
                      step="any"
                      min="0"
                      value={displayedRate(key) ?? ""}
                      onChange={(e) =>
                        fees({
                          ...prices,
                          [priceKey]: {
                            unit: currency.unit,
                            input: displayedRate("input")!,
                            cached: displayedRate("cached")!,
                            output: displayedRate("output")!,
                            [key]: Math.max(0, Number(e.target.value)),
                          },
                        })
                      }
                    />
                  </label>
                ))}
              </div>
              <div className="bar">
                {button(async () => {
                  if (
                    !priceModel ||
                    prices[priceKey]?.input == null ||
                    prices[priceKey]?.output == null
                  )
                    throw Error(uiText("请填写输入和输出单价"));
                  await save("prices", prices);
                  await save("currency", currency);
                  saved();
                }, uiText("保存单价"))}
              </div>
            </>
          )}

          {tab === 3 && (
            <>
              <h3>{uiText("API 与官网用量窗口的代理")}</h3>
              <select
                aria-label={uiText("代理方式")}
                value={proxy.mode}
                disabled={pending}
                onChange={(e) => {
                  change({ ...proxy, mode: e.target.value });
                  note("");
                }}
              >
                <option value="system">{uiText("跟随系统")}</option>
                <option value="direct">{uiText("直接连接")}</option>
                <option value="custom">{uiText("自定义代理")}</option>
              </select>
              {proxy.mode === "custom" && (
                <>
                  <input
                    placeholder={uiText(
                      "http://127.0.0.1:7890 或 socks5://127.0.0.1:1080",
                    )}
                    value={proxy.url}
                    disabled={pending}
                    onChange={(e) => {
                      change({ ...proxy, url: e.target.value });
                      secret("");
                      note("");
                    }}
                  />
                  <div className="two">
                    <input
                      placeholder={uiText("用户名（可选）")}
                      value={proxy.user}
                      disabled={pending}
                      onChange={(e) => {
                        change({ ...proxy, user: e.target.value });
                        note("");
                      }}
                    />
                    <input
                      autoComplete="off"
                      type="password"
                      placeholder={
                        proxy.saved
                          ? uiText("保存时请重填密码，留空会清除")
                          : uiText("代理密码")
                      }
                      value={password}
                      disabled={pending}
                      onChange={(e) => {
                        secret(e.target.value);
                        note("");
                      }}
                    />
                  </div>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={proxy.domestic}
                      disabled={pending}
                      onChange={(e) => {
                        change({ ...proxy, domestic: e.target.checked });
                        note("");
                      }}
                    />
                    {uiText("国内模型直连")}
                  </label>
                </>
              )}
              <small>
                {uiText(
                  "设置用于新的 API 请求及支持当前配置的官网用量窗口，不影响 ChatGPT 的 Codex 通道、其他官方客户端、外部浏览器或实时音频。",
                )}
              </small>
              {provider}
              {p?.member ? (
                <div className="feedback" data-proxy-route="codex">
                  <b>{uiText("当前连接通过 Codex 使用 ChatGPT 授权")}</b>
                  <p>
                    {uiText(
                      "此连接的网络由 Codex 管理，上面的代理设置不用于这条聊天连接。",
                    )}
                  </p>
                  <small>
                    {uiText(
                      "下方只读取授权账号与模型目录，不发送对话，也不验证生成服务是否连通。",
                    )}
                  </small>
                </div>
              ) : p?.protocol === "acp" ? (
                <div className="feedback" data-proxy-route="client">
                  <b>{uiText("当前连接使用官方客户端")}</b>
                  <p>
                    {uiText(
                      "此连接不使用上面的 API 代理。请到模型中心检查账号及可用模型。",
                    )}
                  </p>
                </div>
              ) : (
                <>
                  <small>
                    {uiText("探测地址：")}
                    {p?.url || "https://api.openai.com"}
                  </small>
                  <small>
                    {uiText(
                      "按上方配置发送不带 API 密钥的 HEAD 请求，不自动跟随重定向。收到 HTTP 响应不等于模型调用成功。",
                    )}
                  </small>
                </>
              )}
              <div className="bar">
                {p?.protocol !== "acp" && (
                  <button
                    disabled={pending}
                    onClick={() =>
                      void run(async () => {
                        if (p?.member) {
                          const checked = await api<{
                            email: string;
                            models: string[];
                          }>("checkMember", { id: p.id });
                          note(
                            uiText(
                              "ChatGPT 授权账号与模型目录可读取 · {0} 个模型。未发送对话，尚未验证生成服务连通性。",
                              checked.models.length,
                            ),
                          );
                        } else {
                          const checked = await api<{
                            status: number;
                            endpoint: string;
                            method: string;
                            message: string;
                          }>("testProxy", {
                            ...proxy,
                            password,
                            endpoint: p?.url || "https://api.openai.com",
                          });
                          note(
                            `${checked.method} ${checked.endpoint} · ${feedback(checked.message)}`,
                          );
                        }
                      })
                    }
                  >
                    {p?.member
                      ? uiText("检查 ChatGPT 授权")
                      : uiText("测试网络可达性")}
                  </button>
                )}
                {button(async () => {
                  await api("proxy", {
                    ...proxy,
                    password,
                    endpoint: p?.url || "https://api.openai.com",
                  });
                  secret("");
                  saved();
                }, uiText("保存 API 代理"))}
              </div>
            </>
          )}
          {tab === 4 && (
            <>
              {provider}
              {p?.protocol === "acp" && (
                <small>
                  {uiText(
                    "当前连接的账号、权限和额度由官方客户端管理。请在模型中心测试连接，或在客户端查看余额。",
                  )}
                </small>
              )}
              {p && p.protocol !== "acp" && !memberOnly && (
                <>
                  <ApiLimits key={id} id={id} tick={tick} />
                  <h3>{uiText("账户余额")}</h3>
                  {[
                    "open.bigmodel.cn",
                    "bigmodel.cn",
                    "api.z.ai",
                    "api.minimax.cn",
                    "api.minimax.io",
                    "openrouter.ai",
                  ].includes(host) && (
                    <>
                      <div className="bar">
                        {button(async () => {
                          planWindows(await api("providerPlan", { id }));
                        }, uiText("查询服务商套餐"))}
                      </div>
                      {windows.map((w, i) => (
                        <div key={i}>
                          {w.title} ·{" "}
                          {w.used != null
                            ? uiText("已用 ") + w.used.toFixed(1) + "%"
                            : w.value}
                          {w.used != null && (
                            <progress value={w.used} max={100} />
                          )}
                          {w.reset && (
                            <small>
                              {uiText("重置时间")}{" "}
                              {new Date(
                                w.reset > 1e11 ? w.reset : w.reset * 1000,
                              ).toLocaleString()}
                            </small>
                          )}
                        </div>
                      ))}
                    </>
                  )}
                  <small>
                    {uiText("仅对")} {host}{" "}
                    {uiText(
                      "发起带此连接密钥的 GET 请求。请按服务商说明填写路径和返回字段，不要填密钥。",
                    )}
                  </small>
                  <div className="two">
                    <input
                      aria-label={uiText("余额路径")}
                      value={f.path}
                      onChange={(e) =>
                        services({
                          ...service,
                          [id]: { ...f, path: e.target.value },
                        })
                      }
                    />
                    <input
                      aria-label={uiText("数值字段")}
                      value={f.field}
                      onChange={(e) =>
                        services({
                          ...service,
                          [id]: { ...f, field: e.target.value },
                        })
                      }
                    />
                  </div>
                  <div className="two">
                    <label>
                      {uiText("余额单位")}
                      <input
                        maxLength={12}
                        value={f.unit || ""}
                        onChange={(e) =>
                          services({
                            ...service,
                            [id]: { ...f, unit: e.target.value },
                          })
                        }
                      />
                    </label>
                    <label>
                      {uiText("换算乘数")}
                      <input
                        type="number"
                        step="any"
                        value={f.multiplier ?? 1}
                        onChange={(e) =>
                          services({
                            ...service,
                            [id]: { ...f, multiplier: +e.target.value },
                          })
                        }
                      />
                    </label>
                  </div>
                  <div className="bar">
                    {button(async () => {
                      if ((f.multiplier ?? 1) <= 0)
                        throw Error(uiText("请填写正的换算乘数"));
                      const value = await api<number>("balance", { id, ...f });
                      await save("services", { ...service, [id]: f });
                      note(
                        uiText("余额 ") +
                          (+value * (f.multiplier ?? 1)).toLocaleString() +
                          " " +
                          (f.unit || ""),
                      );
                    }, uiText("查询并保存"))}
                  </div>
                </>
              )}
              {chatgptConnection && (
                <>
                  {(p.member || billing[id]?.email || quota?.account.email) && (
                    <WebsiteUsage
                      key={[
                        id,
                        localProfile,
                        quota?.account.email,
                        billing[id]?.email,
                      ].join("-")}
                      expected={
                        quota?.account.email || billing[id]?.email || ""
                      }
                    />
                  )}
                  {(!p || p.url === "https://api.openai.com/v1") && (
                    <>
                      <h3>{uiText("ChatGPT 会员 · Codex")}</h3>
                      {p?.url === "https://api.openai.com/v1" && (
                        <label className="check">
                          <input
                            type="checkbox"
                            disabled={pending}
                            checked={!!localProfile}
                            onChange={(e) => {
                              account(undefined);
                              setSeparate(e.target.checked);
                            }}
                          />
                          {uiText(
                            "此连接使用独立的 Codex 登录目录，便于切换账号",
                          )}
                        </label>
                      )}
                      {localProfile ? (
                        <small>
                          {uiText(
                            "只影响当前连接的独立登录。移除连接前可在下方退出。",
                          )}
                        </small>
                      ) : (
                        <small>
                          {uiText(
                            "当前使用本机默认 Codex 账号。登录会改变本机 CLI 的登录状态。",
                          )}
                        </small>
                      )}
                      <small>
                        {uiText(
                          "使用本机 Codex CLI 登录。请在官方浏览器页面完成授权。会员会话通过 Codex 发送，使用独立的临时线程。单独搜索可使用会员连接。绘图、语音和跨连接工具按 API 服务计费。",
                        )}
                      </small>
                      <div className="bar">
                        {button(async () => {
                          account(await api<Quota>("login", { localProfile }));
                          rekey(crypto.randomUUID());
                        }, uiText("使用 ChatGPT 继续"))}
                        <button
                          disabled={pending}
                          onClick={() =>
                            void run(async () => {
                              account(
                                await api<Quota>("quota", { localProfile }),
                              );
                              rekey(crypto.randomUUID());
                            })
                          }
                        >
                          {uiText("读取当前账号额度")}
                        </button>
                        {localProfile && (
                          <button
                            disabled={pending}
                            onClick={() =>
                              void run(async () => {
                                if (
                                  await confirm(
                                    uiText("仅退出当前连接的独立 Codex 登录？"),
                                    {
                                      title: uiText("退出当前账号"),
                                      confirmLabel: uiText("退出登录"),
                                    },
                                  )
                                ) {
                                  await api("memberLogout", {
                                    localProfile,
                                    confirmed: true,
                                  });
                                  account(undefined);
                                  quotas.delete(id);
                                  window.dispatchEvent(
                                    new Event("quota-updated"),
                                  );
                                  note(uiText("已退出此连接的独立登录"));
                                }
                              })
                            }
                          >
                            {uiText("退出独立登录")}
                          </button>
                        )}
                      </div>
                      {quota && (
                        <>
                          <div className="bar">
                            {button(
                              async () =>
                                setMemberModels(
                                  await api<string[]>("memberModels", {
                                    localProfile,
                                    account: quota.account,
                                  }),
                                ),
                              uiText("读取会员模型"),
                            )}
                            {!!memberModels.length && (
                              <select
                                aria-label={uiText("会员模型")}
                                value=""
                                onChange={async (e) => {
                                  const model = e.target.value;
                                  if (
                                    model &&
                                    p &&
                                    (await confirm(
                                      uiText("将连接 ") +
                                        p.name +
                                        uiText(" 的默认模型改为 ") +
                                        model +
                                        "？",
                                      {
                                        title: uiText("更改默认模型"),
                                        confirmLabel: uiText("更改模型"),
                                      },
                                    ))
                                  ) {
                                    await api("saveProfile", {
                                      ...p,
                                      remember: !!p.remember,
                                      model,
                                    });
                                    saved();
                                  }
                                }}
                              >
                                <option value="">
                                  {uiText("选择会员模型")}
                                </option>
                                {memberModels.map((m) => (
                                  <option key={m}>{m}</option>
                                ))}
                              </select>
                            )}
                          </div>
                          <b>
                            {quota.account.email} · {quota.account.planType}
                          </b>
                          {[
                            quota.limits.rateLimits?.primary,
                            quota.limits.rateLimits?.secondary,
                          ].map(
                            (x, i) =>
                              x && (
                                <div key={i}>
                                  <small>
                                    {x.windowDurationMins
                                      ? x.windowDurationMins +
                                        uiText(" 分钟周期")
                                      : uiText("额度")}{" "}
                                    {uiText("· 已用")} {x.usedPercent}%{" "}
                                    {x.resetsAt
                                      ? " · " +
                                        new Date(
                                          1000 * x.resetsAt,
                                        ).toLocaleString() +
                                        uiText(" 重置")
                                      : ""}
                                  </small>
                                  <progress value={x.usedPercent} max={100} />
                                </div>
                              ),
                          )}
                          {!!quota.limits.rateLimitResetCredits
                            ?.availableCount && (
                            <div className="bar">
                              <small>
                                {uiText("可用重置")}{" "}
                                {
                                  quota.limits.rateLimitResetCredits
                                    .availableCount
                                }{" "}
                                {uiText("次")}
                              </small>
                              <button
                                disabled={pending}
                                onClick={() =>
                                  void run(async () => {
                                    if (
                                      await confirm(
                                        uiText("确定为 ") +
                                          quota.account.email +
                                          uiText(
                                            " 消耗 1 次重置额度？此操作无法撤回。",
                                          ),
                                        {
                                          title: uiText("重置使用额度"),
                                          confirmLabel:
                                            uiText("消耗次数并重置"),
                                          tone: "danger",
                                        },
                                      )
                                    ) {
                                      await api("resetQuota", {
                                        localProfile,
                                        account: quota.account,
                                        snapshot: quota.limits,
                                        requestId: resetKey,
                                        confirm: true,
                                      });
                                      account(undefined);
                                      note(
                                        uiText("已申请重置，请重新读取额度"),
                                      );
                                    }
                                  })
                                }
                              >
                                {uiText("使用 1 次重置")}
                              </button>
                            </div>
                          )}
                        </>
                      )}
                      {p?.url === "https://api.openai.com/v1" && (
                        <>
                          <small>
                            {uiText("已绑定账号")}{" "}
                            {billing[id]?.email || uiText("无")}
                            {uiText("。切换会员前先读取当前账号额度。")}
                          </small>
                          <select
                            value={billing[id]?.mode || "api"}
                            onChange={(e) =>
                              bill({
                                ...billing,
                                [id]: {
                                  mode: e.target.value,
                                  email: quota?.account.email || "",
                                  isolated: !!localProfile,
                                },
                              })
                            }
                          >
                            <option value="api">{uiText("仅 API")}</option>
                            <option value="member">
                              {uiText("仅使用会员对话")}
                            </option>
                            <option value="fallback">
                              {uiText("API 余额用尽后使用会员")}
                            </option>
                          </select>
                          <div className="bar">
                            {button(async () => {
                              const mode = billing[id]?.mode || "api";
                              if (mode !== "api" && !quota)
                                throw Error(uiText("请先读取当前会员账号"));
                              const b = {
                                ...billing,
                                [id]: {
                                  mode,
                                  email:
                                    mode === "api" ? "" : quota!.account.email,
                                  isolated: !!localProfile,
                                },
                              };
                              await save("billing", b);
                              bill(b);
                              saved();
                            }, uiText("保存额度来源"))}
                          </div>
                        </>
                      )}
                    </>
                  )}
                </>
              )}
            </>
          )}
        </div>
      )}
      {(pending || result) && (
        <div role="status" className="feedback">
          {pending ? uiText("处理中…") : result}
        </div>
      )}
    </>
  );
  return embedded ? (
    <div className="controlEmbedded">{content}</div>
  ) : (
    <Modal title={uiText("工具与计价")} close={close} wide>
      {content}
    </Modal>
  );
}
