import { uiText } from "./language";
import {
  memo,
  useSyncExternalStore,
  type ComponentProps,
  type ComponentType,
} from "react";
import { Modal } from "./dialogs";
import { deferredModule } from "./deferred-module";
import "./chat-markdown.css";

const markdown = deferredModule(() => import("./chat-markdown"));

const timeline = deferredModule(() => import("./chat-timeline"));

// Start loading the virtual list alongside the first local message query.
export function prepareTimeline() {
  if (timeline.read().status === "pending") void timeline.retry();
}
export function ChatTimeline(
  props: ComponentProps<typeof import("./chat-timeline").ChatTimeline>,
) {
  const state = useSyncExternalStore(timeline.subscribe, timeline.read);
  if (state.status === "ready") return <state.value.ChatTimeline {...props} />;
  return (
    <div className="messages">
      {state.status === "failed" ? (
        <div className="commandStatus" role="alert">
          {uiText("会话暂时无法显示。")}
          <button type="button" className="textlink" onClick={timeline.retry}>
            {uiText("重新加载")}
          </button>
        </div>
      ) : (
        <div className="commandStatus" role="status">
          {uiText("正在加载会话…")}
        </div>
      )}
    </div>
  );
}

// Keep text readable without turning URLs inside code fences into active links.
export const Message = memo(function Message({
  body,
  chat = false,
}: {
  body: string;
  chat?: boolean;
}) {
  const state = useSyncExternalStore(markdown.subscribe, markdown.read);
  if (state.status === "ready") {
    const { MarkdownBody } = state.value;
    return <MarkdownBody body={body} chat={chat} />;
  }
  return (
    <div className="plain">
      {body}
      {state.status === "failed" && (
        <button type="button" className="textlink" onClick={markdown.retry}>
          {uiText("重新加载排版")}
        </button>
      )}
    </div>
  );
});

function deferredView<P extends { close: () => void }>(
  load: () => Promise<ComponentType<P>>,
  dialogTitle?: string,
) {
  const feature = deferredModule(load);
  return function DeferredView(props: P) {
    const state = useSyncExternalStore(feature.subscribe, feature.read);
    if (state.status === "ready") {
      const View = state.value;
      return <View {...props} />;
    }
    const notice =
      state.status === "failed" ? (
        <div role="alert">
          {uiText("此功能暂时无法加载。")}
          <button type="button" className="textlink" onClick={feature.retry}>
            {uiText("重新加载")}
          </button>
        </div>
      ) : (
        <small role="status">{uiText("正在加载…")}</small>
      );
    return dialogTitle ? (
      <Modal title={uiText(dialogTitle)} close={props.close}>
        {notice}
      </Modal>
    ) : (
      <div className="empty">{notice}</div>
    );
  };
}

const views = () => import("./views");
export const Tasks = deferredView(async () => (await views()).Tasks);
export const Library = deferredView(async () => (await views()).Library);
export const Jobs = deferredView(async () => (await views()).Jobs);
export const ChatEdit = deferredView(
  async () => (await views()).ChatEdit,
  "管理会话",
);
export const FolderEdit = deferredView(
  async () => (await views()).FolderEdit,
  "编辑项目或分组",
);
export const Result = deferredView(
  async () => (await views()).Result,
  "查看结果",
);
export const AppSettings = deferredView(
  async () => (await import("./AppSettings")).AppSettings,
  "设置",
);
