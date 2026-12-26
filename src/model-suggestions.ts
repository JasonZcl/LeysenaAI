import type { Attachment, Draft, Msg, Picture } from "./core.ts";

const labels = {
  project: "选择项目",
  "schedule-new": "创建定时任务",
  "schedule-list": "查看定时任务",
  "schedule-bind": "绑定已有任务",
  "schedule-remove": "管理待删除计划",
  search: "使用联网搜索",
  compute: "使用数据分析",
  image: "使用绘图与编辑",
  auto: "使用智能工具",
} as const;
export type ModelSuggestion = keyof typeof labels;

// Only the native runner's structured decision can offer an action. Quoted
// instructions, user text and assistant prose never create actionable buttons.
export function modelSuggestion(message: Msg, previous?: Msg) {
  if (
    message.user ||
    message.state !== "done" ||
    message.source ||
    previous?.user !== 1 ||
    previous.id + 1 !== message.id ||
    !message.tool?.startsWith("suggest:")
  )
    return;
  const action = message.tool.slice(8);
  if (!Object.hasOwn(labels, action)) return;
  return {
    action: action as ModelSuggestion,
    label: labels[action as ModelSuggestion],
  };
}

export function hasComposerInput(draft: Draft) {
  return !!(
    draft.body ||
    draft.files.length ||
    draft.images.length ||
    draft.tool ||
    draft.paths?.length ||
    draft.workflow != null ||
    draft.codeAgent === false
  );
}

type OriginalInput = Pick<
  Msg,
  "body" | "workflow" | "chatOnly" | "autoWorkflow"
>;

export function draftForEditing(
  previous: OriginalInput,
  files: Attachment[],
  images: Picture[],
): Draft {
  return {
    body: previous.body,
    // Keep explicitly selected templates and the user's chat-only boundary.
    workflow:
      previous.autoWorkflow === 1 || previous.chatOnly === 1
        ? null
        : previous.workflow,
    ...(previous.chatOnly === 1 ? { codeAgent: false } : {}),
    files: [...files],
    images: [...images],
  };
}

export function suggestionDraft(
  previous: OriginalInput,
  action: ModelSuggestion,
  files: Attachment[],
  images: Picture[],
): Draft {
  const restored = draftForEditing(previous, files, images);
  return {
    ...restored,
    workflow: action.startsWith("schedule-") ? restored.workflow : null,
    ...(["search", "compute", "image", "auto"].includes(action)
      ? { tool: action }
      : {}),
  };
}
