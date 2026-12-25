import type { ApprovalMode } from "./approval";
import type { Attachment, Draft, Folder } from "./core";
import { webInstruction } from "./web-url.ts";

export type FileMode = "inspect" | "preview" | "apply";
export function fileReviewMode(value: unknown): FileMode {
  return value === "preview" || value === "apply" ? value : "inspect";
}

// Explicit controls define the boundary. The model chooses the next action
// within that boundary; message text never upgrades a selected capability.
export function manualScope(
  draft: Pick<Draft, "tool" | "codeAgent" | "paths" | "workflow">,
  project?: Pick<Folder, "kind" | "root">,
): "selected" | "browser" | "web" | undefined {
  if (draft.tool === "browser")
    return projectScope(project) === true ? "browser" : "web";
  if (
    draft.codeAgent !== true &&
    (draft.tool === "code" ||
      (!draft.tool && draft.workflow == null && draft.paths?.length))
  )
    return "selected";
}

export function projectStepOutput(value: unknown) {
  if (
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    "applying" in value
  ) {
    const { applying: _applying, ...output } = value;
    return Object.keys(output).length ? output : null;
  }
  return value;
}
export function projectCommandResult(value: unknown) {
  const result =
    value && typeof value === "object"
      ? (value as Record<string, unknown>)
      : {};
  const output = typeof value === "string" ? value : result.output;
  const text = typeof output === "string" ? output : "";
  return {
    text: text
      .replace(/\x1b\][\s\S]*?(?:\x07|\x1b\\)/g, "")
      .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
      .replace(/\r\n?/g, "\n")
      .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, ""),
    error: typeof result.error === "string" ? result.error : "",
    message: typeof result.message === "string" ? result.message : "",
    exitCode:
      typeof result.exit_code === "number" || result.exit_code === null
        ? result.exit_code
        : undefined,
    durationMs:
      typeof result.duration_ms === "number" && result.duration_ms >= 0
        ? result.duration_ms
        : undefined,
    timedOut: result.timed_out === true,
    cancelled: result.cancelled === true,
    truncated: result.truncated === true,
  };
}
// A project can exist before its local directory has been bound.
export function projectScope(folder?: Pick<Folder, "kind" | "root">) {
  if (folder?.kind !== "project") return false;
  return folder.root ? true : ("unbound-project" as const);
}

// Every ordinary conversation reaches the native model before a capability is
// chosen. Explicit project starting paths are references for that decision.
export function automaticProject(
  draft: Pick<Draft, "tool" | "workflow" | "paths" | "codeAgent">,
  _project?: Pick<Folder, "kind" | "root">,
) {
  return (
    ((!draft.tool && !draft.paths?.length) ||
      (draft.tool === "code" && draft.codeAgent === true)) &&
    draft.workflow == null &&
    draft.codeAgent !== false
  );
}

export function explicitPlainChat(
  draft: Pick<Draft, "tool" | "workflow" | "paths" | "codeAgent">,
) {
  return (
    draft.codeAgent === false &&
    !draft.tool &&
    draft.workflow == null &&
    !draft.paths?.length
  );
}

export function projectConversationPayload(
  draft: Draft,
  project: Folder | undefined,
  approval: ApprovalMode,
) {
  const autoProject = automaticProject(draft, project);
  if (!autoProject && !explicitPlainChat(draft)) return;
  // Allowlist current user input. Stale routing, command, workflow and previous
  // task fields must never become execution authority for this new decision.
  return {
    body: draft.body,
    webPrompt: autoProject ? webInstruction(draft.body).prompt : undefined,
    files: [...draft.files],
    images: [...draft.images],
    tool: "",
    workflow: null,
    agent: false,
    codeMode: "",
    transient: [] as Attachment[],
    autoProject,
    agentProject: autoProject ? project?.id || "" : undefined,
    agentRoot: autoProject ? project?.root || "" : undefined,
    agentApproval: approval,
    codeAgent: autoProject ? undefined : false,
    agentCommandTask: false,
    paths: undefined,
    startPaths:
      autoProject &&
      draft.tool === "code" &&
      draft.codeAgent === true &&
      draft.paths?.length
        ? [...new Set(draft.paths.filter(Boolean))].slice(0, 4)
        : undefined,
    previousRequest: undefined,
    previousMode: undefined,
    secondary: undefined,
    service: undefined,
    serviceModel: undefined,
  };
}

// Keep credential file names out of local suggestions and remote selectors.
export function automaticCandidate(path: string) {
  // Match the native file policy. Ignore only an exact component filename
  // here, so a sensitive parent directory still prevents recommendations.
  const candidate = path.replace(
    /(^|[\\/])appsettings\.(?:tsx|jsx|vue|svelte)$/i,
    "$1",
  );
  return !/(?:^|[\\/\s._-])(?:secrets?|credentials?|tokens?|passwords?|api[-_]?keys?|private[-_]?keys?|service[-_]?account|appsettings|local\.settings)(?:$|[\\/\s._-])/i.test(
    candidate,
  );
}
