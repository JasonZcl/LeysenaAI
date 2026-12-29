import { feedback } from "./native-feedback";
import { uiText } from "./language";
import { useRef, useState } from "react";
import { Paperclip } from "lucide-react";
import { api } from "./core";
import { confirm, Modal } from "./dialogs";
import { webInstruction } from "./web-url";

export type QueuedText = {
  item: number;
  token: string;
  body: string;
  attachments: string[];
};

export function QueuedEditor({
  id,
  original,
  reason,
  onClose,
}: {
  id: string;
  original: QueuedText;
  reason?: string;
  onClose: (error?: string) => void;
}) {
  const [body, setBody] = useState(original.body);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef(false);
  const dirty = body !== original.body;
  const canSave = dirty && (!!body.trim() || !!original.attachments.length);
  async function close(save: boolean) {
    if (pending.current || (save && !canSave)) return;
    pending.current = true;
    try {
      if (
        !save &&
        dirty &&
        !(await confirm(uiText("将保留这条待发消息原来的内容。"), {
          title: uiText("放弃本次修改？"),
          confirmLabel: uiText("放弃修改"),
          cancelLabel: uiText("继续编辑"),
          tone: "danger",
        }))
      )
        return;
      setSaving(true);
      await api("closeQueuedText", {
        id,
        item: original.item,
        token: original.token,
        ...(save && { body, webPrompt: webInstruction(body).prompt }),
      });
      onClose();
    } catch (e) {
      // A rejected save must keep the draft available. A stale token after
      // reopening elsewhere must never trap the user inside this dialog.
      if (save) setError(feedback(String(e)));
      else onClose(feedback(String(e)));
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }
  return (
    <Modal
      title={uiText("编辑待发消息")}
      className="queuedEditor"
      close={() => void close(false)}
      descriptionId="queue-edit-hint"
    >
      <textarea
        aria-label={uiText("待发消息正文")}
        rows={6}
        value={body}
        readOnly={saving}
        onChange={(e) => {
          setBody(e.target.value);
          setError("");
        }}
        onKeyDown={(e) => {
          if (
            e.key === "Enter" &&
            (e.ctrlKey || e.metaKey) &&
            !e.altKey &&
            !e.shiftKey &&
            !e.nativeEvent.isComposing &&
            e.keyCode !== 229
          ) {
            e.preventDefault();
            void close(true);
          }
        }}
      />
      {!!original.attachments.length && (
        <ul aria-label={uiText("保留的附件")}>
          {original.attachments.map((name, index) => (
            <li key={index}>
              <Paperclip aria-hidden="true" />
              <span title={name}>{name}</span>
            </li>
          ))}
        </ul>
      )}
      <p id="queue-edit-hint" role="status">
        {reason
          ? feedback(reason) + uiText("。保存后需取回再发送。")
          : uiText(
              "保留原顺序和附件。若本轮在编辑期间结束，队列会暂停，需取回再发送。",
            )}
      </p>
      {error && <p role="alert">{error}</p>}
      <footer>
        <button
          type="button"
          disabled={saving}
          onClick={() => void close(false)}
        >
          {uiText("取消")}
        </button>
        <button
          type="button"
          className="primary"
          title={navigator.platform.includes("Mac") ? "⌘Enter" : "Ctrl+Enter"}
          aria-keyshortcuts="Control+Enter Meta+Enter"
          disabled={saving || !canSave}
          onClick={() => void close(true)}
        >
          {saving ? uiText("保存中…") : uiText("保存修改")}
        </button>
      </footer>
    </Modal>
  );
}
