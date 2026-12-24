import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";

export function useComposerPopover(
  preferredWidth: number,
  align: "left" | "right",
) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<CSSProperties>({
    visibility: "hidden",
  });
  const trigger = useRef<HTMLButtonElement>(null),
    panel = useRef<HTMLDivElement>(null);
  function close(restoreFocus = false) {
    setOpen(false);
    if (restoreFocus) trigger.current?.focus();
  }
  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      const target = event.target as Node;
      if (
        !panel.current?.contains(target) &&
        !trigger.current?.contains(target)
      )
        close();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        close(true);
      }
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", escape, true);
    };
  }, [open]);
  useLayoutEffect(() => {
    if (!open || !panel.current || !trigger.current) return;
    const place = () => {
      if (!panel.current || !trigger.current) return;
      const anchor = trigger.current.getBoundingClientRect();
      const width = Math.min(preferredWidth, window.innerWidth - 16);
      const left = Math.max(
        8,
        Math.min(
          align === "left" ? anchor.left : anchor.right - width,
          window.innerWidth - width - 8,
        ),
      );
      const above = anchor.top - 16;
      const below = window.innerHeight - anchor.bottom - 16;
      const up = above >= below || above >= panel.current.scrollHeight + 2;
      const maxHeight = Math.max(0, up ? above : below);
      const top = up ? undefined : anchor.bottom + 8;
      const bottom = up ? window.innerHeight - anchor.top + 8 : undefined;
      setPosition((previous) =>
        previous.left === left &&
        previous.top === top &&
        previous.bottom === bottom &&
        previous.maxHeight === maxHeight &&
        previous.width === width
          ? previous
          : { left, top, bottom, width, maxHeight },
      );
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(panel.current);
    observer.observe(trigger.current);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open, preferredWidth, align]);
  return { open, setOpen, trigger, panel, position, close };
}
