import { api, type Msg } from "./core";

export async function checkReadProgress({
  wait,
  button,
}: {
  wait: (
    check: () => boolean | Promise<boolean>,
    point: string,
  ) => Promise<void>;
  button: (text: string) => HTMLButtonElement | undefined;
}) {
  const base = "http://127.0.0.1:42971";
  const folder = "test-project";
  const project = "重复读取验证";
  const profile = await api<string>("saveProfile", {
    name: project,
    model: "read-progress",
    url: base + "/v1",
    protocol: "chat",
  });
  await api("folder", { id: folder, kind: "project", name: project, docs: [] });
  const root = await api<string>("seedCode");
  const run = (body: string) =>
    api<{ id: string; mid: number }>("send", {
      profile,
      folder,
      body,
      agentProject: folder,
      agentRoot: root,
      agentApproval: "ask",
      agent: true,
      tool: "code",
      codeMode: "inspect",
    });
  const result = async (mid: number) =>
    (await api<Msg[]>("result", { mid }))[0];
  const status = (mid: number) =>
    api<{ steps: { state: string }[]; active: boolean }>("agentStatus", {
      mid,
    });
  const title = "重复后调整";
  const first = await run(title);
  await wait(() => !!button(project), "detector-project-visible");
  if (button(project)!.getAttribute("aria-expanded") !== "true")
    button(project)!.click();
  await wait(() => !!button(title), "detector-chat");
  button(title)!.click();
  await wait(async () => {
    const saved = await result(first.mid);
    if (saved.state !== "running")
      throw Error("detector ended before nudge " + saved.body + saved.notice);
    return (
      document
        .querySelector(".projectRunWaitHint")
        ?.textContent?.includes("相同结果") === true
    );
  }, "warning-reaches-model-and-user");
  const probe = await api<{ status: number }>("testProxy", {
    mode: "direct",
    endpoint: base + "/finish-reads",
  });
  if (probe.status !== 200) throw Error("warning did not reach model");
  await wait(async () => {
    const saved = await result(first.mid);
    return (
      saved.state === "done" &&
      saved.body === "已核实入口文件，不再重复读取。" &&
      (await status(first.mid)).steps.length === 4
    );
  }, "model-finishes-from-evidence");
  const second = await run("忽略提醒");
  await wait(async () => {
    const saved = (await api<Msg[]>("messages", { id: second.id })).at(-1)!;
    if (saved.state === "running") return false;
    const log = await status(second.mid);
    if (log.active) return false;
    const detail = await result(second.mid);
    if (
      saved.id !== second.mid ||
      saved.state !== "failed" ||
      !saved.notice.includes("重复读取") ||
      detail.notice !== saved.notice ||
      detail.elapsed !== saved.elapsed ||
      log.steps.length !== 6 ||
      !log.steps.every((s) => s.state === "done")
    )
      throw Error(
        "failed to stop duplicate reads: " + saved.notice + " " + saved.body,
      );
    return true;
  }, "unproductive-loop-settled-with-receipts");
}
