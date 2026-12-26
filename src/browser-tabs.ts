export type Request = { url: string };
export type Tab = {
  id: number;
  request: Request;
  address: string;
  landing?: string;
  loading: boolean;
  error: string;
  navigationFailed?: boolean;
};
export const maxTabs = 24;
export type State = { tabs: Tab[]; active: number; limitReached?: boolean };

export function addTab(prev: State, url: string, id: number): State {
  // Reuse the landing page for a redirect, but never jump to a page
  // that has since navigated away from the original destination.
  const existing =
    url &&
    prev.tabs.find(
      (t) =>
        t.address === url || (t.request.url === url && t.landing === t.address),
    );
  // A second click on a failed navigation is an explicit retry. Keep the
  // same tab, but replace the request so the native pane navigates again.
  if (existing && !existing.navigationFailed)
    return { tabs: prev.tabs, active: existing.id };
  const reusable =
    existing ||
    (url
      ? prev.tabs.find((t) => t.id === prev.active && !t.address)
      : undefined);
  if (!reusable && prev.tabs.length >= maxTabs)
    return { ...prev, limitReached: true };
  const tab = {
    id: reusable?.id ?? id,
    request: { url },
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
  return tab.loading || tab.navigationFailed ? tab.address : undefined;
}
