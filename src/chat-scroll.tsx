import { useCallback, useRef, useState } from "react";

type ChatContext = { hasOld: boolean; previous: () => void };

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
  Footer: Space,
};

// Content growth changes the distance to the bottom without a user scroll.
// Keep following through remeasurement until the reader actually moves up.
export function useChatScroll() {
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
      let input = -Infinity;
      const markInput = (event: Event) => {
        if (event instanceof WheelEvent && event.deltaY >= 0) return;
        if (event instanceof KeyboardEvent &&
            !["PageUp", "ArrowUp", "Home"].includes(event.key)) return;
        previousTop = node.scrollTop;
        input = performance.now();
      };
      const onScroll = () => {
        const top = node.scrollTop;
        const gap = node.scrollHeight - node.clientHeight - top;
        if (gap <= 3) follow(true);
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
      jumpToLatest();
      detach.current = () => {
        for (const name of gestures)
          node.removeEventListener(name, markInput);
        node.removeEventListener("scroll", onScroll);
        resize.disconnect();
        scroller.current = null;
        if (frame.current !== undefined) cancelAnimationFrame(frame.current);
        frame.current = undefined;
      };
    },
    [align, follow, jumpToLatest],
  );

  return { showLatest, jumpToLatest, scrollerRef, align };
}
