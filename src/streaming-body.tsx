import { uiText } from "./language";
import { useCallback, useSyncExternalStore } from "react";
import type { ChatStreams } from "./chat-stream";
import type { Msg } from "./core";
import { elapsedTime } from "./project-progress";

export function StreamingBody({
  streams,
  chatId,
  message,
  paused,
}: {
  streams: ChatStreams;
  chatId: string;
  message: Msg;
  paused: boolean;
}) {
  const mid = message.id;
  const subscribe = useCallback(
    (notify: () => void) => streams.subscribe(chatId, mid, notify),
    [streams, chatId, mid],
  );
  const body = useSyncExternalStore(subscribe, () => streams.read(chatId, mid));
  const agent = message.tool === "agent";
  const quiet = useSyncExternalStore(subscribe, () =>
    agent || paused ? 0 : streams.quietTime(chatId, mid),
  );

  return (
    <div className="plain">
      {body ||
        message.body ||
        (message.user || agent ? "" : uiText("正在思考…"))}
      {paused ? (
        <small>
          {agent
            ? uiText("已暂停后续步骤 · 已启动的命令仍会继续运行")
            : uiText("已暂停接收 · 服务商可能仍在生成和计费")}
        </small>
      ) : (
        !agent && <i className="cursor" />
      )}
      {quiet > 0 && (
        <small className="quietStream">
          {body || message.body
            ? uiText("已连续 {0} 没有新内容", elapsedTime(quiet))
            : uiText("已等待 {0}，尚未收到回复", elapsedTime(quiet))}
          {uiText("。可以继续等待，或停止后调整要求。")}
        </small>
      )}
    </div>
  );
}
