import { uiText } from "./language";
export function ListFooter({
  label,
  hasRows,
  loading,
  error,
  more,
  load,
}: {
  label: string;
  hasRows: boolean;
  loading: boolean;
  error?: string;
  more: boolean;
  load: () => void;
}) {
  if (loading)
    return (
      <small className="hint" role="status">
        {uiText("正在加载")}
        {hasRows ? uiText("更多") : ""}
        {label}…
      </small>
    );
  if (error)
    return (
      <div className="row">
        <small className="danger" role="alert" title={error}>
          {label}
          {uiText("加载失败")}
          {hasRows ? uiText("，已保留现有结果") : ""}
        </small>
        <button type="button" className="outline" onClick={load}>
          {uiText("重新加载")}
          {label}
        </button>
      </div>
    );
  return more ? (
    <button type="button" onClick={load}>
      {uiText("加载更多")}
    </button>
  ) : null;
}
