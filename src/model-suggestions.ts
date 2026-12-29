import { uiText } from "./language.ts";
import type { Attachment, Draft, Msg, Picture } from "./core.ts";

const labels = {
  get project() {
    return uiText("选择项目");
  },
  get "schedule-new"() {
    return uiText("创建定时任务");
  },
  get "schedule-list"() {
    return uiText("查看定时任务");
  },
  get "schedule-bind"() {
    return uiText("绑定已有任务");
  },
  get "schedule-remove"() {
    return uiText("管理待删除计划");
  },
  get search() {
    return uiText("使用联网搜索");
  },
  get compute() {
    return uiText("使用数据分析");
  },
  get image() {
    return uiText("使用绘图与编辑");
  },
  get auto() {
    return uiText("使用智能工具");
  },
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
