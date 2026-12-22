import { useSyncExternalStore } from "react";
type RecordItem = {
  id: number;
  title: string;
  start: number;
  end?: number;
  state: string;
  abort?: () => void;
  error?: string;
};
let records: RecordItem[] = [];
const listeners = new Set<() => void>();
let seq = 0;
function changed() {
  let kept = 0;
  records = records.filter((r) => !r.end || ++kept <= 60);
  for (const f of listeners) f();
}
export async function track<T>(
  title: string,
  work: (stopped: () => boolean) => Promise<T>,
  cancellable = false,
): Promise<T> {
  let stopped = false;
  const row: RecordItem = {
    id: ++seq,
    title,
    start: Date.now(),
    state: "处理中",
  };
  if (cancellable)
    row.abort = () => {
      stopped = true;
      row.state = "正在停止";
      changed();
    };
  records.unshift(row);
  changed();
  try {
    const r = await work(() => stopped);
    row.state = stopped || r === false || r === null ? "已取消" : "已完成";
    return r;
  } catch (e) {
    row.state = "失败";
    row.error = String(e);
    throw e;
  } finally {
    row.end = Date.now();
    row.abort = undefined;
    changed();
  }
}
const subscribe = (f: () => void) => {
  listeners.add(f);
  return () => {
    listeners.delete(f);
  };
};
export function Activity() {
  const rows = useSyncExternalStore(subscribe, () => records);
  return (
    <details className="filters">
      <summary>
        后台文件操作 · {rows.filter((x) => !x.end).length} 项进行中
      </summary>
      {!rows.length && <small>本次启动期间暂无文件操作。</small>}
      {rows.map((x) => (
        <div key={x.id} className="task">
          <div className="taskbody">
            <b>{x.title}</b>
            <small>
              {new Date(x.start).toLocaleTimeString()} · {x.state}{" "}
              {x.end
                ? " · " + ((x.end - x.start) / 1000).toFixed(1) + " 秒"
                : ""}{" "}
              {x.error}
            </small>
          </div>
          {x.abort && <button onClick={x.abort}>停止</button>}
        </div>
      ))}
    </details>
  );
}
