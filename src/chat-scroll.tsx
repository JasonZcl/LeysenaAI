import { useCallback, useRef, useState } from "react";

type ChatContext = { hasOld: boolean; previous: () => void; next?: () => void };
export type Reading = { mid: number; offset: number };

function Space() {
  return <div className="space" aria-hidden="true" />;
}

// Virtuoso measures the header and footer boxes, excluding collapsed margins.
export const chatListComponents = {
  Header: ({ context }: { context: ChatContext }) =>
    context.hasOld ? (
      <div className="historyHeader">
        <button className="older" onClick={context.previous}>
          加载更早的消息
        </button>
      </div>
    ) : (
      <Space />
    ),
  Footer: ({ context }: { context: ChatContext }) =>
    context.next ? (
      <div className="historyFooter">
        <button className="older" onClick={context.next}>
          加载较新的消息
        </button>
      </div>
    ) : (
      <Space />
    ),
};

// Content growth changes the distance to the bottom without a user scroll.
// Keep following through remeasurement until the reader actually moves up.
export function useChatScroll(anchor: Reading | undefined, newer: boolean) {
  const hasNewer = useRef(newer);
  hasNewer.current = newer;
  const restoring = useRef(false);
  const position = useCallback((): Reading | undefined => {
    const node = scroller.current;
    if (!node || following.current) return;
    const top = node.getBoundingClientRect().top;
    for (const article of node.querySelectorAll<HTMLElement>(
      "article[data-message-id]",
    )) {
      const box = article.getBoundingClientRect();
      if (box.bottom > top && box.top < top + node.clientHeight)
        return {
          mid: Number(article.dataset.messageId),
          offset: top - box.top,
        };
    }
  }, []);
  const [showLatest, setShowLatest] = useState(false);
  const following = useRef(true);
  const scroller = useRef<HTMLElement | null>(null);
  const detach = useRef<(() => void) | undefined>(undefined);
  const frame = useRef<number | undefined>(undefined);
  const lastAlignment = useRef(-Infinity);

  const follow = useCallback((enabled: boolean) => {
    if (following.current === enabled) return;
    following.current = enabled;
    setShowLatest(!enabled);
  }, []);

  const align = useCallback(() => {
    if (!following.current || frame.current !== undefined) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = undefined;
      const element = scroller.current;
      if (element && following.current) {
        lastAlignment.current = performance.now();
        element.scrollTop = element.scrollHeight;
      }
    });
  }, []);

  const jumpToLatest = useCallback(() => {
    restoring.current = false;
    follow(true);
    align();
  }, [align, follow]);

  const scrollerRef = useCallback(
    (node: HTMLElement | Window | null) => {
      detach.current?.();
      detach.current = undefined;
      if (!(node instanceof HTMLElement)) return;
      scroller.current = node;
      let previousTop = node.scrollTop;
      let adjustment: number | undefined;
      restoring.current = !!anchor;
      if (anchor) {
        follow(false);
        // Row heights settle asynchronously, especially when Markdown loads.
        // Correct the offset briefly, relinquishing control on the first gesture.
        let frames = 0;
        const restore = () => {
          if (!restoring.current) return;
          const row = node.querySelector<HTMLElement>(
            '[data-message-id="' + anchor.mid + '"]',
          );
          if (row) {
            const offset = Math.min(anchor.offset, row.offsetHeight - 1);
            const drift =
              row.getBoundingClientRect().top -
              node.getBoundingClientRect().top +
              offset;
            if (Math.abs(drift) > 1) node.scrollTop += drift;
          }
          if (++frames < 20) adjustment = requestAnimationFrame(restore);
          else {
            restoring.current = false;
            previousTop = node.scrollTop;
            if (
              !hasNewer.current &&
              node.scrollHeight - node.clientHeight - previousTop <= 3
            )
              follow(true);
          }
        };
        adjustment = requestAnimationFrame(restore);
      }
      let input = -Infinity;
      const markInput = (event: Event) => {
        restoring.current = false;
        if (event instanceof WheelEvent && event.deltaY >= 0) return;
        if (
          event instanceof KeyboardEvent &&
          !["PageUp", "ArrowUp", "Home"].includes(event.key)
        )
          return;
        previousTop = node.scrollTop;
        input = performance.now();
      };
      const onScroll = () => {
        if (restoring.current) return;
        const top = node.scrollTop;
        const gap = node.scrollHeight - node.clientHeight - top;
        if (gap <= 3) follow(!hasNewer.current);
        else if (top < previousTop) {
          // WebKit queues scroll events while Virtuoso remeasures a reply.
          // These can arrive after the list shrinks and grows back to its
          // original height. Prefer explicit input during this short interval.
          const now = performance.now();
          const settling =
            frame.current !== undefined || now - lastAlignment.current < 80;
          if (settling && now - input >= 120) align();
          else follow(false);
        }
        input = -Infinity;
        previousTop = top;
      };
      const gestures = ["wheel", "pointerdown", "touchmove", "keydown"];
      for (const name of gestures)
        node.addEventListener(name, markInput, { passive: true });
      node.addEventListener("scroll", onScroll, { passive: true });
      const resize = new ResizeObserver(align);
      resize.observe(node);
      if (!anchor) jumpToLatest();
      detach.current = () => {
        for (const name of gestures) node.removeEventListener(name, markInput);
        node.removeEventListener("scroll", onScroll);
        if (adjustment !== undefined) cancelAnimationFrame(adjustment);
        resize.disconnect();
        scroller.current = null;
        if (frame.current !== undefined) cancelAnimationFrame(frame.current);
        frame.current = undefined;
      };
    },
    [align, follow, jumpToLatest, anchor],
  );

  return { showLatest, jumpToLatest, scrollerRef, align, position };
}
