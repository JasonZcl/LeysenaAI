import type { Draft, Msg } from "./core";
import type { PromptHistory } from "./composer-input";

export type SavedDraft = { draft: Draft; model: string };

// A chat lookup can finish after edits, model changes or attachment reads.
// Snapshot the composer at the actual transition, not the navigation click.
export function leaveComposer(
  drafts: Map<string, SavedDraft>,
  current: SavedDraft & { key: string },
  history: PromptHistory,
  keep: boolean,
) {
  const { key, model } = current;
  const draft = history.leave(current.draft);
  if (keep) return;
  if (
    draft.tool ||
    draft.body ||
    draft.files.length ||
    draft.images.length ||
    draft.codeAgent !== undefined ||
    draft.workflow !== null
  )
    drafts.set(key, { draft, model });
  else drafts.delete(key);
}

// Returning to the same chat restores the exact submitted object. A fresh
// edit, even if its text is identical, owns a different draft.
export function isSubmittedDraft(
  key: string,
  current: Draft,
  submittedKey: string,
  submitted: Draft,
) {
  return key === submittedKey && current === submitted;
}

// The older-page flag belongs to the oldest visible row. Refreshing only the
// tail must not reopen pagination after the reader reached the beginning.
export function refreshMessages(previous: Msg[], recent: Msg[]) {
  if (
    !previous.length ||
    !recent[0]?.hasOlder ||
    previous[0].id >= recent[0].id
  )
    return recent;
  return [...previous.filter((row) => row.id < recent[0].id), ...recent];
}
