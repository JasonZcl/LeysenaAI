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
  click('.followupItem button[title="移除待发消息"]');
  await wait(() => !document.querySelector(".followupItem"), "discard-held");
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
  click('.followupItem button[title="移除待发消息"]');
  await wait(() => !document.querySelector(".followupItem"), "remove-obsolete");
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
  await queue("请核对附件", 1);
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
