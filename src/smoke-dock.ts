import { api } from "./core";
import type { TaskInventory } from "./browser-tabs";

export type DockWait = (
  check: () => boolean | Promise<boolean>,
  point: string,
) => Promise<void>;

export async function taskDock(mid: number, tabId: number, count: number) {
  const dock = await api<TaskInventory>("agentBrowserTabs");
  const tab = dock.tabs.find((t) => t.mid === mid && t.tabId === tabId);
  if (tabId && !tab) return false;
  const native = await api<{
    windows: number;
    children: number;
    bounds?: number[];
    manual: number;
  }>("testNativeBrowserDock", { key: tab?.key || "" });
  if (native.windows !== 1)
    throw Error("Unexpected top-level windows " + native.windows);
  if (native.children !== count || dock.tabs.length !== count) return false;
  if (!tab) return true;
  const pane = document.querySelector<HTMLElement>(
    '.browserPane:not([hidden])[data-task-tab="' + tabId + '"]',
  );
  const viewport = pane?.querySelector(".browserViewport");
  if (
    !viewport ||
    !native.bounds?.length ||
    !pane?.querySelector<HTMLInputElement>(".browserToolbar input")?.readOnly
  )
    return false;
  const [x, y, width, height, hostHeight] = native.bounds;
  const rect = viewport.getBoundingClientRect();
  const actual = [x, hostHeight - y - height, width, height];
  return [rect.left, innerHeight - rect.bottom, rect.width, rect.height].every(
    (n, i) => Math.abs(n * devicePixelRatio - actual[i]) <= 2,
  );
}

export async function checkTaskVisibility(
  wait: DockWait,
  mid: number,
  stepId: number,
) {
  await wait(() => taskDock(mid, 1, 1), "task-inline-bounds");
  const key = (await api<TaskInventory>("agentBrowserTabs")).tabs[0].key;
  const desktop = document.querySelector<HTMLButtonElement>(
    '.browserToolbar [aria-label="桌面版布局"]',
  )!;
  const contentWidth = () =>
    api<number>("browserPane", {
      mode: "testTaskWidth",
      agentKey: key,
      modal: false,
      tabId: 1,
    });
  const width = await contentWidth();
  desktop.click();
  await wait(
    async () =>
      desktop.getAttribute("aria-pressed") === "true" &&
      (await contentWidth()) >= 1100,
    "task-desktop-width",
  );
  const divider = document.querySelector<HTMLElement>(".browserDivider")!;
  const resize = (key: string) =>
    divider.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  const initial = divider.parentElement!.clientWidth;
  resize("ArrowRight");
  await wait(
    async () =>
      divider.parentElement!.clientWidth < initial &&
      (await taskDock(mid, 1, 1)) &&
      (await contentWidth()) >= 1100,
    "task-resize",
  );
  resize("Enter");
  desktop.click();
  await wait(
    async () =>
      Math.abs((await contentWidth()) - width) <= 2 &&
      (await taskDock(mid, 1, 1)),
    "task-restore-width",
  );
  document
    .querySelector<HTMLButtonElement>(
      '.browserToolbar [aria-label="收起浏览器"]',
    )!
    .click();
  await wait(
    () => !!document.querySelector('.browserPane[hidden][data-task-tab="1"]'),
    "task-collapsed",
  );
  const selector =
    '[data-agent-step="' + stepId + '"] .projectBrowserHeading button';
  await wait(() => !!document.querySelector(selector), "task-locate");
  document.querySelector<HTMLButtonElement>(selector)!.click();
  await wait(() => taskDock(mid, 1, 1), "task-restored");
  const second = (await api<TaskInventory>("agentBrowserTabs")).tabs[0];
  if (second.key !== key) throw Error("Task tab was recreated on collapse");
  for (const [agentKey, mode] of [
    ["main", "bounds"],
    [key, "open"],
    [key, "testNewTabs"],
  ]) {
    const accepted = await api("browserPane", {
      mode,
      agentKey,
      modal: false,
      tabId: 1,
      bounds: [4, 4, 80, 80, 600],
      url: "http://127.0.0.1:42971/browser-check?case=manual",
    }).then(
      () => true,
      () => false,
    );
    if (accepted) throw Error("Invalid dock command accepted");
  }
}
