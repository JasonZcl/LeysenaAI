import { feedback } from "./native-feedback";
import { uiText } from "./language";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import {
  ChevronDown,
  ChevronUp,
  CornerDownLeft,
  CornerUpLeft,
  ListEnd,
  Pencil,
  SquareArrowUp,
  X,
} from "lucide-react";
import { api } from "./core";
import { QueuedEditor, type QueuedText } from "./QueuedEditor";
import {
  waitingQueue,
  type FollowupAction,
  type FollowupMode,
  type QueuedRow,
} from "./followups";
import "./followups.css";

const interruptHint =
  "停止当前任务，优先发送这条消息。已完成的操作不会撤销，其他排队消息将保留待确认。";
const steerHint =
  "在本轮继续，保留已完成的工作。旧审批会失效，已启动的操作继续运行。";

export function FollowupQueue({
  id,
  mid,
  steerable,
  paused,
  disabled,
  edit,
  info,
}: {
  id: string;
  mid?: number;
  steerable: boolean;
  paused: boolean;
  disabled: boolean;
  edit: (item: number) => Promise<void>;
  info: (message: string) => void;
}) {
  const [rows, setRows] = useState<QueuedRow[]>([]);
  const [folded, setFolded] = useState(false);
  const listId = useId();
  const [pending, setPending] = useState(false);
  const [editor, setEditor] = useState<QueuedText>();
  const list = useRef<HTMLDivElement>(null);
  const previous = useRef(rows);
  const moving = useRef<number | null>(null);
  const restore = useRef<number | null>(null);
  const mounted = useRef(false);
  const submitting = useRef(false);
  const reload = useRef<() => void>(() => {});
  useLayoutEffect(() => {
    const before = previous.current;
    previous.current = rows;
    const container = list.current;
    if (!container || container.hidden || !before.length) return;
    // Only scroll this queue. scrollIntoView can also move the conversation
    // or a surrounding project pane while the user is reading.
    const added = rows.find(
      (row) =>
        !before.some((old) => old.id === row.id && old.target === row.target),
    );
    const target = moving.current ?? added?.id;
    moving.current = null;
    if (target == null) return;
    const item = container.querySelector('[data-item="' + target + '"]');
    if (!item) return;
    const { top, bottom } = item.getBoundingClientRect();
    const bounds = container.getBoundingClientRect();
    if (top < bounds.top) container.scrollTop += top - bounds.top;
    else if (bottom > bounds.bottom)
      container.scrollTop += bottom - bounds.bottom;
  }, [rows]);
  useLayoutEffect(() => {
    if (editor || restore.current == null) return;
    list.current
      ?.querySelector<HTMLButtonElement>(
        '[data-item="' + restore.current + '"] button.followupText',
      )
      ?.focus({ preventScroll: true });
    restore.current = null;
  }, [editor]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    let active = true;
    let version = 0;
    const refresh = () => {
      const current = ++version;
      void api<QueuedRow[]>("outbox", { id }).then(
        (value) => {
          if (!active || current !== version) return;
          setRows(value);
          if (value.length < 2) setFolded(false);
        },
        (error) => {
          if (active && current === version) info(feedback(String(error)));
        },
      );
    };
    reload.current = refresh;
    const unlisten = listen<string>("outbox-changed", (event) => {
      if (active && event.payload === id) refresh();
    }).catch((error) => {
      if (active) info(feedback(String(error)));
    });
    void unlisten.then(() => {
      if (active) refresh();
    });
    window.addEventListener("focus", refresh);
    return () => {
      active = false;
      window.removeEventListener("focus", refresh);
      reload.current = () => {};
      void unlisten.then((fn) => fn?.());
    };
  }, [id, mid, info]);
  if (!rows.length && !editor) return null;
  const queue = waitingQueue(rows, mid);
  const locked = disabled || pending;
  const held = rows.filter((row) => row.reason).length;
  const applying = rows.filter(
    (row) => !row.reason && row.target === "current",
  ).length;
  function move(index: number, direction: -1 | 1) {
    const from = queue[index],
      to = queue[index + direction];
    if (!from || !to || locked || submitting.current) return;
    moving.current = from.id;
    const [left, right] = direction < 0 ? [to, from] : [from, to];
    void update("moveQueued", left.id, right.id);
  }
  async function update(
    op:
      | "moveQueued"
      | "removeQueued"
      | "prioritizeQueued"
      | "steer"
      | "openQueuedText",
    item: number,
    next?: number,
  ) {
    if (disabled || submitting.current || editor) return;
    submitting.current = true;
    setPending(true);
    try {
      if (op === "openQueuedText") {
        const value = await api<Omit<QueuedText, "item">>(op, { id, item });
        if (mounted.current) setEditor({ item, ...value });
        else await api("closeQueuedText", { id, item, token: value.token });
      } else await api(op, { id, mid, item, next });
    } catch (error) {
      moving.current = null;
      info(feedback(String(error)));
      reload.current();
    } finally {
      submitting.current = false;
      setPending(false);
    }
  }
  return (
    <section
      className="followupPanel"
      aria-label={uiText("待发消息")}
      aria-live="polite"
    >
      {rows.length > 1 && (
        <button
          type="button"
          className="followupToggle"
          aria-expanded={!folded}
          aria-controls={listId}
          onClick={() => setFolded(!folded)}
        >
          <ListEnd />
          <span>
            {uiText("待发消息 ·")} {rows.length}
          </span>
          {!!applying && (
            <span>
              {applying} {uiText("条补充本轮")}
            </span>
          )}
          {!!held && (
            <span className="followupHeld">
              {held} {uiText("条未发送")}
            </span>
          )}
          {folded ? <ChevronDown /> : <ChevronUp />}
        </button>
      )}
      <div
        ref={list}
        id={listId}
        className="followupQueue"
        hidden={folded && rows.length > 1}
      >
        {rows.map((row) => {
          const index = queue.indexOf(row);
          const current = !row.reason && row.target === "current";
          const label = row.reason
            ? uiText("未发送")
            : current
              ? uiText("本轮补充")
              : row.interrupt
                ? uiText("优先发送")
                : index < 0
                  ? uiText("待发送")
                  : uiText("排队 ") + (index + 1);
          const title = row.body || uiText("仅附件");
          return (
            <div
              key={row.id}
              className={"followupItem" + (row.reason ? " held" : "")}
              data-item={row.id}
            >
              <span className="followupState">{label}</span>
              {index >= 0 || row.reason ? (
                <button
                  type="button"
                  className="followupText"
                  title={uiText("查看或编辑待发消息")}
                  aria-label={uiText("编辑待发消息 ") + title}
                  disabled={locked}
                  onClick={() => void update("openQueuedText", row.id)}
                >
                  <span>{title}</span>
                  {row.reason && (
                    <small>
                      {feedback(row.reason)}
                      {uiText("，可取回后发送")}
                    </small>
                  )}
                </button>
              ) : (
                <div className="followupText" title={title}>
                  <span>{title}</span>
                  {current && (
                    <small>
                      {paused
                        ? uiText("继续任务后加入")
                        : uiText("等待加入下一次模型请求")}
                    </small>
                  )}
                </div>
              )}
              {!!row.attachments && (
                <small>
                  {row.attachments} {uiText("个附件")}
                </small>
              )}
              {index >= 0 && queue.length > 1 && (
                <div className="followupMove">
                  <button
                    title={uiText("上移")}
                    aria-label={uiText("上移 ") + title}
                    disabled={locked || index === 0}
                    onClick={() => move(index, -1)}
                  >
                    <ChevronUp />
                  </button>
                  <button
                    title={uiText("下移")}
                    aria-label={uiText("下移 ") + title}
                    disabled={locked || index === queue.length - 1}
                    onClick={() => move(index, 1)}
                  >
                    <ChevronDown />
                  </button>
                </div>
              )}
              {index >= 0 && steerable && row.target === "either" && (
                <button
                  className="steerQueued"
                  title={uiText("补充本轮 · ") + uiText(steerHint)}
                  aria-label={uiText("补充本轮 ") + title}
                  disabled={locked}
                  onClick={() => void update("steer", row.id)}
                >
                  <CornerUpLeft />
                  <span>{uiText("补充本轮")}</span>
                </button>
              )}
              {index >= 0 && (
                <button
                  className="prioritizeQueued"
                  title={uiText(interruptHint)}
                  aria-label={uiText("停止并发送 ") + title}
                  disabled={locked}
                  onClick={() => void update("prioritizeQueued", row.id)}
                >
                  <SquareArrowUp />
                  <span>{uiText("停止并发送")}</span>
                </button>
              )}
              {!current && (
                <>
                  <button
                    title={uiText("取回编辑")}
                    aria-label={uiText("取回编辑 ") + title}
                    disabled={locked}
                    onClick={() => void edit(row.id)}
                  >
                    <Pencil />
                  </button>
                  <button
                    title={uiText("移除待发消息")}
                    aria-label={uiText("移除待发消息 ") + title}
                    disabled={locked}
                    onClick={() => void update("removeQueued", row.id)}
                  >
                    <X />
                  </button>
                </>
              )}
            </div>
          );
        })}
      </div>
      {editor && (
        <QueuedEditor
          id={id}
          original={editor}
          reason={rows.find((row) => row.id === editor.item)?.reason}
          onClose={(error) => {
            restore.current = editor.item;
            setEditor(undefined);
            reload.current();
            if (error) info(error);
          }}
        />
      )}
    </section>
  );
}

