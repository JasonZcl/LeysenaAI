import { useState, useEffect, useRef } from "react";
import { api } from "./core";
import { parseUsage, type Reading, type UsageWindow } from "./quota";

type Snapshot = {
  source: "api" | "gateway";
  at: number;
  windows: (UsageWindow & { left?: string; maximum?: string })[];
};
const clock = (at: number) => new Date(at).toLocaleString();
function Meters({ windows }: { windows: Snapshot["windows"] }) {
  const [now, tick] = useState(Date.now);
  useEffect(() => {
    if (!windows.some((x) => x.reset)) return;
    const id = setInterval(() => tick(Date.now()), 1000);
    return () => clearInterval(id);
  }, [windows]);
  return (
    <div className="usageMeters">
      {windows.map((w, i) => {
        const period =
          w.minutes === 300
            ? "5 小时"
            : w.minutes === 10080
              ? "每周"
              : w.minutes
                ? w.minutes + " 分钟"
                : "";
        const title = w.label
          ? w.label + (period ? " · " + period : "")
          : period;
        const seconds = w.reset ? Math.ceil((w.reset - now) / 1000) : 0;
        const remaining =
          seconds >= 3600
            ? Math.floor(seconds / 3600) +
              " 小时 " +
              Math.floor((seconds % 3600) / 60) +
              " 分钟"
            : seconds >= 60
              ? Math.floor(seconds / 60) + " 分钟"
              : seconds + " 秒";
        return (
          <div key={i}>
            <div className="usageHeading">
              <strong>{title}</strong>
              <span>
                剩余 {+(100 - w.used).toFixed(2)}% · 已用 {+w.used.toFixed(2)}%
              </span>
            </div>
            <progress aria-label={title + " 已用"} value={w.used} max={100} />
            {w.maximum && (
              <small>
                剩余 {w.left} / {w.maximum}
              </small>
            )}
            {!!w.reset && (
              <small>
                {clock(w.reset)}{" "}
                {seconds > 0
                  ? "重置 · 还有 " + remaining
                  : "已到重置时间，请重新读取"}
              </small>
            )}
          </div>
        );
      })}
    </div>
  );
}
export function ApiLimits({ id, tick }: { id: string; tick: number }) {
  const [value, set] = useState<Snapshot | null>(null);
  useEffect(() => {
    let active = true;
    api<Snapshot | null>("limits", { id })
      .then((v) => {
        if (active) set(v);
      })
      .catch(() => {
        if (active) set(null);
      });
    return () => {
      active = false;
    };
  }, [id, tick]);
  if (!value) return null;
  return (
    <>
      <h3>{value.source === "gateway" ? "网关用量" : "API 限流"}</h3>
      <small>
        上次请求返回于 {clock(value.at)}，仅供查看。会员额度请在下方单独查询。
      </small>
      <Meters windows={value.windows} />
    </>
  );
}
const url = "https://chatgpt.com/settings/usage";
const site = (mode: string, email = "") =>
  api<string>("website", { mode, email });
export function WebsiteUsage({ expected }: { expected: string }) {
  const [usage, show] = useState<Reading>(),
    [pending, busy] = useState(false),
    [notice, note] = useState(""),
    [paste, edit] = useState(false),
    [value, set] = useState("");
  const alive = useRef(true),
    opened = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (opened.current) void site("close").catch(() => {});
    };
  }, []);
  function display(s: string) {
    const data = parseUsage(s, Date.now(), expected);
    if (!data)
      throw Error(
        "没有识别到一致的额度。请包含 5 小时或每周限额、已用或剩余百分比。",
      );
    show(data);
    edit(false);
    note("");
  }
  async function run(action: string) {
    busy(true);
    note("");
    try {
      switch (action) {
        case "external":
          await api("openExternalLink", { url });
          return;
        case "paste":
          show(undefined);
          try {
            display(value);
          } finally {
            set("");
          }
          return;
        case "read":
          show(undefined);
          display(await site("read", expected));
          return;
        case "close":
          await site("close");
          opened.current = false;
          set("");
          edit(false);
          show(undefined);
          note("官网窗口已关闭，已清空本次读取。");
          return;
        default:
          await site(action);
          opened.current = true;
          if (!alive.current) {
            await site("close");
            return;
          }
          note(
            "请在官网窗口完成登录，等用量显示后回到这里点击「读取当前页」。",
          );
      }
    } catch (e) {
      note(String(e).replace(/^Error: /, ""));
    } finally {
      busy(false);
    }
  }
  const action = (mode: string, label: string) => (
    <button
      className={mode === "read" || mode === "paste" ? "primary" : ""}
      disabled={pending || (mode === "paste" && !value.trim())}
      onClick={() => void run(mode)}
    >
      {label}
    </button>
  );
  return (
    <>
      <h3>ChatGPT 官网用量</h3>
      <small>
        {expected
          ? "请核对网页账号为 " + expected + "。"
          : "请先核对网页账号。"}
        只在点击读取时识别页面上显示的用量，关闭面板会清空结果。读取不会切换对话账号或消耗重置次数。
      </small>
      <div className="bar">
        {action("open", "打开官网")}
        {action("back", "回到用量页")}
        {action("read", "读取当前页")}
        {action("close", "关闭并清空")}
      </div>
      <div className="bar">
        {action("external", "用系统浏览器打开")}
        <button
          disabled={pending}
          onClick={() => {
            edit(!paste);
            set("");
            note("");
          }}
        >
          {paste ? "取消粘贴" : "粘贴额度"}
        </button>
      </div>
      {paste && (
        <>
          <textarea
            rows={4}
            aria-label="官网额度文字"
            spellCheck={false}
            maxLength={65537}
            value={value}
            onChange={(e) => set(e.target.value)}
            placeholder="只粘贴额度文字，例如「每周限额 剩余 92%」。请勿粘贴密码或令牌。"
          />
          <div className="bar">{action("paste", "识别额度")}</div>
        </>
      )}
      {notice && <small role="status">{notice}</small>}
      {usage && (
        <section className="websiteReading">
          <div className="usageHeading">
            <strong>
              {usage.plan} {usage.price}
            </strong>
            <small>{clock(usage.at)} 读取</small>
          </div>
          <Meters windows={usage.windows} />
          {usage.balance != null && <small>积分余额 {usage.balance}</small>}
          {usage.resetCredits != null && (
            <small>可重置 {usage.resetCredits} 次，仅供查看</small>
          )}
        </section>
      )}
    </>
  );
}
