import { createRoot } from "react-dom/client";
import { useChatSummary } from "./chat-summary";
import { api, type Folder } from "./core";

// Mount the conversation under test without switching the open chat, sending
// key events to the application or opening the host file chooser.
export async function checkSummary(
  run: { id: string; mid: number },
  project: Folder,
  wait: (check: () => boolean, milestone: string) => Promise<void>,
  set: (node: HTMLInputElement, value: string) => void,
) {
  function Fixture() {
    const { button, panel } = useChatSummary({
      id: run.id,
      lastMid: run.mid,
      project,
      paused: false,
      onPreview: () => {},
      onAddSource: () => {},
    });
    return (
      <>
        <main>
          <div className="top">
            <div className="grow" />
            {button}
          </div>
        </main>
        {panel}
      </>
    );
  }

  const previous = document.activeElement;
  const host = document.createElement("div");
  host.className = "shell";
  host.style.cssText = "position:fixed;inset:0;z-index:60;background:var(--bg)";
  document.body.append(host);
  const root = createRoot(host);
  const find = (selector: string) => host.querySelector<HTMLElement>(selector);
  const click = (selector: string) => {
    const item = find(selector);
    if (!item || item.matches(":disabled"))
      throw Error("missing summary control " + selector);
    item.click();
  };
  const scope = '.chatSummaryPopup [data-summary-scope="conversation"]';
  const choices = () => host.querySelectorAll(".reviewChoices button");
  const added = '.reviewPatch [data-line="+"] code';
  const removed = '.reviewPatch [data-line="-"] code';
  try {
    await api("seedSummaryRepository");
    root.render(<Fixture />);
    await wait(() => !!find(".chatSummaryTrigger"), "summary-trigger");
    const originalWidth = find("main")!.clientWidth;
    click(".chatSummaryTrigger");
    await wait(
      () => !!find(scope)?.textContent?.includes("5 个文件"),
      "summary-applied-files",
    );
    const gitRow = '[data-summary-scope="workspace"]';
    await wait(
      () =>
        !!find(gitRow + " .reviewNumbers") &&
        !!find(gitRow)?.textContent?.includes("main"),
      "summary-real-git-counts",
    );
    const popup = find(".chatSummaryPopup")!;
    if (
      popup.getBoundingClientRect().right > innerWidth ||
      popup.clientWidth > 350 ||
      find("main")!.clientWidth !== originalWidth ||
      popup.scrollWidth > popup.clientWidth + 1
    )
      throw Error("summary overflow or reserved space in the chat");
    const totals = find(gitRow + " .reviewNumbers")!.textContent;
    click(gitRow);
    await wait(
      () =>
        !!find(".reviewPatch") &&
        find(".reviewScopes .reviewNumbers")?.textContent === totals &&
        !!find(".reviewBranch")?.textContent?.includes("main") &&
        !!find(added),
      "summary-workspace-review",
    );
    click('.reviewScopes [aria-pressed="false"]');
    await wait(
      () =>
        !find(".chatSummaryPopup") &&
        !!find(".changeReview .reviewPatch") &&
        !!find(".reviewFileCount")?.textContent?.includes("5 个文件"),
      "summary-review-open",
    );
    click(".reviewCurrent");
    await wait(() => choices().length === 5, "summary-choose-file");
    set(
      host.querySelector<HTMLInputElement>(".reviewChooser input")!,
      "DEMO.RS",
    );
    await wait(
      () =>
        choices().length === 1 &&
        choices()[0].getAttribute("title") === "demo.rs",
      "summary-filter-path",
    );
    click(".reviewChoices button");
    await wait(
      () =>
        find(".reviewCurrent")?.title === "demo.rs" &&
        find(added)?.textContent === "agent-fixed" &&
        find(removed)?.textContent === "before" &&
        !find(".reviewPatch")?.textContent?.includes("agent-broken"),
      "summary-net-patch",
    );
    click(".reviewCurrent");
    await wait(() => choices().length === 5, "summary-reset-filter");
    click('.reviewChoices button[title="agent-ui-6.ts"]');
    await wait(
      () =>
        find(".reviewCurrent")?.title === "agent-ui-6.ts" &&
        find(added)?.textContent === "export const count = 6;" &&
        !!find(added + " [data-syntax]") &&
        !find(removed),
      "summary-highlight-added-file",
    );
    click('.reviewTools [aria-label="下一个文件"]');
    await wait(
      () =>
        find(".reviewCurrent")?.title === "agent-ui-7.ts" &&
        !!find(added)?.textContent?.includes("sample"),
      "summary-next-file",
    );
    const patch = find(".reviewPatch")!;
    const gutter = find(".reviewCodeGutter")!;
    const left = gutter.getBoundingClientRect().left;
    patch.scrollLeft = 120;
    await wait(
      () =>
        patch.scrollLeft > 100 &&
        Math.abs(gutter.getBoundingClientRect().left - left) < 2,
      "summary-sticky-gutter",
    );
    click('.reviewTools [aria-label="自动换行"]');
    await wait(
      () =>
        !!find(".reviewViewport.reviewWrapLines") &&
        patch.scrollWidth <= patch.clientWidth + 1,
      "summary-wrap",
    );
    const panel = find(".changeReview")!;
    const showResize = find(".reviewResize")!.clientWidth > 0;
    if (showResize) {
      const start = panel.offsetWidth;
      const divider = find(".reviewResize")!;
      divider.focus({ preventScroll: true });
      divider.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "ArrowLeft",
          bubbles: true,
          cancelable: true,
        }),
      );
      await wait(() => panel.offsetWidth > start, "summary-resize");
    }
    const width = panel.offsetWidth;
    click('.reviewTop [aria-label="放大更改面板"]');
    await wait(
      () => !!find('.changeReview[data-large="true"] .reviewPatch'),
      "summary-maximize",
    );
    click('.reviewScopes [aria-pressed="false"]');
    await wait(
      () =>
        !!find(
          '.changeReview[data-large="true"] .reviewWrapLines .reviewPatch',
        ) && !!find(".reviewScopes .reviewNumbers"),
      "summary-retain-layout",
    );
    click('.reviewTop [aria-label="还原更改面板"]');
    await wait(
      () =>
        !!find('.changeReview[data-large="false"] .reviewWrapLines') &&
        find(".changeReview")!.offsetWidth === width,
      "summary-restore",
    );
    click('.reviewTop [aria-label="关闭更改"]');
    await wait(
      () =>
        !find(".changeReview") &&
        !find(".chatSummaryPopup") &&
        document.activeElement === find(".chatSummaryTrigger"),
      "summary-close",
    );
  } finally {
    root.unmount();
    host.remove();
    if (previous instanceof HTMLElement && previous.isConnected)
      previous.focus({ preventScroll: true });
  }
}
