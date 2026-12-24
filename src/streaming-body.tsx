import { useCallback, useEffect, useSyncExternalStore } from "react";
import type { ChatStreams } from "./chat-stream";
import type { Msg } from "./core";

export function StreamingBody({
  streams,
  chatId,
  message,
  paused,
  follow,
}: {
  streams: ChatStreams;
  chatId: string;
  message: Msg;
  paused: boolean;
  follow?: () => void;
}) {
  const mid = message.id;
  const subscribe = useCallback(
    (notify: () => void) => streams.subscribe(chatId, mid, notify),
    [streams, chatId, mid],
  );
  const body = useSyncExternalStore(subscribe, () => streams.read(chatId, mid));
  const agent = message.tool === "agent";

  useEffect(() => {
    if (!follow || !body) return;
    const frame = requestAnimationFrame(follow);
    return () => cancelAnimationFrame(frame);
  }, [body, follow]);

  return (
    <div className="plain">
      {body || message.body || (message.user || agent ? "" : "正在思考…")}
      {paused ? (
        <small>
          {agent
            ? "已暂停后续步骤 · 已启动的命令仍会继续运行"
            : "已暂停接收 · 服务商可能仍在生成和计费"}
        </small>
      ) : (
        !agent && <i className="cursor" />
      )}
    </div>
  );
}
