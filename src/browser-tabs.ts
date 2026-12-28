export type WebPreview = {
  mid: number;
  path: string;
  gallery: boolean;
  local?: boolean;
  stitchProject?: string;
  canvas?: boolean;
};
export type Request = {
  url: string;
  preview?: WebPreview;
  localFile?: boolean;
};
export type TaskTab = {
  key: string;
  title?: string;
  chat: string;
  mid: number;
  tabId: number;
  url: string;
  loading: boolean;
  desktop: boolean;
  selected: number;
  running: boolean;
};
export type TaskInventory = { version: number; tabs: TaskTab[] };
export type Tab = {
  id: number;
  title?: string;
  task?: TaskTab;
  request: Request;
  address: string;
  landing?: string;
  loading: boolean;
  error: string;
  desktop?: boolean;
  navigationFailed?: boolean;
};
export const maxTabs = 24;
export function manualTabsFull(tabs: Tab[]) {
  return tabs.filter((t) => !t.task).length >= maxTabs;
}
export type State = { tabs: Tab[]; active: number; limitReached?: boolean };

export function browserBounds(element: HTMLElement) {
  const { x, y, width, height } = element.getBoundingClientRect();
  return [x, y, width, height, window.innerHeight].map((value) =>
    Math.max(0, Math.round(value * window.devicePixelRatio)),
  );
}

// A workspace tab id is distinct from the short tab number inside a task.
// Merge native changes without replacing manual requests or navigating a page.
export function syncTaskTabs(
  prev: State,
  entries: { id: number; task: TaskTab }[],
  select?: string,
): State {
  const incoming = new Map(entries.map((e) => [e.task.key, e]));
  const tabs: Tab[] = [];
  for (const tab of prev.tabs) {
    if (!tab.task) {
      tabs.push(tab);
      continue;
    }
    const item = incoming.get(tab.task.key);
    if (!item) continue;
    const { task } = item;
    incoming.delete(task.key);
    tabs.push({
      ...tab,
      task,
      address: task.url,
      loading: task.loading,
      error:
        task.loading !== tab.loading || task.url !== tab.address
          ? ""
          : tab.error,
    });
  }
  for (const { id, task } of incoming.values()) {
    tabs.push({
      id,
      task,
      request: { url: task.url },
      address: task.url,
      loading: task.loading,
      error: "",
    });
  }
  const selected = select && tabs.find((t) => t.task?.key === select);
  const active = selected
    ? selected.id
    : tabs.some((t) => t.id === prev.active)
      ? prev.active
      : (tabs.at(-1)?.id ?? 0);
  return { tabs, active };
}

export function addTab(
  prev: State,
  url: string,
  id: number,
  preview?: WebPreview,
): State {
  // Reuse the landing page for a redirect, but never jump to a page
  // that has since navigated away from the original destination.
  const existing =
    url &&
    prev.tabs.find(
      (t) =>
        !t.task &&
        (t.address === url ||
          (t.request.url === url && t.landing === t.address)),
    );
  // A second click on a failed navigation is an explicit retry. Keep the
  // same tab, but replace the request so the native pane navigates again.
  if (existing && !existing.navigationFailed)
    return { tabs: prev.tabs, active: existing.id };
  // A fresh download or a matched layout has a new receipt. Refresh the
  // same project's offline reader without touching any manual or task tab.
  const refreshed =
    preview?.mid === 0 &&
    preview.local &&
    preview.gallery &&
    preview.stitchProject
      ? prev.tabs.find((tab) => {
          const old = tab.request.preview;
          return (
            !tab.task &&
            old?.mid === 0 &&
            old.local &&
            old.gallery &&
            old.stitchProject === preview.stitchProject
          );
        })
      : undefined;
  const reusable =
    existing ||
    refreshed ||
    (url
      ? prev.tabs.find((t) => t.id === prev.active && !t.task && !t.address)
      : undefined);
  if (!reusable && manualTabsFull(prev.tabs))
    return { ...prev, limitReached: true };
  const tab = {
    id: reusable?.id ?? id,
    request: { url, preview },
    address: url,
    loading: !!url,
    error: "",
  };
  return {
    tabs: reusable
      ? prev.tabs.map((t) => (t === reusable ? tab : t))
      : [...prev.tabs, tab],
    active: tab.id,
  };
}

export function updateTab(
  prev: State,
  id: number,
  patch: Partial<Tab>,
  expected?: Request,
): State {
  const index = prev.tabs.findIndex((t) => t.id === id);
  const current = prev.tabs[index];
  // Native promises can settle after a retry, another navigation, or close.
  if (!current || (expected && current.request !== expected)) return prev;
  const next = { ...current, ...patch };
  if (!next.loading && !next.error) next.landing ??= next.address;
  const tabs = prev.tabs.slice();
  tabs[index] = next;
  return { ...prev, tabs };
}

// A WebView can still expose the previous document's URL until a new page
// commits. For loaded pages the native URL includes SPA and hash changes.
export function externalTarget(tab: Tab) {
  return !tab.task &&
    !tab.request.preview &&
    !tab.request.localFile &&
    (tab.loading || tab.navigationFailed)
    ? tab.address
    : undefined;
}
