import type { Draft, Msg } from "./core";

export type QueuedRow = {
  id: number;
  afterMid: number;
  target: "next" | "either" | "current";
  body: string;
  attachments: number;
  reason: string;
  interrupt: number;
};

export type FollowupMode = "queue" | "steer";
export type FollowupAction = FollowupMode | "interrupt";

export function canSteerDuring(
  current?: Pick<Msg, "state" | "tool" | "job" | "workflow" | "projectMode">,
) {
  return (
    canQueueDuring(current) &&
    current?.state === "running" &&
    current.tool === "agent" &&
    ["inspect", "preview", "apply"].includes(current.projectMode || "")
  );
}

export function followupMode(
  preferred: FollowupMode,
  steerable: boolean,
  alternate = false,
): FollowupMode {
  if (!steerable) return "queue";
  return (preferred === "steer") !== alternate ? "steer" : "queue";
}

// Only the live, ordinary queue is reorderable. Pending corrections and
// withdrawn messages do not count towards the sequence shown next to it.
export function waitingQueue(rows: QueuedRow[], mid?: number) {
  return rows.filter(
    (row) =>
      row.afterMid === mid &&
      !row.reason &&
      !row.interrupt &&
      row.target !== "current",
  );
}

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