export function FollowupActions({
  disabled,
  blocked,
  canSteer,
  primary,
  modifier,
  send,
}: {
  disabled: boolean;
  blocked: string;
  canSteer: boolean;
  primary: FollowupMode;
  modifier: string;
  send: (action: FollowupAction) => Promise<void>;
}) {
  const modes: FollowupMode[] = !canSteer
    ? ["queue"]
    : primary === "queue"
      ? ["steer", "queue"]
      : ["queue", "steer"];
  return (
    <div className="followupActions">
      {blocked ? (
        <small role="status">{blocked}</small>
      ) : (
        <>
          <button
            id="interrupt-send"
            disabled={disabled}
            title={uiText(interruptHint)}
            onClick={() => void send("interrupt")}
          >
            {uiText("停止并发送")}
          </button>
          {modes.map((mode) => {
            const selected = mode === primary;
            const Icon = mode === "steer" ? CornerUpLeft : ListEnd;
            const label =
              mode === "steer" ? uiText("补充本轮") : uiText("排队发送");
            const hint =
              mode === "steer"
                ? uiText(steerHint)
                : uiText("本轮成功后按顺序发送");
            const key = selected ? "Enter" : modifier + "Enter";
            return (
              <button
                key={mode}
                id={mode + "-send"}
                className={selected ? "followupPrimary" : undefined}
                disabled={disabled}
                title={hint + " · " + key}
                aria-label={label}
                aria-keyshortcuts={
                  selected
                    ? "Enter"
                    : modifier === "⌘"
                      ? "Meta+Enter"
                      : "Control+Enter"
                }
                onClick={() => void send(mode)}
              >
                <Icon />
                {label}
                <kbd aria-hidden="true">
                  {!selected && modifier}
                  <CornerDownLeft />
                </kbd>
              </button>
            );
          })}
        </>
      )}
    </div>
  );
}
