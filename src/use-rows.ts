import { useEffect, useState } from "react";
import { api } from "./core";

export function useRows<T>(op: string, params: object, tick: number) {
  const p = JSON.stringify(params);
  const key = op + ":" + p;
  const [page, setPage] = useState<{
    key: string;
    tick: number;
    rows: T[];
    more: boolean;
    error?: string;
  }>();
  const [requested, setRequested] = useState(0);
  const current = page?.key === key ? page : undefined;
  const offset = current?.tick === tick ? requested : 0;
  useEffect(() => {
    setRequested(0);
  }, [key, tick]);
  useEffect(() => {
    let live = true;
    const args = JSON.parse(p);
    const timer = setTimeout(
      async () => {
        try {
          const result = await api<T[]>(op, { ...args, offset });
          if (!live) return;
          setPage((prev) => ({
            key,
            tick,
            rows:
              offset && prev?.key === key
                ? [...prev.rows.slice(0, offset), ...result]
                : result,
            more: result.length === 50,
          }));
        } catch (error) {
          if (!live) return;
          setPage({ key, tick, rows: [], more: false, error: String(error) });
          throw error;
        }
      },
      args.q ? 150 : 0,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [op, key, p, tick, offset]);
  // Never offer stale results for a different query, even during debounce.
  const rows = current?.rows ?? [];
  return {
    rows,
    more: current?.more && current.tick === tick && rows.length > offset,
    load: () => setRequested(rows.length),
    loading: !current || current.tick !== tick,
    error: current?.error,
  };
}
