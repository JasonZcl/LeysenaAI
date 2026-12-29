import { feedback } from "./native-feedback";
import { uiText } from "./language";
import { useState, useEffect, useRef, useLayoutEffect } from "react";
import { api } from "./core";
import { browserBounds } from "./browser-tabs";
import { Modal, useActiveLayer } from "./dialogs";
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
            ? uiText("5 小时")
            : w.minutes === 10080
              ? uiText("每周")
              : w.minutes
                ? w.minutes + uiText(" 分钟")
                : "";
        const title = w.label
          ? w.label + (period ? " · " + period : "")
          : period;
        const seconds = w.reset ? Math.ceil((w.reset - now) / 1000) : 0;
        const remaining =
          seconds >= 3600
            ? Math.floor(seconds / 3600) +
              uiText(" 小时 ") +
              Math.floor((seconds % 3600) / 60) +
              uiText(" 分钟")
            : seconds >= 60
              ? Math.floor(seconds / 60) + uiText(" 分钟")
              : seconds + uiText(" 秒");
        return (
          <div key={i}>
            <div className="usageHeading">
              <strong>{title}</strong>
              <span>
                {uiText("剩余")} {+(100 - w.used).toFixed(2)}
                {uiText("% · 已用")} {+w.used.toFixed(2)}%
              </span>
            </div>
            <progress
              aria-label={title + uiText(" 已用")}
              value={w.used}
              max={100}
            />
            {w.maximum && (
              <small>
                {uiText("剩余")} {w.left} / {w.maximum}
              </small>
            )}
            {!!w.reset && (
              <small>
                {clock(w.reset)}{" "}
                {seconds > 0
                  ? uiText("重置 · 还有 ") + remaining
                  : uiText("已到重置时间，请重新读取")}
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
      <h3>
        {value.source === "gateway" ? uiText("网关用量") : uiText("API 限流")}
      </h3>
      <small>
        {uiText("上次请求返回于")} {clock(value.at)}
        {uiText("，仅供查看。会员额度请在下方单独查询。")}
      </small>
      <Meters windows={value.windows} />
    </>
  );
}
const url = "https://chatgpt.com/settings/usage";
let pendingSite = Promise.resolve();
function site(mode: string, email = "", bounds?: number[]) {
  const next = pendingSite.then(() =>
    api<string>("website", { mode, email, bounds }),
  );
  pendingSite = next.then(
    () => {},
    () => {},
  );
  return next;
}

function UsageViewport({
  ready,
  note,
}: {
  ready: (flag: boolean) => void;
  note: (s: string) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const layer = useActiveLayer();
  useLayoutEffect(
    () => () => {
      void site("close").catch(() => {});
    },
    [],
  );
  useLayoutEffect(() => {
    const element = ref.current!;
    if (!layer.contains(element) || element.closest("[inert]")) {
      void site("hide").catch(() => {});
      return;
    }
    let live = true;
    let previous = "";
    const update = () => {
      const bounds = browserBounds(element);
      if (!bounds[2] || !bounds[3] || previous === bounds.join()) return;
      previous = bounds.join();
      void site("open", "", bounds).then(
        () => {
          if (live) ready(true);
        },
        (e) => {
          if (live) note(feedback(String(e)));
        },
      );
    };
    const observer = new ResizeObserver(update);
    observer.observe(element);
    window.addEventListener("resize", update);
    update();
    return () => {
      live = false;
      observer.disconnect();
      window.removeEventListener("resize", update);
    };
  }, [layer, note, ready]);
  return <div className="usageViewport" ref={ref} />;
}
export function WebsiteUsage({ expected }: { expected: string }) {
  const [usage, show] = useState<Reading>(),
    [pending, busy] = useState(false),
    [notice, note] = useState(""),
    [paste, edit] = useState(false),
    [value, set] = useState("");
  const [visible, present] = useState(false);
  const [ready, setReady] = useState(false);
  const session = useRef(0);
  function dismiss() {
    session.current++;
    setReady(false);
    present(false);
    note("");
  }
  function display(s: string) {
    const data = parseUsage(s, Date.now(), expected);
    if (!data)
      throw Error(
        uiText(
          "没有识别到一致的额度。请包含 5 小时或每周限额、已用或剩余百分比。",
        ),
      );
    show(data);
    edit(false);
    note("");
  }
  async function run(action: string) {
    const target = session.current;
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
        case "read": {
          show(undefined);
          const result = await site("read", expected);
          if (target !== session.current) return;
          display(result);
          dismiss();
          return;
        }
        case "close":
          dismiss();
          set("");
          edit(false);
          show(undefined);
          note(uiText("已清空本次读取。"));
          return;
        case "back":
          await site("back");
          return;
        case "open":
          present(true);
          return;
      }
    } catch (e) {
      if (target === session.current)
        note(feedback(String(e)).replace(/^Error: /, ""));
    } finally {
      busy(false);
    }
  }
  const action = (mode: string, label: string) => (
    <button
      className={mode === "read" || mode === "paste" ? "primary" : ""}
      disabled={
        pending ||
        (mode === "paste" && !value.trim()) ||
        (["read", "back"].includes(mode) && !ready)
      }
      onClick={() => void run(mode)}
    >
      {label}
    </button>
  );
  return (
    <>
      <h3>{uiText("ChatGPT 官网用量")}</h3>
      <small>
        {expected
          ? uiText("请核对网页账号为 ") + expected + "。"
          : uiText("请先核对网页账号。")}
        {uiText(
          "只在点击读取时识别页面上显示的用量，关闭面板会清空结果。读取不会切换对话账号或消耗重置次数。",
        )}
      </small>
      <div className="bar">
        {action("open", uiText("打开官网"))}
        {action("close", uiText("清空读取结果"))}
      </div>
      {visible && (
        <Modal
          title={uiText("ChatGPT 官网用量")}
          className="usageDialog"
          close={dismiss}
        >
          <div className="bar">
            <small role="status">
              {notice ||
                (ready
                  ? uiText("请在下方登录，核对账号和用量后再读取。")
                  : uiText("正在打开官网…"))}
            </small>
            {action("back", uiText("回到用量页"))}
            {action("read", uiText("读取当前页"))}
          </div>
          <UsageViewport ready={setReady} note={note} />
        </Modal>
      )}
      <div className="bar">
        {action("external", uiText("用系统浏览器打开"))}
        <button
          disabled={pending}
          onClick={() => {
            edit(!paste);
            set("");
            note("");
          }}
        >
          {paste ? uiText("取消粘贴") : uiText("粘贴额度")}
        </button>
      </div>
      {paste && (
        <>
          <textarea
            rows={4}
            aria-label={uiText("官网额度文字")}
            spellCheck={false}
            maxLength={65537}
            value={value}
            onChange={(e) => set(e.target.value)}
            placeholder={uiText(
              "只粘贴额度文字，例如「每周限额 剩余 92%」。请勿粘贴密码或令牌。",
            )}
          />
          <div className="bar">{action("paste", uiText("识别额度"))}</div>
        </>
      )}
      {!visible && notice && <small role="status">{notice}</small>}
      {usage && (
        <section className="websiteReading">
          <div className="usageHeading">
            <strong>
              {usage.plan} {usage.price}
            </strong>
            <small>
              {clock(usage.at)} {uiText("读取")}
            </small>
          </div>
          <Meters windows={usage.windows} />
          {usage.balance != null && (
            <small>
              {uiText("积分余额")} {usage.balance}
            </small>
          )}
          {usage.resetCredits != null && (
            <small>
              {uiText("可重置")} {usage.resetCredits} {uiText("次，仅供查看")}
            </small>
          )}
        </section>
      )}
    </>
  );
}
