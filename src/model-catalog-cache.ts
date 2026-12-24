export type GenerationOptions = {
  defaultReasoningEffort?: string;
  supportedReasoningEfforts: {
    reasoningEffort: string;
    description?: string;
  }[];
  serviceTiers: { id: string; label: string; description?: string }[];
  defaultServiceTier?: string;
};
export type ModelChoice = GenerationOptions & {
  model: string;
  displayName: string;
  description?: string;
  compatibility?: GenerationOptions;
};
export type ModelCatalog = {
  models: ModelChoice[];
  manualModel?: boolean;
  refreshOnModelChange?: boolean;
  notice?: string;
};
type Connection = {
  id: string;
  url: string;
  protocol: string;
  member?: number;
  access?: string;
  family?: string;
  envKey?: number;
  remember: number;
};
type Entry = {
  connection: string;
  id: string;
  model: string;
  value?: ModelCatalog;
  at: number;
  pending?: Promise<ModelCatalog>;
  error?: unknown;
  retryAt?: number;
};
const ttl = 5 * 60_000;
const entries = new Map<string, Entry>();
const revisions = new Map<string, number>();
const listeners = new Set<() => void>();
let allRevision = 0;

export function modelCatalogRevision(id: string) {
  return `${allRevision}:${revisions.get(id) || 0}`;
}
export function modelCatalogConnection(profile: Connection) {
  return JSON.stringify([
    profile.id,
    profile.url,
    profile.protocol,
    profile.member,
    profile.access,
    profile.family,
    profile.envKey,
    profile.remember,
    modelCatalogRevision(profile.id),
  ]);
}
export function subscribeModelCatalog(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function invalidateModelCatalog(id?: string) {
  if (id) revisions.set(id, (revisions.get(id) || 0) + 1);
  else {
    allRevision++;
    revisions.clear();
  }
  for (const [key, entry] of entries)
    if (!id || entry.id === id) entries.delete(key);
  listeners.forEach((listener) => listener());
}
if (typeof window !== "undefined")
  window.addEventListener("connection-config-changed", (event) => {
    invalidateModelCatalog((event as CustomEvent<{ id?: string }>).detail?.id);
  });

function compatible(connection: string, model: string) {
  const exact = entries.get(JSON.stringify([connection, model]));
  if (exact?.value) return exact;
  // ACP catalogs contain capabilities only for the model selected in that
  // client session. Other providers can share a full catalog across chats/models.
  return [...entries.values()]
    .filter(
      (entry) =>
        entry.connection === connection &&
        entry.value &&
        !entry.value.refreshOnModelChange &&
        entry.value.models.some((item) => item.model === model),
    )
    .sort((a, b) => b.at - a.at)[0];
}
export function peekModelCatalog(profile: Connection, model: string) {
  const entry = compatible(modelCatalogConnection(profile), model);
  return entry?.value
    ? {
        value: entry.value,
        fresh: Date.now() - entry.at < ttl,
        updating: !!entry.pending,
      }
    : undefined;
}

export function readModelCatalog(
  profile: Connection,
  model: string,
  fetcher: () => Promise<ModelCatalog>,
  force = false,
): Promise<ModelCatalog> {
  const connection = modelCatalogConnection(profile);
  const key = JSON.stringify([connection, model]);
  let entry = entries.get(key);
  if (entry?.pending) return entry.pending;
  const cached = compatible(connection, model);
  if (!force && cached?.value && Date.now() - cached.at < ttl)
    return Promise.resolve(cached.value);
  if (!force && entry?.error && Date.now() < (entry.retryAt || 0))
    return Promise.reject(entry.error);
  if (!entry) {
    entry = {
      connection,
      id: profile.id,
      model,
      value: cached?.value,
      at: cached?.at || 0,
    };
    entries.set(key, entry);
  }
  const current = entry;
  // Promise scheduling also shares reads requested during the same React turn.
  const pending = Promise.resolve()
    .then(fetcher)
    .then((value) => {
      if (
        entries.get(key) !== current ||
        modelCatalogConnection(profile) !== connection
      )
        throw Error("连接配置已变化，请重新读取模型。");
      current.value = value;
      current.at = Date.now();
      current.error = undefined;
      current.retryAt = undefined;
      return value;
    })
    .catch((error) => {
      if (entries.get(key) === current) {
        current.error = error;
        current.retryAt = Date.now() + 15_000;
      }
      throw error;
    })
    .finally(() => {
      if (current.pending === pending) current.pending = undefined;
      // Bound the in-memory cache; no credentials or catalogs are written to disk.
      for (const [oldKey, oldEntry] of entries) {
        if (entries.size <= 64) break;
        if (!oldEntry.pending && oldKey !== key) entries.delete(oldKey);
      }
    });
  current.pending = pending;
  return pending;
}
