import { useCallback, useSyncExternalStore } from "react";
import { api } from "./core";
import { ChildProgressStore, childProgressLabel } from "./child-progress";

const readings = new ChildProgressStore(
  (mid) => api("childProgress", { mid }),
  (refresh) => {
    const visible = () => {
      if (!document.hidden) refresh();
    };
    const timer = window.setInterval(visible, 2000);
    document.addEventListener("visibilitychange", visible);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", visible);
    };
  },
);

export function ChildProgress({ mid, id }: { mid: number; id: number }) {
  const subscribe = useCallback(
    (listener: () => void) => readings.subscribe(mid, listener),
    [mid],
  );
  const progress = useSyncExternalStore(subscribe, () =>
    readings.snapshot(mid, id),
  );
  const label = childProgressLabel(progress);
  return label ? (
    <small data-live-child={id} title={label}>
      {label}
    </small>
  ) : null;
}
