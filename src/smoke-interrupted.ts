import { api, type Msg } from "./core";

type Step = { id: number; tool: string; state: string };
type Status = { active: boolean; steps: Step[] };

// Interrupt a real project agent between an approved edit and a pending
// command. The follow-up goes through the ordinary automatic composer.
export async function checkProjectInterruption({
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
  const folder = "test-project";
  const name = "中断回执验证";
  const title = "修改示例值并运行检查";
  const profile = await api<string>("saveProfile", {
    name: "中断恢复验证",
    url: "http://127.0.0.1:42971/v1",
    protocol: "chat",
    model: "project-interrupted",
  });
  await api("savePref", { id: "approval", value: "ask" });
  await api("folder", { id: folder, kind: "project", name, docs: [] });
  const run = await api<{ id: string; mid: number }>("send", {
    body: title,
    profile,
    folder,
    autoProject: true,
    agentProject: folder,
    agentRoot: await api<string>("seedCode"),
    agentApproval: "ask",
  });
  const messages = () => api<Msg[]>("messages", { id: run.id });
  const status = (mid: number) => api<Status | null>("agentStatus", { mid });
  const pending = async (tool: string, previous?: number) => {
    let step = 0;
    await wait(async () => {
      const last = (await messages()).at(-1)!;
      if (last.state !== "running")
        throw Error("project stopped early " + (last.notice || last.body));
      const current = (await status(run.mid))?.steps.at(-1);
      if (current?.state !== "waiting" || current.id === previous) return false;
      if (current.tool !== tool)
        throw Error("unexpected approval " + current.tool);
      step = current.id;
      return true;
    }, "interrupted-wait-" + tool);
    return step;
  };
  const edit = await pending("replace_text");
  await api("agentApprove", {
    mid: run.mid,
    step: edit,
    allow: true,
  });
  await pending("run_command", edit);
  await api("stop", run);
  await wait(async () => {
    const prior = await status(run.mid);
    if (
      !prior ||
      prior.active ||
      (await messages()).at(-1)?.state !== "stopped"
    )
      return false;
    if (
      prior.steps.map((s) => s.tool + "/" + s.state).join() !==
      "read_file/done,replace_text/done,run_command/interrupted"
    )
      throw Error("missing partial project receipts");
    return true;
  }, "interrupted-confirm-stop");

  await wait(() => !!button(name), "interrupted-folder");
  const parent = button(name)!;
  if (parent.getAttribute("aria-expanded") !== "true") parent.click();
  await wait(() => !!button(title), "interrupted-chat");
  button(title)!.click();
  await wait(
    () => !!document.querySelector('.projectAudience[data-task-mode="auto"]'),
    "interrupted-automatic",
  );
  const followup = "接着上次的事，只核对文件现状，别再修改或运行命令。";
  const prompt = document.querySelector<HTMLTextAreaElement>("#prompt")!;
  set(prompt, followup);
  const send = () => document.querySelector<HTMLButtonElement>("#send");
  await wait(
    () => prompt.value === followup && send()?.disabled === false,
    "interrupted-ready",
  );
  send()!.click();
  const answer = "已回读并核实修改，先前命令的结果未确认。";
  await wait(async () => {
    const rows = await messages();
    const last = rows.at(-1)!;
    if (rows.length < 4 || last.state === "running") return false;
    if (
      rows.length !== 4 ||
      rows[1].state !== "stopped" ||
      rows[2].body !== followup ||
      last.state !== "done" ||
      last.tool !== "agent" ||
      last.projectMode !== "inspect" ||
      last.body !== answer
    )
      throw Error("bad project continuation " + (last.notice || last.body));
    const resumed = await status(last.id);
    if (
      !resumed ||
      resumed.steps.length !== 1 ||
      resumed.steps[0].tool !== "read_file" ||
      resumed.steps[0].state !== "done"
    )
      throw Error("resumed project replayed a previous operation");
    return true;
  }, "interrupted-read-only-resume");
  await wait(
    () => !!document.querySelector("main")?.textContent?.includes(answer),
    "interrupted-visible",
  );
}
