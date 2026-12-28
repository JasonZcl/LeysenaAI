import { diffLines } from "diff";

export type FileChange = {
  path: string;
  before: string | null;
  after: string | null;
};
export type BrowserTarget = {
  id: number;
  region?: string;
  role: string;
  label: string;
  editable: boolean;
  destination: string;
};

// Only present while the native executor is waiting for a user decision.
// Never cache review details in the saved step history or disclosure state.
export type BrowserReview = { tool: "browser"; tabId?: number } & (
  | { op: "tabs" }
  | { op: "switch"; origin: string }
  | { op: "open"; origin: string; url: string; reuse?: boolean }
  | {
      op: "open_external" | "open_chrome";
      origin: string;
      url: string;
      tabId?: never;
    }
  | {
      op: "snapshot" | "back" | "forward" | "reload" | "login" | "save_html";
      origin: string;
    }
  | { op: "click" | "download"; origin: string; target: BrowserTarget }
  | { op: "fill"; origin: string; target: BrowserTarget; text: string }
  | { op: "scroll"; origin: string; direction: "up" | "down" }
  | { op: "close" }
);

export type ProjectStep = {
  id: number;
  seq: number;
  title: string;
  tool: string;
  state: string;
  input: Record<string, unknown>;
  output: unknown;
  browserReview?: BrowserReview;
  changes?: FileChange[];
  canUndo?: boolean;
};

type Counts = { added: number | null; removed: number | null };
type ChangedFile = FileChange & Counts & { patches?: FileChange[] };
const fileTools = new Set([
  "write_file",
  "replace_text",
  "delete_file",
  "move_file",
]);

function countLines(patches: FileChange[], deadline: number): Counts {
  let added = 0,
    removed = 0;
  for (const patch of patches) {
    const before = patch.before ?? "",
      after = patch.after ?? "";
    if (before === after) continue;
    const time = deadline - performance.now();
    const parts =
      time > 0 && before.length + after.length <= 300_000
        ? diffLines(before, after, { timeout: Math.min(time, 35) })
        : undefined;
    if (!parts) return { added: null, removed: null };
    for (const part of parts) {
      if (part.added) added += part.count;
      if (part.removed) removed += part.count;
    }
  }
  return { added, removed };
}

export function summarizeProjectChanges(steps: readonly ProjectStep[]) {
  const paths = new Map<string, FileChange[]>();
  const stepIds: number[] = [];
  let hasCommands = false;
  for (const { id, tool, state, output, changes } of [...steps].sort(
    (a, b) => a.seq - b.seq,
  )) {
    if (tool === "run_command") {
      if (["done", "error", "interrupted", "running"].includes(state))
        hasCommands = true;
      continue;
    }
    // Match the native turn undo receipts even if later edits cancel out.
    if (
      !fileTools.has(tool) ||
      state !== "done" ||
      !output ||
      typeof output !== "object" ||
      !("applied" in output) ||
      output.applied !== true ||
      !changes?.some((c) => c.before !== c.after)
    )
      continue;
    stepIds.push(id);
    for (const change of changes) {
      const chain = paths.get(change.path) ?? [];
      const last = chain.at(-1);
      // A different starting snapshot belongs to an external edit or command.
      if (last && last.after === change.before) last.after = change.after;
      else chain.push({ ...change });
      paths.set(change.path, chain);
    }
  }

  const files: ChangedFile[] = [];
  const total: Counts = { added: 0, removed: 0 };
  const deadline = performance.now() + 80;
  for (const [path, chain] of paths) {
    const patches = chain.filter((c) => c.before !== c.after);
    if (!patches.length) continue;
    const counts = countLines(patches, deadline);
    files.push({
      path,
      before: patches[0].before,
      after: patches[patches.length - 1].after,
      ...counts,
      ...(chain.length > 1 ? { patches } : {}),
    });
    if (counts.added == null || counts.removed == null) {
      total.added = total.removed = null;
    } else if (total.added != null && total.removed != null) {
      total.added += counts.added;
      total.removed += counts.removed;
    }
  }
  return { files, ...total, stepIds, hasCommands };
}

export type ProjectChangeSummary = ReturnType<typeof summarizeProjectChanges>;
