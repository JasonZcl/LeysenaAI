import { uiText } from "./language.ts";
import type { Msg } from "./core";
import type { ActiveChat } from "./sidebar-activity";

// Each visit owns its reader, including consecutive visits to the same chat.
// A finish event arriving during an earlier read must cause one final read.
export function messageReader(
  read: () => Promise<Msg[]>,
  publish: (rows: Msg[] | undefined, error: string) => void,
) {
  let pending: Promise<void> | undefined;
  let dirty = false;
  let closed = false;
  async function drain() {
    try {
      do {
        dirty = false;
        let rows: Msg[];
        try {
          rows = await read();
        } catch (e) {
          // Even a synchronous failure must let refresh() set pending
          // before the finally block clears it for the next attempt.
          await Promise.resolve();
          if (!closed && !dirty)
            publish(undefined, String(e || uiText("暂时无法读取消息")));
          continue;
        }
        if (!closed) publish(rows, "");
      } while (!closed && dirty);
    } finally {
      pending = undefined;
    }
  }
  return {
    refresh() {
      if (closed) return Promise.resolve();
      if (pending) {
        dirty = true;
        return pending;
      }
      pending = drain();
      return pending;
    },
    close() {
      closed = true;
    },
  };
}

export type ActiveTurn = {
  id: string;
  mid: number;
  sequence: number;
  idleMs?: number;
  paused: boolean;
  stopping: boolean;
};

// Reconcile only IDs and control state. No message text or tool results are
// fetched on a healthy heartbeat, even with many conversations running.
export function missedTurns(
  known: ActiveChat[],
  paused: string[],
  live: ActiveTurn[],
  selected: string,
  running?: number,
) {
  const active = new Map(live.map((turn) => [turn.id, turn]));
  const ended = known.filter((turn) => active.get(turn.id)?.mid !== turn.mid);
  const reload = !!selected && active.get(selected)?.mid !== running;
  if (
    reload &&
    running &&
    !ended.some((turn) => turn.id === selected && turn.mid === running)
  )
    return {
      reload,
      refresh: true,
      finished: [...ended, { id: selected, mid: running }],
    };
  const refresh =
    reload ||
    ended.length > 0 ||
    live.length !== known.length ||
    known.some((turn) => {
      const current = active.get(turn.id)!;
      return (
        current.paused !== paused.includes(turn.id) ||
        current.stopping !== !!turn.stopping
      );
    });
  return { reload, refresh, finished: ended };
}
