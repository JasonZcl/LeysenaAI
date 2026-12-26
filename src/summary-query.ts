export type SummaryState<T> = { data?: T; error?: string; loading?: boolean };

// One reader per panel section and conversation. A long-running query must
// still publish progress when agent events arrive faster than it can finish.
export function createSummaryQuery<T>(
  read: () => Promise<T>,
  publish: (state: SummaryState<T>) => void,
) {
  let active = false;
  let queued = false;
  let closed = false;
  let current: SummaryState<T> = {};

  async function refresh() {
    if (closed) return;
    if (active) {
      queued = true;
      return;
    }
    active = true;
    publish({ ...current, loading: true });
    do {
      queued = false;
      try {
        current = { data: await read() };
      } catch (error) {
        // A newer refresh is already due. Keep the last good snapshot until
        // that request settles instead of flashing a transient error.
        if (queued) continue;
        current = { error: String(error) };
      }
      if (!closed) publish({ ...current, loading: queued });
    } while (queued && !closed);
    active = false;
  }

  return {
    refresh,
    close() {
      closed = true;
    },
  };
}
