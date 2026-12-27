import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import { api, type Msg } from "./core";
import { prepareTimeline } from "./deferred-ui";
import { messageReader, missedTurns, type ActiveTurn } from "./chat-sync";
import type { ActiveChat } from "./sidebar-activity";
import type { ChatStreams } from "./chat-stream";

export function useChatFeed() {
  const [messages, loadMessages] = useState<Msg[]>([]);
  const [status, setStatus] = useState<{ loading?: boolean; error?: string }>(
    {},
  );
  const reader = useRef<{
    id: string;
    query: ReturnType<typeof messageReader>;
  } | null>(null);
  useEffect(() => () => reader.current?.query.close(), []);

  const reload = useCallback(async (id: string) => {
    const current = reader.current;
    if (!current || current.id !== id) return;
    setStatus((previous) =>
      previous.error ? { ...previous, loading: true } : previous,
    );
    await current.query.refresh();
  }, []);

  const openMessages = useCallback((id: string) => {
    reader.current?.query.close();
    reader.current = null;
    loadMessages([]);
    setStatus({ loading: !!id });
    if (!id) return;
    prepareTimeline();
    const query = messageReader(
      () => api<Msg[]>("messages", { id }),
      (rows, error) => {
        if (rows) loadMessages(rows);
        setStatus({ error });
      },
    );
    reader.current = { id, query };
    void query.refresh();
  }, []);
  return { messages, loadMessages, openMessages, reload, status };
}

// WebViews can be suspended or reloaded while a native request is running.
// Use a small in-memory snapshot to catch a missed completion or control event.
export function useActiveTurnSync(
  meta: { activity?: ActiveChat[]; paused: string[] },
  id: string,
  running: number | undefined,
  streams: ChatStreams,
  recover: (missed: ReturnType<typeof missedTurns>) => Promise<void>,
) {
  const watching = !!running || !!meta.activity?.length;
  const snapshot = useEffectEvent(() => ({ meta, id, running }));
  const reconcile = useEffectEvent(recover);
  useEffect(() => {
    let closed = false;
    let pending = false;
    async function check(event?: Event) {
      // A window can regain focus before WebKit updates visibilityState.
      // Always honor that single signal, but never poll a hidden window.
      if (closed || pending || (document.hidden && event?.type !== "focus"))
        return;
      pending = true;
      const before = snapshot();
      try {
        const live = await api<ActiveTurn[]>("activeTurns");
        if (closed) return;
        const current = snapshot();
        const turn = live.find(
          (item) => item.id === current.id && item.mid === current.running,
        );
        if (turn)
          streams.reconcile(
            turn.id,
            turn.mid,
            turn.sequence,
            turn.paused || turn.stopping ? 0 : turn.idleMs,
          );
        if (
          before.meta !== current.meta ||
          before.id !== current.id ||
          before.running !== current.running
        )
          return;
        const missed = missedTurns(
          current.meta.activity ?? [],
          current.meta.paused,
          live,
          current.id,
          current.running,
        );
        // Hold the guard until the actual message page has been read. Focus
        // and visibility signals can arrive while the old row is still live.
        if (missed.refresh) await reconcile(missed);
      } catch {
        // A failed observation is never proof that a task ended.
      } finally {
        pending = false;
      }
    }
    if (running) void check();
    const timer = watching ? window.setInterval(check, 6000) : undefined;
    document.addEventListener("visibilitychange", check);
    window.addEventListener("focus", check);
    return () => {
      closed = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("focus", check);
    };
  }, [watching, id, running, streams]);
}
