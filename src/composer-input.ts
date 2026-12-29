import { uiText } from "./language.ts";
import type { Attachment, Draft, Msg, Picture } from "./core";

export function slashQuery(body: string) {
  // Keep paths, plain sentences and multiline input editable as ordinary text.
  if (!/^\/[\p{L}\p{N}]{0,14}$/u.test(body)) return null;
  return body.slice(1).toLowerCase();
}

export function promptKey(event: KeyboardEvent, index: number, count: number) {
  const { key, shiftKey, metaKey, altKey, ctrlKey } = event;
  if (event.isComposing || event.keyCode === 229 || shiftKey) return;
  if (key === "Enter") return count ? "select" : "send";
  if (metaKey || altKey || ctrlKey) return;
  if (count) {
    if (key === "Tab") return "select";
    if (key === "Escape") return "dismiss";
    if (key === "ArrowDown") return (index + 1) % count;
    if (key === "ArrowUp") return (index + count - 1) % count;
  } else if (key === "ArrowUp") return "recall";
  else if (key === "ArrowDown") return "newer";
}

type PromptRow = Pick<Msg, "id" | "user" | "body" | "hasOlder">;
type Recall = {
  original: Draft;
  selected: Draft;
  prompts: string[];
  index: number;
  before?: number;
  pending?: symbol;
};

function appendPrompts(
  state: Recall,
  rows: readonly PromptRow[],
  more: boolean,
) {
  for (let i = rows.length - 1; i >= 0; i--) {
    const { user, body } = rows[i];
    if (user === 1 && body?.trim()) state.prompts.push(body);
  }
  state.before = more ? rows[0]?.id : undefined;
}

// Keep history independent of the virtualized message list. A recalled draft
// is temporary until edited, so leaving the chat preserves the original.
export class PromptHistory {
  private state?: Recall;

  cancelLoad() {
    if (this.state) this.state.pending = undefined;
  }

  sync(draft: Draft) {
    if (this.state?.selected !== draft) this.state = undefined;
  }

  leave(draft: Draft) {
    this.sync(draft);
    const original = this.state?.original ?? draft;
    this.state = undefined;
    return original;
  }

  canMove(
    direction: "recall" | "newer",
    draft: Draft,
    input: HTMLTextAreaElement,
  ) {
    this.sync(draft);
    const { selectionStart: start, selectionEnd: end, value } = input;
    if (draft.images.length || draft.files.length || start !== end)
      return false;
    if (this.state) return start === 0 || end === value.length;
    if (direction === "newer") return false;
    if (start === 0) return true;
    if (end !== value.length || value.includes("\n")) return false;
    // A long line can wrap even without a newline. In that case Up should
    // still move the caret to the previous visual line.
    const style = getComputedStyle(input);
    const width =
      input.clientWidth -
      parseFloat(style.paddingLeft) -
      parseFloat(style.paddingRight);
    const context = document.createElement("canvas").getContext("2d");
    if (!context) return false;
    context.font = style.font;
    return context.measureText(value).width <= width;
  }

  async move(
    direction: "recall" | "newer",
    draft: Draft,
    messages: readonly PromptRow[],
    more: boolean,
    older: (before: number) => Promise<PromptRow[]>,
  ) {
    this.sync(draft);
    if (!this.state) {
      if (direction === "newer") return;
      this.state = { original: draft, selected: draft, prompts: [], index: -1 };
      appendPrompts(this.state, messages, more);
    }
    const state = this.state;
    const index = state.index + (direction === "recall" ? 1 : -1);
    if (index < 0) return this.leave(draft);
    if (direction === "newer") this.cancelLoad();
    if (state.pending) return;
    while (index >= state.prompts.length && state.before !== undefined) {
      const before = state.before;
      const request = Symbol();
      state.pending = request;
      try {
        const rows = await older(before);
        if (this.state !== state || state.pending !== request) return;
        appendPrompts(state, rows, !!rows[0]?.hasOlder && rows[0].id < before);
      } catch (error) {
        // A failure from a cancelled visit must not show up in another chat.
        if (this.state === state && state.pending === request) throw error;
        return;
      } finally {
        if (state.pending === request) state.pending = undefined;
      }
    }
    if (index >= state.prompts.length) {
      if (state.index === -1) this.state = undefined;
      return;
    }
    state.index = index;
    state.selected = { ...state.original, body: state.prompts[index] };
    return state.selected;
  }
}

// Every visit owns its pending batches, including a return to the same chat.
export async function readAttachments(
  files: File[],
  current: () => Draft | undefined,
  readFile: (file: File) => Promise<Attachment>,
  picture: (file: File) => Promise<Picture>,
) {
  const images: Picture[] = [];
  const docs: Attachment[] = [];
  for (const file of files) {
    const draft = current();
    if (!draft) return;
    if (file.type.startsWith("image/")) {
      if (draft.images.length + images.length >= 4)
        throw Error(uiText("每轮最多添加 4 张图片"));
      images.push(await picture(file));
    } else {
      if (draft.files.length + docs.length >= 4)
        throw Error(uiText("每轮最多添加 4 份资料"));
      docs.push(await readFile(file));
    }
  }
  const draft = current();
  if (!draft) return;
  if (draft.files.length + docs.length > 4)
    throw Error(uiText("每轮最多添加 4 份资料"));
  if (draft.images.length + images.length > 4)
    throw Error(uiText("每轮最多添加 4 张图片"));
  return { files: docs, images };
}
