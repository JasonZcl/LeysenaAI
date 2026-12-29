import { uiText } from "./language.ts";
import { elapsedTime, type ProjectProgress } from "./project-progress.ts";

export type ChildCounters = Record<number, ProjectProgress>;
type Observer = () => void;
type Channel = {
  listeners: Set<Observer>;
  counters: ChildCounters;
  pending: boolean;
  dispose: () => void;
};

// One live read per visible parent, even with many child rows or when the
// transcript and the summary drawer are showing the same batch together.
export class ChildProgressStore {
  private readonly channels = new Map<number, Channel>();
  private readonly read: (mid: number) => Promise<ChildCounters>;
  private readonly schedule: (refresh: Observer) => () => void;

  constructor(
    read: (mid: number) => Promise<ChildCounters>,
    schedule: (refresh: Observer) => () => void,
  ) {
    this.read = read;
    this.schedule = schedule;
  }

  snapshot(mid: number, id: number) {
    return this.channels.get(mid)?.counters[id];
  }

  subscribe(mid: number, listener: Observer) {
    let channel = this.channels.get(mid);
    if (!channel) {
      const current: Channel = {
        listeners: new Set(),
        counters: {},
        pending: false,
        dispose: () => {},
      };
      channel = current;
      this.channels.set(mid, current);
      const refresh = async () => {
        if (current.pending || this.channels.get(mid) !== current) return;
        current.pending = true;
        try {
          current.counters = await this.read(mid);
        } catch {
          // Never display a stale waiting time as a live observation.
          current.counters = {};
        } finally {
          current.pending = false;
        }
        if (this.channels.get(mid) === current) {
          for (const notify of current.listeners) notify();
        }
      };
      current.dispose = this.schedule(refresh);
      void refresh();
    }
    channel.listeners.add(listener);
    return () => {
      channel.listeners.delete(listener);
      if (!channel.listeners.size && this.channels.get(mid) === channel) {
        this.channels.delete(mid);
        channel.dispose();
      }
    };
  }
}

export function childProgressLabel(progress?: ProjectProgress) {
  if (!progress?.call || progress.paused || progress.phase === "processing")
    return "";
  const count = uiText("第 {0} 次调用", progress.call);
  const waiting = elapsedTime(progress.idleMs ?? progress.elapsedMs);
  if (progress.phase === "receiving") {
    const chars =
      progress.receivedChars.toLocaleString("zh-CN") + uiText(" 字符");
    return (progress.idleMs ?? 0) >= 30_000
      ? uiText("已收 {0} · {1} 无新内容", chars, waiting)
      : uiText("接收中 · {0} · {1}", chars, count);
  }
  return uiText("等待模型 {0} · {1}", waiting, count);
}
