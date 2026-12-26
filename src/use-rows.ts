import { useEffect, useMemo, useState } from "react";
import { api } from "./core";

export function useRows<T>(op: string, params: object, tick: number) {
  const p = JSON.stringify(params);
  const query = useMemo(() => ({ op, params: p, tick }), [op, p, tick]);
  const [requested, setRequested] = useState<{
    query: typeof query;
    offset: number;
  }>();
  const request = requested?.query === query ? requested : undefined;
  const [page, setPage] = useState<{
    query: typeof query;
    request: typeof request;
    rows: T[];
    more: boolean;
    error?: string;
  }>();
  useEffect(() => {
    let live = true;
    const args = JSON.parse(query.params);
    const offset = request?.offset ?? 0;
    const timer = setTimeout(
      async () => {
        try {
          const result = await api<T[]>(query.op, { ...args, offset });
          if (!live) return;
          setPage((prev) => ({
            query,
            request,
            rows:
              offset && prev?.query === query
                ? [...prev.rows.slice(0, offset), ...result]
                : result,
            more: result.length === 50,
          }));
        } catch (error) {
          if (!live) return;
          const message = error instanceof Error ? error.message : String(error);
          setPage((prev) => {
            // A failed refresh must not discard results from the same list.
            const previous =
              prev?.query.op === query.op && prev.query.params === query.params
                ? prev
                : undefined;
            return {
              query,
              request,
              rows: previous?.rows ?? [],
              more: previous?.more ?? false,
              error: message || "列表加载失败",
            };
          });
        }
      },
      args.q ? 150 : 0,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [query, request]);
  // Keep visible rows during a refresh, but never across different filters.
  const current =
    page?.query.op === op && page.query.params === p ? page : undefined;
  const loading =
    !current || current.query !== query || current.request !== request;
  const rows = current?.rows ?? [];
  const error = loading ? undefined : current?.error;
  const more = !loading && !!current?.more;
  function load() {
    if (loading || (!more && !error)) return;
    // Refresh retries start at zero even when cached rows remain visible.
    const offset = error ? (request?.offset ?? 0) : rows.length;
    setRequested({ query, offset });
  }
  return { rows, more, load, loading, error, retry: load };
}
