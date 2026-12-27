import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { CornerDownLeft, ListEnd, Pencil, X } from "lucide-react";
import { api } from "./core";
import type { QueuedRow } from "./followups";
import "./followups.css";

const interruptHint =
  "停止当前任务，优先发送这条消息。已完成的操作不会撤销，其他排队消息将保留待确认。";

export function FollowupQueue({
  id,
  mid,
  disabled,
  edit,
  info,
}: {
  id: string;
  mid?: number;
  disabled: boolean;
  edit: (item: number) => Promise<void>;
  info: (message: string) => void;
}) {
  const [rows, setRows] = useState<QueuedRow[]>([]);
  useEffect(() => {
    let active = true;
    let version = 0;
    const refresh = () => {
      const current = ++version;
      void api<QueuedRow[]>("outbox", { id }).then(
        (value) => {
          if (active && current === version) setRows(value);
        },
        (error) => {
          if (active && current === version) info(String(error));
        },
      );
    };
    const unlisten = listen<string>("outbox-changed", (event) => {
      if (active && event.payload === id) refresh();
    });
    void unlisten.then(() => {
      if (active) refresh();
    });
    window.addEventListener("focus", refresh);
    return () => {
      active = false;
      window.removeEventListener("focus", refresh);
      void unlisten.then((fn) => fn());
    };
  }, [id, mid, info]);
  if (!rows.length) return null;
  return (
    <section className="followupQueue" aria-label="待发消息" aria-live="polite">
      {rows.map((row, index) => {
        const label = row.reason
          ? "未发送"
          : row.interrupt
            ? "优先发送"
            : "排队 " + (index + 1);
        const title = row.body || "仅附件";
        return (
          <div
            key={row.id}
            className={"followupItem" + (row.reason ? " held" : "")}
            data-item={row.id}
          >
            <span className="followupState">{label}</span>
            <div className="followupText" title={title}>
              <span>{title}</span>
              {row.reason && <small>{row.reason}，可取回后发送</small>}
            </div>
            {!!row.attachments && <small>{row.attachments} 个附件</small>}
            {!!mid && !row.reason && !row.interrupt && (
              <button
                className="prioritizeQueued"
                title={interruptHint}
                aria-label={"停止并发送 " + title}
                disabled={disabled}
                onClick={() =>
                  void api("prioritizeQueued", { id, mid, item: row.id }).catch(
                    (error) => info(String(error)),
                  )
                }
              >
                停止并发送
              </button>
            )}
            <button
              title="取回编辑"
              aria-label={"取回编辑 " + title}
              disabled={disabled}
              onClick={() => void edit(row.id)}
            >
              <Pencil />
            </button>
            <button
              title="移除待发消息"
              aria-label={"移除待发消息 " + title}
              disabled={disabled}
              onClick={() =>
                void api("removeQueued", { id, item: row.id }).catch((error) =>
                  info(String(error)),
                )
              }
            >
              <X />
            </button>
          </div>
        );
      })}
    </section>
  );
}

export function FollowupActions({
  disabled,
  blocked,
  send,
}: {
  disabled: boolean;
  blocked: string;
  send: (interrupt?: boolean) => Promise<void>;
}) {
  return (
    <div className="followupActions">
      {blocked ? (
        <small role="status">{blocked}</small>
      ) : (
        <>
          <button
            id="interrupt-send"
            disabled={disabled}
            title={interruptHint}
            onClick={() => void send(true)}
          >
            停止并发送
          </button>
          <button
            id="queue-send"
            disabled={disabled}
            title="本轮成功后按顺序发送 · Enter"
            onClick={() => void send()}
          >
            <ListEnd />
            排队发送
            <CornerDownLeft />
          </button>
        </>
      )}
    </div>
  );
}
