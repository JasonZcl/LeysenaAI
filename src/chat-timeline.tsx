import { feedback } from "./native-feedback";
import { uiText } from "./language";
import {
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import { Virtuoso } from "react-virtuoso";
import { ChevronDown } from "lucide-react";
import { api, type Msg } from "./core";
import { chatListComponents, useChatScroll, type Reading } from "./chat-scroll";
import { refreshMessages } from "./chat-state";

export type TimelineHandle = {
  align: () => void;
  latest: () => void;
  locate: (mid: number) => void;
  favorite: (mid: number, value: number) => void;
};
type View = {
  serial: number;
  first: number;
  history?: Msg[];
  anchor?: Reading;
  highlight?: number;
};
const initial: View = { serial: 0, first: 1_000_000 };

// Browsing a distant page must never replace the live tail used by the
// composer, cancellation controls and approval notifications.
export function ChatTimeline({
  ref,
  id,
  recent,
  waiting,
  memory,
  renderRow,
  info,
}: {
  ref: Ref<TimelineHandle>;
  id: string;
  recent: Msg[];
  waiting: boolean;
  memory: Map<string, Reading>;
  renderRow: (
    m: Msg,
    previous: Msg | undefined,
    highlight: boolean,
  ) => ReactNode;
  info: (s: string) => void;
}) {
  const [saved] = useState(() => memory.get(id));
  const [view, setView] = useState<View>(() => ({
    ...initial,
    anchor: saved,
    history:
      saved && recent.some((m) => m.id === saved.mid) ? recent : undefined,
  }));
  const request = useRef(0);
  const paging = useRef(false);
  const { history, anchor } = view;
  const newer = !!history && history[history.length - 1].id < recent[0].id;
  const rows = useMemo(() => {
    if (!history) return recent;
    return newer ? history : refreshMessages(history, recent);
  }, [history, newer, recent]);
  const target = useMemo(
    () => (anchor ? rows.findIndex((m) => m.id === anchor.mid) : -1),
    [anchor, rows],
  );
  const { showLatest, scrollerRef, jumpToLatest, align, position } =
    useChatScroll(anchor, newer);
  const last = recent.at(-1)!;
  // Keep an overlapping page connected when the 40-row live window advances.
  useLayoutEffect(() => {
    if (history && !newer && last.id > history.at(-1)!.id) {
      setView((v) => (v.history === history ? { ...v, history: rows } : v));
    }
  }, [history, newer, last.id, rows]);
  useEffect(() => {
    if (!newer) align();
  }, [last.id, last.state, newer, align]);

  function latest() {
    request.current++;
    paging.current = false;
    memory.delete(id);
    if (history || anchor) setView({ ...initial, serial: view.serial + 1 });
    jumpToLatest();
  }

  async function locate(point: Reading, highlight: boolean) {
    const token = ++request.current;
    paging.current = false;
    try {
      const page = recent.some((m) => m.id === point.mid)
        ? undefined
        : await api<Msg[]>("messages", { id, around: point.mid });
      if (token !== request.current) return;
      if (page && !page.some((m) => m.id === point.mid)) {
        if (highlight) info(uiText("这条消息已移除"));
        else latest();
        return;
      }
      setView({
        ...initial,
        serial: view.serial + 1,
        history: page ?? recent,
        anchor: point,
        highlight: highlight ? point.mid : undefined,
      });
    } catch (e) {
      if (token !== request.current) return;
      if (!highlight) latest();
      info(uiText("消息定位失败 · ") + feedback(String(e)));
    }
  }

  useLayoutEffect(() => {
    if (saved && target === -1) void locate(saved, false);
    return () => {
      request.current++;
      const point = position();
      memory.delete(id);
      if (point) {
        memory.set(id, point);
        if (memory.size > 50) memory.delete(memory.keys().next().value!);
      }
    };
  }, [id, memory, position]);

  async function page(forward: boolean) {
    if (paging.current) return;
    const token = ++request.current;
    paging.current = true;
    try {
      const cursor = forward
        ? { after: rows.at(-1)!.id }
        : { before: rows[0].id };
      const part = await api<Msg[]>("messages", { id, ...cursor });
      if (token !== request.current) return;
      if (!part.length && forward) {
        latest();
        return;
      }
      setView((v) => ({
        ...v,
        first: v.first - (forward ? 0 : part.length),
        history: forward
          ? [...rows, ...part]
          : part.length
            ? [...part, ...rows]
            : [{ ...rows[0], hasOlder: false }, ...rows.slice(1)],
      }));
    } catch (e) {
      if (token === request.current)
        info(uiText("消息加载失败 · ") + feedback(String(e)));
    } finally {
      if (token === request.current) paging.current = false;
    }
  }

  useImperativeHandle(ref, () => ({
    align,
    latest,
    locate: (mid) => void locate({ mid, offset: 0 }, true),
    favorite: (mid, value) =>
      setView((v) =>
        v.history
          ? {
              ...v,
              history: v.history.map((m) =>
                m.id === mid ? { ...m, favorite: value } : m,
              ),
            }
          : v,
      ),
  }));

  return (
    <div className="messages">
      {anchor && target < 0 ? (
        <div className="commandStatus" role="status">
          {uiText("正在恢复阅读位置…")}
        </div>
      ) : (
        <Virtuoso
          key={view.serial}
          scrollerRef={scrollerRef}
          totalListHeightChanged={align}
          data={rows}
          firstItemIndex={view.first}
          // Virtuoso can retry its initial scroll after measuring Markdown.
          // Every retry must include the offset within the saved message.
          initialTopMostItemIndex={
            anchor
              ? { index: target, align: "start", offset: anchor.offset }
              : { index: "LAST", align: "end" }
          }
          computeItemKey={(_, m) => m.id}
          itemContent={(i, m) =>
            renderRow(m, rows[i - view.first - 1], view.highlight === m.id)
          }
          context={{
            align,
            hasOld: !!rows[0].hasOlder,
            previous: () => void page(false),
            next: newer ? () => void page(true) : undefined,
          }}
          components={chatListComponents}
        />
      )}
      {(newer || showLatest) && (
        <button className="latest" onClick={latest}>
          <ChevronDown />
          {waiting ? uiText("查看待批准操作") : uiText("回到最新")}
        </button>
      )}
    </div>
  );
}
