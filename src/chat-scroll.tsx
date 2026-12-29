import { uiText } from "./language";
import {
  useCallback,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { ListProps } from "react-virtuoso";

type ChatContext = {
  hasOld: boolean;
  previous: () => void;
  next?: () => void;
  align: () => void;
};
export type Reading = { mid: number; offset: number };

function Space() {
  return <div className="space" aria-hidden="true" />;
}

// Virtuoso can commit a new padding estimate after the reported total height
// changes, without resizing the viewport. Observe the final box including
// both virtual spacers. align() still yields to a user's upward scroll.
function MeasuredList({
  context,
  ref,
  ...props
}: ListProps & { context: ChatContext }) {
  const list = useRef<HTMLDivElement>(null);
  useImperativeHandle(ref, () => list.current!, []);
  const { align } = context;
  useLayoutEffect(() => {
    const resize = new ResizeObserver(align);
    resize.observe(list.current!, { box: "border-box" });
    return () => resize.disconnect();
  }, [align]);
  return <div ref={list} {...props} />;
}

// Virtuoso measures the header and footer boxes, excluding collapsed margins.
export const chatListComponents = {
  List: MeasuredList,
  Header: ({ context }: { context: ChatContext }) =>
    context.hasOld ? (
      <div className="historyHeader">
        <button className="older" onClick={context.previous}>
          {uiText("加载更早的消息")}
        </button>
      </div>
    ) : (
      <Space />
    ),
  Footer: ({ context }: { context: ChatContext }) =>
    context.next ? (
      <div className="historyFooter">
        <button className="older" onClick={context.next}>
          {uiText("加载较新的消息")}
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
  const gestureTop = useRef<number | undefined>(undefined);

  const follow = useCallback((enabled: boolean) => {
    if (following.current === enabled) return;
    following.current = enabled;
    setShowLatest(!enabled);
  }, []);

  const align = useCallback(() => {
    if (!following.current || frame.current !== undefined) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = undefined;
      const before = gestureTop.current;
      gestureTop.current = undefined;
      const element = scroller.current;
      if (element && following.current) {
        const end = element.scrollHeight - element.clientHeight;
        // A pending frame can run before the native scroll event. Only
        // detach if the list actually moved, not for a nested code block.
        if (before !== undefined && element.scrollTop < before) {
          if (end - element.scrollTop > 3) follow(false);
          return;
        }
        if (end - element.scrollTop > 1) {
          lastAlignment.current = performance.now();
          element.scrollTop = end;
        }
      }
    });
  }, [follow]);

  const jumpToLatest = useCallback(() => {
    restoring.current = false;
    gestureTop.current = undefined;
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
      let previousEnd = node.scrollHeight - node.clientHeight;
      let adjustment: number | undefined;
      restoring.current = !!anchor;
      if (anchor) {
        follow(false);
        // Wait for a measurable row, then allow a short settling period for
        // Markdown. Frame counts can keep pulling the reader back for seconds
        // on a throttled WebView or a slow display.
        let deadline = performance.now() + 3000;
        const restore = () => {
          if (!restoring.current) return;
          const now = performance.now();
          if (now >= deadline) {
            restoring.current = false;
            previousTop = node.scrollTop;
            previousEnd = node.scrollHeight - node.clientHeight;
            if (!hasNewer.current && previousEnd - previousTop <= 3)
              follow(true);
            return;
          }
          const row = node.querySelector<HTMLElement>(
            '[data-message-id="' + anchor.mid + '"]',
          );
          if (row && row.offsetHeight > 0) {
            deadline = Math.min(deadline, now + 300);
            const offset = Math.min(anchor.offset, row.offsetHeight - 1);
            const drift =
              row.getBoundingClientRect().top -
              node.getBoundingClientRect().top +
              offset;
            if (Math.abs(drift) > 1) node.scrollTop += drift;
          }
          adjustment = requestAnimationFrame(restore);
        };
        adjustment = requestAnimationFrame(restore);
      }
      let input = -Infinity;
      const markInput = (event: Event) => {
        restoring.current = false;
        if (event instanceof WheelEvent && (event.deltaY >= 0 || event.ctrlKey))
          return;
        if (
          event instanceof KeyboardEvent &&
          !["PageUp", "ArrowUp", "Home"].includes(event.key)
        )
          return;
        previousTop = node.scrollTop;
        previousEnd = node.scrollHeight - node.clientHeight;
        input = performance.now();
        if (following.current && event.type !== "pointerdown") {
          gestureTop.current ??= previousTop;
          align();
        }
      };
      const onScroll = () => {
        if (restoring.current) return;
        const top = node.scrollTop;
        const end = node.scrollHeight - node.clientHeight;
        const gap = end - top;
        if (gap <= 3) follow(!hasNewer.current);
        else if (top < previousTop) {
          // A viewport resize may clamp scrollTop before ResizeObserver runs.
          // Two changes in a frame can leave a gap by the time WebKit fires
          // scroll. Explicit gestures still take precedence over layout.
          const now = performance.now();
          const settling =
            end !== previousEnd ||
            frame.current !== undefined ||
            now - lastAlignment.current < 80;
          if (settling && now - input >= 120) align();
          else follow(false);
        } else if (following.current) {
          // A downward layout correction can land just short of the end.
          align();
        }
        input = -Infinity;
        previousTop = top;
        previousEnd = end;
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
        gestureTop.current = undefined;
        if (frame.current !== undefined) cancelAnimationFrame(frame.current);
        frame.current = undefined;
      };
    },
    [align, follow, jumpToLatest, anchor],
  );

  return { showLatest, jumpToLatest, scrollerRef, align, position };
}
