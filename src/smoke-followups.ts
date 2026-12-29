import { api, type Msg } from "./core";
import type { QueuedRow } from "./followups";

export async function checkFollowups({
  wait,
  button,
  set,
}: {
  wait: (
    check: () => boolean | Promise<boolean>,
    point: string,
  ) => Promise<void>;
  button: (text: string) => HTMLButtonElement | undefined;
  set: (node: HTMLTextAreaElement, text: string) => void;
}) {
  const base = "http://127.0.0.1:42971";
  const profile = await api<string>("saveProfile", {
    name: "追问验证",
    url: base + "/v1",
    protocol: "chat",
    model: "followups",
  });
  const signal = async (path: string) =>
    (
      await api<{ status: number }>("testProxy", {
        mode: "direct",
        endpoint: base + "/followups/" + path,
      })
    ).status === 200;
  const { id } = await api<{ id: string }>("send", {
    profile,
    body: "A",
    codeAgent: false,
  });
  const messages = () => api<Msg[]>("messages", { id });
  const pending = () => api<QueuedRow[]>("outbox", { id });
  const prompt = () => document.querySelector<HTMLTextAreaElement>("#prompt")!;
  const click = (selector: string) =>
    document.querySelector<HTMLButtonElement>(selector)!.click();
  // The held row can appear before the priority item disappears. Verify
  // identity against the native outbox and never click the item in transit.
  const discard = async (remaining: number, point: string) => {
    const before = await pending();
    const held = before.find((row) => row.reason);
    if (before.length !== remaining + 1 || !held)
      throw Error("Unexpected held queue before " + point);
    const remove =
      '.followupItem.held[data-item="' +
      held.id +
      '"] button[title="移除待发消息"]:enabled';
    await wait(
      () =>
        document.querySelectorAll(".followupItem").length === before.length &&
        !!document.querySelector(remove),
      point + "-ready",
    );
    click(remove);
    await wait(async () => {
      const after = await pending();
      if (after.length !== remaining || after.some((row) => row.id === held.id))
        return false;
      return (
        document.querySelectorAll(".followupItem").length === remaining &&
        after.every(
          (row) =>
            !!document.querySelector(
              '.followupItem[data-item="' + row.id + '"]',
            ),
        )
      );
    }, point);
  };
  const enter = () =>
    prompt().dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        cancelable: true,
      }),
    );
  const queue = async (text: string, index: number) => {
    set(prompt(), text);
    await wait(
      () => !!document.querySelector("#queue-send:enabled"),
      "queue-ready-" + text,
    );
    if (text === "B") enter();
    else click("#queue-send");
    await wait(
      () =>
        !prompt().value &&
        document.querySelectorAll(".followupItem").length === index,
      "queued-" + text,
    );
  };
  const begin = async (body: string) => {
    const run = await api<{ mid: number }>("send", {
      profile,
      id,
      body,
      codeAgent: false,
    });
    await wait(
      async () =>
        !!document.querySelector("#pause") && (await signal("ready/" + body)),
      "ready-" + body,
    );
    return run;
  };
  await wait(async () => !!button("A") && (await signal("ready/A")), "ready-A");
  button("A")!.click();
  await wait(() => !!document.querySelector("#pause"), "opened-A");
  await queue("B", 1);
  await queue("X", 2);
  const edit = '.followupItem:last-child button[title="取回编辑"]';
  set(prompt(), "未发草稿");
  click(edit);
  if (prompt().value !== "未发草稿" || (await pending()).length !== 2)
    throw Error("edit destroyed another draft");
  set(prompt(), "");
  click(edit);
  await wait(
    () =>
      prompt().value === "X" &&
      document.querySelectorAll(".followupItem").length === 1,
    "withdraw-into-empty-composer",
  );
  await queue("C", 2);
  if ((await messages()).length !== 2)
    throw Error("queue became history before dispatch");
  click("button.new");
  await wait(
    () =>
      !!document.querySelector(".newChat #prompt") &&
      !document.querySelector(".followupItem"),
    "other-chat-isolated",
  );
  set(prompt(), "另一个会话的草稿");
  if (!(await signal("release/A"))) throw Error("missing first request");
  await wait(async () => {
    const rows = await messages();
    if (rows.length < 6 || rows[5].state === "running") return false;
    if (rows[5].body !== "已完成 C")
      throw Error("bad FIFO " + rows.map((r) => r.body).join("|"));
    return !(await pending()).length && (await signal("ordered/all"));
  }, "exactly-once-fifo-away");
  if (prompt().value !== "另一个会话的草稿")
    throw Error("background response stole focus");
  button("A")!.click();
  await wait(
    () => !!document.querySelector(".messages") && !prompt().value,
    "returned-to-A",
  );

  await begin("D");
  click("#pause");
  await wait(
    () => !!document.querySelector('#pause[title="继续接收"]'),
    "paused-D",
  );
  await queue("X", 1);
  click("#send");
  await wait(
    () =>
      !!document.querySelector(".followupItem.held") &&
      !document.querySelector("#pause"),
    "manual-stop-holds-followup",
  );
  if ((await messages()).length !== 8)
    throw Error("manual stop started another turn");
  await discard(0, "discard-held");
  const previous = await begin("E");
  await queue("X", 1);
  await queue("G", 2);
  set(prompt(), "仍在编辑");
  click(".followupItem:last-child .prioritizeQueued");
  await wait(async () => {
    const rows = await messages();
    if (rows.length < 12 || rows[11].state === "running") return false;
    if (
      rows[11].body !== "改为处理 G" ||
      rows[9].state !== "stopped" ||
      rows[9].id !== previous.mid
    )
      throw Error("lost corrected goal " + rows[11].body);
    return (
      !document.querySelector("#pause") &&
      !!document.querySelector(".followupItem.held")
    );
  }, "priority-supersedes-stale-queue");
  if (prompt().value !== "仍在编辑")
    throw Error("prioritizing destroyed the draft");
  set(prompt(), "");
  await discard(0, "remove-obsolete");
  await begin("F");
  await queue("FAIL", 1);
  await queue("X", 2);
  if (!(await signal("release/F"))) throw Error("missing F");
  await wait(async () => {
    const rows = await messages();
    return (
      rows.length === 16 &&
      rows[15].state === "failed" &&
      !!document.querySelector(".followupItem.held")
    );
  }, "failure-holds-next");
  const badge = () => button("A")?.querySelector('[data-activity="held"]');
  await wait(() => !!badge(), "failed-queue-sidebar-badge");
  if (!(await signal("ordered/all")) || (await pending())[0]?.body !== "X")
    throw Error("stale queued operation issued");
  click("button.new");
  await wait(
    () => !!badge() && !document.querySelector(".followupItem"),
    "held-away",
  );
  button("A")!.click();
  await wait(
    () => !!document.querySelector(".followupItem.held"),
    "held-on-return",
  );
  click(edit);
  await wait(
    () =>
      !badge() &&
      prompt().value === "X" &&
      !document.querySelector(".followupItem"),
    "held-draft-restored-once",
  );
  set(prompt(), "");
  await begin("H");
  await queue("X", 1);
  await queue("原内容", 2);
  const openText = ".followupItem:last-child button.followupText";
  const editor = () =>
    document.querySelector<HTMLTextAreaElement>(".queuedEditor textarea");
  click(openText);
  await wait(() => editor()?.value === "原内容", "opened-text-editor");
  set(editor()!, "新内容");
  if (!(await signal("release/H"))) throw Error("missing H");
  await wait(
    () =>
      document.querySelectorAll(".followupItem.held").length === 2 &&
      editor()?.value === "新内容" &&
      !!document
        .querySelector(".queuedEditor [role=status]")
        ?.textContent?.includes("取回再发送"),
    "reply-holds-chain-during-edit",
  );
  click(".queuedEditor .primary");
  await wait(
    async () =>
      !editor() &&
      (await pending()).map((draft) => draft.body).join() === "X,新内容" &&
      (await messages()).at(-1)?.body === "已完成 H" &&
      (await signal("ordered/all")),
    "saved-held-queue-not-sent",
  );
  for (const remaining of [1, 0]) {
    await discard(remaining, "held-drafts-remaining-" + remaining);
  }
  await begin("Q");
  const png = await (await fetch("/logo.png")).blob();
  const paste = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(paste, "clipboardData", {
    value: {
      files: [
        new File(["未发送的文字附件"], "note.txt", { type: "text/plain" }),
        new File([png], "sample.png", { type: "image/png" }),
      ],
    },
  });
  prompt().dispatchEvent(paste);
  const attachments = () =>
    document.querySelectorAll(".composer .attached button");
  await wait(() => attachments().length === 2, "queued-attachments-loaded");
  await queue("旧标题", 1);
  click(openText);
  await wait(
    () =>
      editor()?.value === "旧标题" &&
      document.querySelectorAll(".queuedEditor li").length === 2 &&
      !!document
        .querySelector(".queuedEditor ul")
        ?.textContent?.includes("note.txt"),
    "queue-attachment-names-only",
  );
  set(editor()!, "弃用的编辑");
  click(".queuedEditor button[title=关闭]");
  await wait(
    () => !!document.querySelector(".appConfirmDestructive"),
    "unsaved-edit-protected",
  );
  click(".appConfirmDestructive");
  await wait(
    async () => !editor() && (await pending())[0]?.body === "旧标题",
    "discard-only-edit",
  );
  click(openText);
  await wait(() => editor()?.value === "旧标题", "reopen-original");
  set(editor()!, "请核对附件");
  await wait(
    () => !!document.querySelector(".queuedEditor .primary:enabled"),
    "save-ready-with-files",
  );
  click(".queuedEditor .primary");
  await wait(
    async () => !editor() && (await pending())[0]?.body === "请核对附件",
    "updated-prompt-keeping-attachments",
  );
  const [row] = await pending();
  if (
    row.attachments !== 2 ||
    "files" in row ||
    "images" in row ||
    JSON.stringify(row).includes("未发送的文字附件")
  )
    throw Error("queue preview copied attachment data");
  await api("savePref", { id: "approval", value: "assist" });
  if (!(await signal("release/Q"))) throw Error("missing Q");
  await wait(
    () =>
      !!document.querySelector(".followupItem.held") &&
      !document.querySelector("#pause"),
    "changed-permission-keeps-attachments-local",
  );
  if ((await messages()).at(-1)?.body !== "已完成 Q")
    throw Error("private queued attachments dispatched under different policy");
  click(edit);
  await wait(
    () =>
      prompt().value === "请核对附件" &&
      attachments().length === 2 &&
      !!document.querySelector(".composer .attached img") &&
      !!document
        .querySelector(".composer .attached")
        ?.textContent?.includes("note.txt") &&
      !document.querySelector(".followupItem"),
    "restored-both-attachment-types",
  );
}
