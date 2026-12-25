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

export function suggestionDraft(
  previous: Pick<Msg, "body" | "workflow">,
  action: ModelSuggestion,
  files: Attachment[],
  images: Picture[],
): Draft {
  return {
    body: previous.body,
    workflow: action.startsWith("schedule-") ? previous.workflow : null,
    files: [...files],
    images: [...images],
    ...(["search", "compute", "image", "auto"].includes(action)
      ? { tool: action }
      : {}),
  };
}
