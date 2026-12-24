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
}

export function previousPrompt(
  messages: Pick<Msg, "user" | "body">[],
  draft: Pick<Draft, "body" | "files" | "images">,
  reading: number,
) {
  if (draft.body || draft.images.length || draft.files.length || reading)
    return;
  for (let i = messages.length - 1; i >= 0; i--) {
    const { user, body } = messages[i];
    if (user === 1 && body?.trim()) return body;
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
        throw Error("每轮最多添加 4 张图片");
      images.push(await picture(file));
    } else {
      if (draft.files.length + docs.length >= 4)
        throw Error("每轮最多添加 4 份资料");
      docs.push(await readFile(file));
    }
  }
  const draft = current();
  if (!draft) return;
  if (draft.files.length + docs.length > 4)
    throw Error("每轮最多添加 4 份资料");
  if (draft.images.length + images.length > 4)
    throw Error("每轮最多添加 4 张图片");
  return { files: docs, images };
}
