type Listener = () => void;

type StreamEntry = {
  body: string;
  listeners: Set<Listener>;
  finished: boolean;
};

// Keep only identifiers, not reply text, to reject late IPC events.
const RECENT_FINISHES = 256;

export class ChatStreams {
  private readonly entries = new Map<string, StreamEntry>();
  private readonly finished = new Set<string>();

  private entry(key: string): StreamEntry {
    let entry = this.entries.get(key);
    if (!entry) {
      entry = { body: "", listeners: new Set(), finished: false };
      this.entries.set(key, entry);
    }
    return entry;
  }

  read(id: string, mid: number): string {
    return this.entries.get(`${mid}:${id}`)?.body ?? "";
  }

  subscribe(id: string, mid: number, notify: Listener): () => void {
    const key = `${mid}:${id}`;
    if (this.finished.has(key) && !this.entries.has(key)) return () => {};
    const entry = this.entry(key);
    entry.listeners.add(notify);
    return () => {
      entry.listeners.delete(notify);
      // A virtualized row can go offscreen or its chat can be in the background.
      // Keep live text for remount, but release completed replies immediately.
      if (
        !entry.listeners.size &&
        (entry.finished || !entry.body) &&
        this.entries.get(key) === entry
      ) {
        this.entries.delete(key);
      }
    };
  }

  append(id: string, mid: number, chunk: string): void {
    if (!id || !mid || !chunk) return;
    const key = `${mid}:${id}`;
    if (this.finished.has(key)) return;
    const entry = this.entry(key);
    if (entry.finished) return;
    entry.body += chunk;
    for (const notify of entry.listeners) notify();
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
    if (!entry.listeners.size) this.entries.delete(key);
  }
}
