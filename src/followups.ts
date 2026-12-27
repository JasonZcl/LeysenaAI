import type { Draft, Msg } from "./core";

export type QueuedRow = {
  id: number;
  body: string;
  attachments: number;
  reason: string;
  interrupt: number;
};

export type QueuedInput = Pick<
  Draft,
  "body" | "files" | "images" | "codeAgent"
> & {
  agentProject?: string;
  agentRoot?: string;
  startPaths?: string[];
};

export function canQueueDuring(
  current?: Pick<Msg, "job" | "tool" | "workflow">,
) {
  return (
    !!current &&
    !current.job &&
    current.workflow == null &&
    ["", "project-pending", "agent"].includes(current.tool || "")
  );
}

// Restore the user's material, never an old model decision or approval.
export function queuedDraft(
  input: QueuedInput,
  project = "",
  root = "",
): Draft {
  const draft: Draft = {
    body: input.body,
    files: input.files,
    images: input.images,
    workflow: null,
  };
  if (input.codeAgent === false) draft.codeAgent = false;
  else if (
    input.startPaths?.length &&
    project &&
    root &&
    input.agentProject === project &&
    input.agentRoot === root
  ) {
    draft.paths = input.startPaths;
    draft.codeAgent = true;
    draft.tool = "code";
  }
  return draft;
}
