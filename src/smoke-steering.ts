import { api, type Msg } from "./core";
import type { QueuedRow } from "./followups";

type Step = { id: number; tool: string; state: string; canUndo: boolean };
type Status = { active: boolean; steps: Step[] };

export async function checkSteering({
  wait,
  button,
  set,
  closeSettings,
  preview,
}: {
  wait: (
    check: () => boolean | Promise<boolean>,
    point: string,
  ) => Promise<void>;
  button: (text: string) => HTMLButtonElement | undefined;
  set: (node: HTMLTextAreaElement, text: string) => void;
  closeSettings: () => Promise<void>;
  preview: boolean;
}) {
  const base = "http://127.0.0.1:42971";
  const project = "本轮补充测试";
  const folder = "test-project";
  const goal = "检查并修改示例文件";
  const profile = await api<string>("saveProfile", {
    name: project,
    url: base + "/v1",
    protocol: "chat",
    model: "project-steer",
  });
  await api("savePref", { id: "approval", value: "ask" });
  await api("folder", { id: folder, kind: "project", name: project, docs: [] });
  const root = await api<string>("seedCode");
  const options = {
    folder,
    profile,
    autoProject: true,
    agentProject: folder,
    agentRoot: root,
    agentApproval: "ask",
  };
  const run = await api<{ id: string; mid: number }>("send", {
    ...options,
    body: goal,
    images: [
      {
        name: "first.png",
        mediaType: "image/png",
        data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      },
    ],
  });
  const { id, mid } = run;
  const messages = () => api<Msg[]>("messages", { id });
  const status = () => api<Status>("agentStatus", { mid });
  const outbox = () => api<QueuedRow[]>("outbox", { id });
  const probe = async (stage: string) =>
    (
      await api<{ status: number }>("testProxy", {
        mode: "direct",
        endpoint: base + "/steering/" + stage,
      })
    ).status === 200;
  const exists = (selector: string) => !!document.querySelector(selector);
  const click = (selector: string) => {
    const node = document.querySelector<HTMLButtonElement>(selector);
    if (!node || node.disabled) throw Error("unavailable control " + selector);
    node.click();
  };
  const prompt = () => document.querySelector<HTMLTextAreaElement>("#prompt")!;
  const enter = (ctrlKey = false, isComposing = false) =>
    prompt().dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        ctrlKey,
        isComposing,
        bubbles: true,
        cancelable: true,
      }),
    );
  const type = async (value: string, primary: "queue" | "steer" = "queue") => {
    set(prompt(), value);
    await wait(
      () =>
        exists("#" + primary + "-send.followupPrimary:enabled") &&
        exists("#queue-send:enabled") &&
        exists("#steer-send:enabled"),
      "ready-" + value,
    );
  };
  const labels = () =>
    [...document.querySelectorAll(".followupText span")]
      .map((element) => element.textContent)
      .join();
  const queued = async (value: string, index: number) => {
    await type(value);
    enter();
    await wait(
      () =>
        !prompt().value &&
        document.querySelectorAll(".followupItem").length === index,
      "queue-" + value,
    );
  };
  await wait(() => !!button(project), "steering-project");
  if (button(project)!.getAttribute("aria-expanded") !== "true")
    button(project)!.click();
  await wait(() => !!button(goal), "steering-chat");
  button(goal)!.click();
  await wait(async () => {
    const [_, reply] = await messages();
    if (reply.state !== "running")
      throw Error("unexpected end " + reply.body + reply.notice);
    return exists(".projectApproval") && exists("#pause");
  }, "steering-await-approval");
  const previous = (await status()).steps.at(-1)!;
  if (previous.tool !== "replace_text" || previous.state !== "waiting")
    throw Error("expected a write proposal");
  if (preview) {
    await queued("列出可能受影响的文件", 1);
    await queued("给改动补上边界测试", 2);
    await queued("再检查一次示例项目", 3);
    await queued("概括修改内容，区分已验证和未验证的部分", 4);
    await type("先保留原有接口，确认对旧版本的影响。");
    return;
  }
  await queued("核对旧值", 1);
  const list = document.querySelector<HTMLElement>(".followupQueue")!;
  list.style.maxHeight = "68px";
  await queued("核对甲", 2);
  await queued("保留原始值", 3);
  await wait(
    () =>
      list.scrollTop > 0 &&
      list.scrollHeight - list.scrollTop <= list.clientHeight + 1,
    "queue-reveals-newest",
  );
  click('.followupItem:nth-child(2) button[title="上移"]');
  await wait(
    () => labels() === "核对甲,核对旧值,保留原始值" && list.scrollTop <= 1,
    "queue-reordered",
  );
  list.style.removeProperty("max-height");
  const order = (await outbox()).map((row) => row.id).join();
  set(prompt(), "other-draft");
  click('.followupToggle[aria-expanded="true"]');
  await wait(
    () =>
      list.hidden &&
      !list.clientHeight &&
      !!document.querySelector(".followupToggle")?.textContent?.includes("3"),
    "folded-queue-keeps-count",
  );
  click('.followupToggle[aria-expanded="false"]');
  await wait(() => {
    const height =
      list.querySelector<HTMLElement>(".followupItem")!.offsetHeight;
    return (
      !list.hidden &&
      prompt().value === "other-draft" &&
      height > 0 &&
      list.clientHeight >= height * 2 &&
      list.clientHeight % height === 0
    );
  }, "expanded-queue-shows-whole-rows");
  click(".followupItem:nth-child(2) button.followupText");
  const editor = () =>
    document.querySelector<HTMLTextAreaElement>(".queuedEditor textarea");
  await wait(
    () => editor()?.value === "核对旧值" && document.activeElement === editor(),
    "queue-editor-readable",
  );
  set(editor()!, "核对乙");
  await wait(
    () => exists(".queuedEditor .primary:enabled"),
    "queue-editor-dirty",
  );
  editor()!.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Enter",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    }),
  );
  await wait(
    async () =>
      !editor() &&
      document.activeElement ===
        list.querySelector(".followupItem:nth-child(2) button.followupText") &&
      labels() === "核对甲,核对乙,保留原始值" &&
      prompt().value === "other-draft" &&
      (await outbox()).map((row) => row.id).join() === order,
    "queue-edited-in-place-keeps-draft-and-order",
  );
  set(prompt(), "");
  if (
    !exists('.followupItem:first-child button[title="上移"]:disabled') ||
    !exists('.followupItem:last-child button[title="下移"]:disabled')
  )
    throw Error("invalid queue boundaries");
  for (const width of [320, 480, 630]) {
    list.style.width = width + "px";
    if (list.scrollWidth > list.clientWidth + 1)
      throw Error("queue overflow at " + width);
  }
  list.style.removeProperty("width");
  click("#pause");
  await wait(() => exists('#pause[title="继续后续步骤"]'), "steering-paused");
  const png = await (await fetch("/logo.png")).blob();
  const paste = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(paste, "clipboardData", {
    value: {
      files: [
        new File(["来自追问的文字附件"], "note.txt", { type: "text/plain" }),
        new File([png], "sample.png", { type: "image/png" }),
      ],
    },
  });
  prompt().dispatchEvent(paste);
  await wait(
    () => document.querySelectorAll(".composer .attached button").length === 2,
    "steering-attachments",
  );
  await type("暂不修改");
  if (!enter(true, true) || prompt().value !== "暂不修改")
    throw Error("IME composition triggered steering");
  enter(true);
  await wait(async () => {
    const pending = await outbox();
    return (
      !prompt().value &&
      pending[0]?.target === "current" &&
      pending[0].attachments === 2 &&
      pending
        .slice(1)
        .map((row) => row.id)
        .join() === order &&
      !exists(".projectApproval") &&
      (await status()).steps.at(-1)?.state === "superseded"
    );
  }, "steering-revokes-approval-while-paused");
  const accepted = await api("agentApprove", {
    mid,
    step: previous.id,
    allow: true,
  }).then(
    () => true,
    () => false,
  );
  if (accepted) throw Error("stale approval accepted");
  await type("other-draft");
  click('.steerQueued[aria-label="补充本轮 保留原始值"]');
  await wait(async () => {
    const pending = await outbox();
    return (
      pending.map((row) => row.target).join() ===
        "current,current,either,either" &&
      labels() === "暂不修改,保留原始值,核对甲,核对乙"
    );
  }, "steering-promoted-in-order");
  if (
    prompt().value !== "other-draft" ||
    (await messages())[0].body !== goal ||
    (await probe("stream"))
  )
    throw Error("pending correction overwrote draft or resumed task");
  click("#pause");
  await wait(async () => {
    const rows = await messages();
    if (rows[1].state !== "running")
      throw Error("early result " + rows[1].body + rows[1].notice);
    return (
      rows.length === 2 &&
      rows[1].id === mid &&
      rows[0].body.includes("保留原始值") &&
      rows[0].pictures === 2 &&
      document.querySelectorAll(".messagePictures img").length === 2 &&
      rows[0].filenames.includes("note.txt") &&
      labels() === "核对甲,核对乙" &&
      (await probe("stream"))
    );
  }, "steering-merged-in-same-turn");
  button("设置")!.click();
  await wait(
    () => exists('[data-followup-mode="queue"][aria-pressed=true]'),
    "steering-safe-default",
  );
  click('[data-followup-mode="steer"]');
  await wait(
    () =>
      exists('[data-followup-mode="steer"][aria-pressed=true]') &&
      localStorage.getItem("projectFollowup") === "steer",
    "steering-opt-in",
  );
  await closeSettings();
  await type("请再次读取核实", "steer");
  enter();
  await wait(async () => {
    const rows = await messages();
    if (
      rows[1].state !== "running" &&
      rows[1].body !== "已按新要求回读，文件保持原样。"
    )
      throw Error("correction lost " + rows[1].body + rows[1].notice);
    if (rows.length < 6 || rows.at(-1)?.state === "running") return false;
    if (
      rows.length !== 6 ||
      rows[1].id !== mid ||
      rows[1].state !== "done" ||
      rows[0].body.split("【本轮补充】").length !== 4 ||
      rows
        .slice(2)
        .map((m) => m.body)
        .join() !== "核对甲,已完成核对甲,核对乙,已完成核对乙"
    )
      throw Error("wrong turn order " + rows.map((m) => m.body).join("|"));
    return !(await outbox()).length && (await probe("ok"));
  }, "steering-cancels-stale-stream-and-advances-queue");
  const log = await status();
  if (
    log.active ||
    log.steps.some((step) => step.canUndo) ||
    log.steps.map((step) => step.tool + "/" + step.state).join() !==
      "read_file/done,replace_text/superseded,read_file/done"
  )
    throw Error(
      "unexecuted proposal has effects or previously completed steps repeated",
    );
  await wait(
    () =>
      !exists("#pause") &&
      !exists(".followupItem") &&
      !!document.querySelector("main")?.textContent?.includes("已完成核对乙"),
    "steering-history-visible",
  );
  const stale = await api("steer", {
    ...options,
    id,
    mid,
    body: "不得另起一轮",
  }).then(
    () => true,
    () => false,
  );
  if (stale || (await messages()).length !== 6)
    throw Error("late correction started a new task");

  const commandTask = async (body: string) => {
    const run = await api<{ id: string; mid: number }>("send", {
      ...options,
      body,
    });
    const log = () => api<Status | null>("agentStatus", { mid: run.mid });
    const history = () => api<Msg[]>("messages", { id: run.id });
    await wait(async () => {
      const step = (await log())?.steps.at(-1);
      const last = (await history()).at(-1)!;
      if (last.state !== "running")
        throw Error("early command end " + last.body + last.notice);
      return step?.tool === "run_command" && step.state === "waiting";
    }, "approval-" + body);
    return { run, log, history };
  };
  const running = await commandTask("运行单次检查");
  await api("agentApprove", {
    mid: running.run.mid,
    step: (await running.log())!.steps[0].id,
    allow: true,
  });
  await wait(() => probe("started"), "steering-command-really-started");
  await api("steer", { ...options, ...running.run, body: "请仅总结结果" });
  const [queuedCorrection] = await api<QueuedRow[]>("outbox", {
    id: running.run.id,
  });
  if (queuedCorrection?.target !== "current" || !(await probe("release")))
    throw Error("steering interrupted a running command");
  await wait(async () => {
    const history = await running.history();
    const status = await running.log();
    if (status?.active || history[1].state === "running") return false;
    if (
      history.length !== 2 ||
      history[1].body !== "检查已完成一次。" ||
      status?.steps.length !== 1 ||
      status.steps[0]?.state !== "done"
    )
      throw Error(
        "command result not preserved " + history[1].body + history[1].notice,
      );
    return true;
  }, "steering-command-ended-once");

  const paused = await commandTask("暂停后取消检查");
  await api("pause", paused.run);
  await api("steer", { ...options, ...paused.run, body: "只读核对" });
  await api("stop", paused.run);
  await wait(async () => {
    if ((await paused.log())?.active) return false;
    const history = await paused.history();
    const pending = await api<QueuedRow[]>("outbox", { id: paused.run.id });
    return (
      history.length === 2 &&
      history[1].state === "stopped" &&
      history[0].body === "暂停后取消检查" &&
      pending.length === 1 &&
      !!pending[0].reason &&
      pending[0].body === "只读核对"
    );
  }, "steering-stop-keeps-unapplied-correction-local");
}
