// One in-flight import per feature, shared by every visible instance. Subscribe
// only after mounting, and let an explicit retry recover from an import error.
export function deferredModule<T>(load: () => Promise<T>) {
  type Snapshot =
    { status: "pending" | "failed" } | { status: "ready"; value: T };
  const subscribers = new Set<() => void>();
  let snapshot: Snapshot = { status: "pending" };
  let loading = false;

  function publish(next: Snapshot) {
    snapshot = next;
    for (const notify of subscribers) notify();
  }

  async function start() {
    if (loading || snapshot.status === "ready") return;
    loading = true;
    if (snapshot.status === "failed") publish({ status: "pending" });
    let next: Snapshot;
    try {
      next = { status: "ready", value: await load() };
    } catch {
      next = { status: "failed" };
    }
    loading = false;
    publish(next);
  }

  return {
    subscribe(notify: () => void) {
      subscribers.add(notify);
      if (snapshot.status === "pending") void start();
      return () => subscribers.delete(notify);
    },
    read: () => snapshot,
    retry: start,
  };
}
