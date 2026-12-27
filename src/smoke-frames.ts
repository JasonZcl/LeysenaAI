import { api } from "./core";

// Only used by automated tests in an occluded WebKit window. Use a native
// timer for frame callbacks while the compositor isn't painting.
export function backgroundFrames() {
  if (document.hidden) {
    const next = window.requestAnimationFrame.bind(window);
    const cancel = window.cancelAnimationFrame.bind(window);
    const queue = new Map<number, FrameRequestCallback>();
    let sequence = 0;
    let scheduled = false;
    window.requestAnimationFrame = (callback) => {
      if (!document.hidden) return next(callback);
      queue.set(--sequence, callback);
      if (!scheduled) {
        scheduled = true;
        void api("testDelay", { ms: 16 }).then(() => {
          scheduled = false;
          const now = performance.now();
          for (const id of Array.from(queue.keys())) {
            const callback = queue.get(id);
            queue.delete(id);
            callback?.(now);
          }
        });
      }
      return sequence;
    };
    window.cancelAnimationFrame = (id) => {
      if (id < 0) queue.delete(id);
      else cancel(id);
    };
  }
}
