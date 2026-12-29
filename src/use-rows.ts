import { uiText } from "./language.ts";
import { useEffect, useMemo, useState } from "react";
import { api } from "./core";

const PAGE = 50;

export function useRows<T>(op: string, params: object, tick: number) {
  const p = JSON.stringify(params);
  const filter = useMemo(() => ({ op, params: p }), [op, p]);
  const query = useMemo(() => ({ filter, tick }), [filter, tick]);
  const [requested, setRequested] = useState<{
    query: typeof query;
    offset: number;
    depth: number;
  }>();
  const request = requested?.query === query ? requested : undefined;
  // A background refresh can reorder every chat. Refresh the whole expanded
  // range together, but start from the first page when a filter changes.
  const depth =
    op === "chats" && requested?.query.filter === filter
      ? requested.depth
      : PAGE;
  const [page, setPage] = useState<{
    query: typeof query;
    request: typeof request;
    rows: T[];
    more: boolean;
    error?: string;
  }>();
  useEffect(() => {
    let live = true;
    const args = JSON.parse(query.filter.params);
    const offset = request?.offset ?? 0;
    const size = offset ? PAGE : depth;
    const timer = setTimeout(
      async () => {
        try {
          const result: T[] = [];
          while (result.length < size) {
            // Native chat reads are capped at 500 rows per IPC response.
            const limit = Math.min(500, size - result.length);
            const batch = await api<T[]>(query.filter.op, {
              ...args,
              offset: offset + result.length,
              ...(query.filter.op === "chats" ? { limit } : {}),
            });
            if (!live) return;
            result.push(...batch);
            if (batch.length < limit) break;
          }
          setPage((prev) => ({
            query,
            request,
            rows:
              offset && prev?.query === query
                ? [...prev.rows.slice(0, offset), ...result]
                : result,
            more: result.length === size,
          }));
        } catch (error) {
          if (!live) return;
          const message =
            error instanceof Error ? error.message : String(error);
          setPage((prev) => {
            // A failed refresh must not discard results from the same list.
            const previous =
              prev?.query.filter === query.filter ? prev : undefined;
            return {
              query,
              request,
              rows: previous?.rows ?? [],
              more: previous?.more ?? false,
              error: message || uiText("列表加载失败"),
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
  }, [query, request, depth]);
  // Keep visible rows during a refresh, but never across different filters.
  const current = page?.query.filter === filter ? page : undefined;
  const loading =
    !current || current.query !== query || current.request !== request;
  const rows = current?.rows ?? [];
  const error = loading ? undefined : current?.error;
  const more = !loading && !!current?.more;
  function load() {
    if (loading || (!more && !error)) return;
    // Refresh retries start at zero even when cached rows remain visible.
    const offset = error ? (request?.offset ?? 0) : rows.length;
    setRequested({ query, offset, depth: error ? depth : offset + PAGE });
  }
  return { rows, more, load, loading, error, retry: load };
}
