type Listener = () => void;
type Snapshot = { sequence: number; body: string };
type ReadSnapshot = (id: string, mid: number) => Promise<Snapshot | null>;

type StreamEntry = {
  body: string;
  listeners: Set<Listener>;
  finished: boolean;
  sequence: number;
  wanted: number;
  quietMs: number;
  syncing?: boolean;
  deferred?: boolean;
  queued?: Map<number, string>;
};

// Keep only identifiers, not reply text, to reject late IPC events.
const RECENT_FINISHES = 256;

export class ChatStreams {
  private readonly entries = new Map<string, StreamEntry>();
  private readonly finished = new Set<string>();
  private readonly snapshot?: ReadSnapshot;

  constructor(snapshot?: ReadSnapshot) {
    this.snapshot = snapshot;
  }

  private entry(key: string): StreamEntry {
    let entry = this.entries.get(key);
    if (!entry) {
      entry = {
        body: "",
        listeners: new Set(),
        finished: false,
        sequence: 0,
        wanted: 0,
        quietMs: 0,
      };
      this.entries.set(key, entry);
    }
    return entry;
  }

  read(id: string, mid: number): string {
    return this.entries.get(`${mid}:${id}`)?.body ?? "";
  }

  quietTime(id: string, mid: number): number {
    return this.entries.get(`${mid}:${id}`)?.quietMs ?? 0;
  }

  subscribe(id: string, mid: number, notify: Listener): () => void {
    const key = `${mid}:${id}`;
    if (this.finished.has(key) && !this.entries.has(key)) return () => {};
    const entry = this.entry(key);
    entry.listeners.add(notify);
    entry.deferred = false;
    void this.recover(id, mid, entry);
    return () => {
      entry.listeners.delete(notify);
      // A virtualized row can go offscreen or its chat can be in the background.
      // Keep live text for remount, but release completed replies immediately.
      if (
        !entry.listeners.size &&
        (entry.finished || (!entry.body && !entry.wanted)) &&
        this.entries.get(key) === entry
      ) {
        this.entries.delete(key);
      }
    };
  }

  append(id: string, mid: number, chunk: string, sequence?: number): void {
    if (!id || !mid || !chunk) return;
    const key = `${mid}:${id}`;
    if (this.finished.has(key)) return;
    const entry = this.entry(key);
    if (entry.finished) return;
    const next = sequence ?? entry.sequence + 1;
    if (next <= entry.sequence) return;
    entry.wanted = Math.max(entry.wanted, next);
    if (next !== entry.sequence + 1) {
      // Never display a suffix on its own. Hold a small burst that might
      // arrive between the native snapshot and its delivery to the webview.
      if (entry.listeners.size) {
        entry.queued ??= new Map();
        if (entry.queued.size < 64) entry.queued.set(next, chunk);
      }
      void this.recover(id, mid, entry);
      return;
    }
    entry.sequence = next;
    entry.body += chunk;
    this.publish(entry);
  }

  private publish(entry: StreamEntry) {
    entry.quietMs = 0;
    const pending = entry.queued;
    if (pending) {
      for (const seq of pending.keys()) {
        if (seq <= entry.sequence) pending.delete(seq);
      }
      while (pending.has(entry.sequence + 1)) {
        entry.sequence++;
        entry.body += pending.get(entry.sequence);
        pending.delete(entry.sequence);
      }
      if (!pending.size) entry.queued = undefined;
    }
    for (const notify of entry.listeners) notify();
  }

  // A heartbeat also catches a missing last chunk during a pause or silence.
  reconcile(id: string, mid: number, sequence: number, idleMs = 0) {
    const key = `${mid}:${id}`;
    if (this.finished.has(key)) return;
    // Don't let a delayed heartbeat reintroduce a hint after a newer chunk.
    // No render or snapshot request is needed while the stream is healthy.
    const current = this.entries.get(key);
    if (
      current &&
      sequence === current.sequence &&
      sequence >= current.wanted
    ) {
      const quietMs = idleMs >= 30_000 ? idleMs : 0;
      if (current.quietMs !== quietMs) {
        current.quietMs = quietMs;
        for (const notify of current.listeners) notify();
      }
    }
    if (!sequence) return;
    const entry = this.entry(key);
    if (sequence <= entry.sequence) return;
    entry.wanted = Math.max(entry.wanted, sequence);
    entry.deferred = false;
    void this.recover(id, mid, entry);
  }

  private async recover(id: string, mid: number, entry: StreamEntry) {
    if (
      !this.snapshot ||
      entry.syncing ||
      entry.deferred ||
      entry.finished ||
      !entry.listeners.size ||
      entry.sequence >= entry.wanted
    )
      return;
    entry.syncing = true;
    try {
      const latest = await this.snapshot(id, mid);
      if (entry.finished || this.entries.get(`${mid}:${id}`) !== entry) return;
      if (!latest || latest.sequence <= entry.sequence) {
        entry.deferred = entry.sequence < entry.wanted;
        return;
      }
      entry.body = latest.body;
      entry.sequence = latest.sequence;
      this.publish(entry);
    } catch {
      // A failed IPC read must not cause a new request on every token.
      entry.deferred = true;
    } finally {
      entry.syncing = false;
    }
  }

  finish(id: string, mid: number): void {
    if (!id || !mid) return;
    const key = `${mid}:${id}`;
    this.finished.add(key);
    if (this.finished.size > RECENT_FINISHES) {
      const oldest = this.finished.values().next();
      if (!oldest.done) this.finished.delete(oldest.value);
    }
    const entry = this.entries.get(key);
    if (!entry) return;
    // Do not flash an empty placeholder while the final SQLite row is in flight.
    entry.finished = true;
    entry.queued = undefined;
    if (!entry.listeners.size) this.entries.delete(key);
  }
}
