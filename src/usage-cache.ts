import { uiText } from "./language.ts";
import type { Profile } from "./core";
import type { ConnectionUsage, localSummary } from "./usage-summary";

export type LocalUsage = ReturnType<typeof localSummary> & {
  unit: string;
  scale: number;
};
type Snapshot = {
  snapshot?: ConnectionUsage;
  local?: LocalUsage;
  remoteError: string;
  localError: boolean;
  loading: boolean;
};
export type UsageEntry = {
  profile: Profile;
  state: Snapshot;
  listeners: Set<() => void>;
  epoch: number;
  remoteRevision: number;
  remoteAt: number;
  remotePending?: Promise<void>;
  localPending?: Promise<void>;
  localRequest: number;
  localRead: number;
  month: string;
  tick: number;
};
const empty = (): Snapshot => ({
  remoteError: "",
  localError: false,
  loading: false,
});
export const usageIdentity = (profile: Profile) =>
  JSON.stringify([
    profile.id,
    profile.url,
    profile.protocol,
    profile.access,
    profile.member,
    profile.family,
    profile.envKey,
  ]);

// Only in-memory data is retained. Configuration invalidation discards the
// account snapshot and every in-flight result, even while its entry is closed.
export function createUsageCache(load: {
  remote: (profile: Profile) => Promise<ConnectionUsage>;
  local: (profile: Profile, month: string) => Promise<LocalUsage>;
  now?: () => number;
}) {
  const entries = new Map<string, UsageEntry>();
  const clock = load.now || Date.now;
  const publish = (entry: UsageEntry, patch: Partial<Snapshot> = {}) => {
    entry.state = {
      ...entry.state,
      ...patch,
      loading: !!entry.remotePending || !!entry.localPending,
    };
    entry.listeners.forEach((listener) => listener());
  };
  function get(profile: Profile) {
    const key = usageIdentity(profile);
    let entry = entries.get(key);
    if (!entry) {
      entry = {
        profile,
        state: empty(),
        listeners: new Set(),
        epoch: 0,
        remoteRevision: 0,
        remoteAt: 0,
        localRequest: 0,
        localRead: -1,
        month: "",
        tick: -1,
      };
      entries.set(key, entry);
      // Retain active subscribers; cap unused connection snapshots.
      for (const [oldKey, old] of entries) {
        if (entries.size <= 32) break;
        if (old !== entry && !old.listeners.size) entries.delete(oldKey);
      }
    }
    return entry;
  }
  function remote(entry: UsageEntry, force = false): Promise<void> {
    if (entry.remotePending) return entry.remotePending;
    if (!force && entry.remoteAt && clock() - entry.remoteAt < 30_000)
      return Promise.resolve();
    const epoch = entry.epoch;
    const revision = entry.remoteRevision;
    const pending = Promise.resolve()
      .then(() => load.remote(entry.profile))
      .then(
        (snapshot) => {
          if (entry.epoch !== epoch) return;
          entry.remoteAt = clock();
          publish(entry, { snapshot, remoteError: "" });
        },
        () => {
          if (entry.epoch !== epoch) return;
          entry.remoteAt = clock();
          // A transient failure keeps the clearly dated previous observation.
          publish(entry, {
            remoteError: uiText("暂时无法读取服务额度，请刷新重试。"),
          });
        },
      )
      .finally(() => {
        if (entry.epoch !== epoch || entry.remotePending !== pending) return;
        entry.remotePending = undefined;
        publish(entry);
        if (entry.remoteRevision !== revision) {
          entry.remoteAt = 0;
          if (entry.listeners.size) void remote(entry);
        }
      });
    entry.remotePending = pending;
    publish(entry, { remoteError: "" });
    return pending;
  }
  function local(
    entry: UsageEntry,
    tick: number,
    month: string,
    force = false,
  ) {
    if (entry.tick !== tick || entry.month !== month || force) {
      const crossedMonth = entry.month !== month;
      entry.tick = tick;
      entry.month = month;
      entry.localRequest++;
      if (crossedMonth) publish(entry, { local: undefined });
    }
    if (entry.localPending) return entry.localPending;
    if (entry.localRead === entry.localRequest) return Promise.resolve();
    const epoch = entry.epoch;
    const request = entry.localRequest;
    const pending = Promise.resolve()
      .then(() => load.local(entry.profile, month))
      .then(
        (value) => {
          if (entry.epoch !== epoch || entry.month !== month) return;
          publish(entry, { local: value, localError: false });
        },
        () => {
          if (entry.epoch !== epoch) return;
          publish(entry, { localError: true });
        },
      )
      .finally(() => {
        if (entry.epoch !== epoch || entry.localPending !== pending) return;
        entry.localPending = undefined;
        entry.localRead = request;
        publish(entry);
        if (entry.localRequest !== request && entry.listeners.size)
          void local(entry, entry.tick, entry.month);
      });
    entry.localPending = pending;
    publish(entry);
    return pending;
  }
  function invalidate(id?: string) {
    for (const entry of entries.values()) {
      if (id && entry.profile.id !== id) continue;
      entry.epoch++;
      entry.remoteRevision++;
      entry.remoteAt = 0;
      entry.remotePending = undefined;
      entry.localPending = undefined;
      entry.localRequest++;
      entry.localRead = -1;
      entry.state = empty();
      publish(entry);
      if (entry.listeners.size) {
        void remote(entry);
        if (entry.month) void local(entry, entry.tick, entry.month);
      }
    }
  }
  function changed(id?: string) {
    for (const entry of entries.values()) {
      if (id && entry.profile.id !== id) continue;
      entry.remoteRevision++;
      entry.remoteAt = 0;
      if (entry.listeners.size) {
        void remote(entry);
        if (entry.month) void local(entry, entry.tick, entry.month, true);
      }
    }
  }
  return { get, remote, local, invalidate, changed };
}
