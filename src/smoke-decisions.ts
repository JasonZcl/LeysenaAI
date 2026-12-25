import { api, type Meta, type Msg } from "./core";

type Checks = {
  wait: (check: () => boolean | Promise<boolean>, name: string) => Promise<void>;
  button: (name: string) => HTMLButtonElement | undefined;
  send: (body: string) => Promise<void>;
  escape: () => void;
};

// Use the actual composer in an ordinary conversation. Each decision and its
// optional generation must produce exactly one user/assistant pair.
export async function checkModelDecisions(
  profile: string,
  { wait, button, send, escape }: Checks,
) {
  const title = "模型决策回归";
  const { id } = await api<{ id: string }>("send", { profile, body: title });
  const rows = () => api<Msg[]>("messages", { id });
  const prompt = () => document.querySelector<HTMLTextAreaElement>("#prompt");
  const jobs = async () =>
    (await api<Meta>("overview")).jobs.map((job) => job.id).sort().join(",");
  const before = await jobs();
  await wait(() => !!button(title), "decision-chat-created");
  button(title)!.click();
  await wait(
    () =>
      !!document.querySelector(".messages")?.textContent?.includes(title) &&
      !!document.querySelector('#send:enabled:not([title="停止生成"])'),
    "decision-chat-open",
  );
  async function turn(body: string, name: string) {
    const length = (await rows()).length;
    await send(body);
    await wait(async () => {
      const messages = await rows();
      if (messages.length === length || messages.at(-1)?.state === "running")
        return false;
      const last = messages.at(-1)!;
      if (
        messages.length !== length + 2 ||
        messages.at(-2)?.body !== body ||
        last.state !== "done" ||
        last.projectMode ||
        last.body.includes("leysena_tool")
      )
        throw Error(name + ": " + (last.notice || last.body).slice(0, 120));
      return !prompt()?.value &&
        !!document.querySelector('#send:enabled:not([title="停止生成"])');
    }, name);
    return (await rows()).at(-1)!;
  }
  function suggestion(action: string, body: string) {
    const articles = [...document.querySelectorAll(".messages article")];
    if (articles.at(-2)?.querySelector(".plain")?.textContent !== body) return;
    return articles.at(-1)?.querySelector<HTMLButtonElement>(
      `button[data-suggest-action="${action}"]:enabled`,
    );
  }

  const csv = await turn(
    "青竹六件，白桦九件。让仓库同事拿到就能按列导入。",
    "model-selects-csv",
  );
  if (csv.workflow !== 8 || !csv.body.includes("青竹"))
    throw Error("CSV was not generated in the original turn");
  await wait(async () => {
    const [result] = await api<Msg[]>("result", { mid: csv.id });
    return !!result.original?.endsWith(".csv");
  }, "model-csv-original");
  const encoded = await api<string>("original", { mid: csv.id });
  const original = new TextDecoder().decode(
    Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0)),
  );
  if (!original.includes('"青竹","6"') || !original.includes('"白桦","9"'))
    throw Error("exported CSV values did not match the model reply");

  const discussion = await turn(
    "每隔五分钟生成一次库存简报，这种定时任务有什么缺点？",
    "schedule-discussion-only",
  );
  if (
    discussion.tool ||
    discussion.workflow != null ||
    discussion.body !== "频率太高时，相邻两次简报可能内容重复。" ||
    document.querySelector("[data-suggest-action], [role=dialog]") ||
    (await jobs()) !== before
  )
    throw Error("discussion unexpectedly created a schedule");

  const lookup = "替我核对一条刚公布的消息，我想知道原出处。";
  const search = await turn(lookup, "model-suggests-search");
  if (search.tool !== "suggest:search") throw Error("search bypassed approval");
  await wait(() => !!suggestion("search", lookup), "search-awaits-approval");

  const picker = document.querySelector<HTMLInputElement>(
    '.composeTools input[type="file"]',
  )!;
  const data = new DataTransfer();
  data.items.add(new File(["临时内容"], "临时.txt", { type: "text/plain" }));
  picker.files = data.files;
  picker.dispatchEvent(new Event("change", { bubbles: true }));
  const attachment = () => document.querySelector<HTMLButtonElement>(".attached button");
  await wait(() => attachment()?.textContent === "临时.txt", "attach-local-doc");
  const command = "每隔20分钟生成文档";
  const temporary = await turn(command, "schedule-temporary-file");
  if (temporary.tool !== "suggest:schedule-new") throw Error("missing schedule action");
  await wait(() => !!suggestion("schedule-new", command), "schedule-attachment-review");
  suggestion("schedule-new", command)!.click();
  await wait(
    () =>
      attachment()?.textContent === "临时.txt" &&
      prompt()?.value === command &&
      !document.querySelector("[role=dialog]") &&
      !!document.querySelector(".appFeedbackToast")?.textContent?.includes("草稿已保留"),
    "schedule-keeps-attachments",
  );
  attachment()!.click();
  await wait(() => !attachment(), "schedule-attachment-cleared");

  const request = "每隔五分钟生成一次库存简报";
  const proposal = await turn(request, "schedule-model-suggestion");
  if (proposal.tool !== "suggest:schedule-new") throw Error("missing schedule proposal");
  await wait(() => !!suggestion("schedule-new", request), "schedule-awaits-click");
  if (document.querySelector("[role=dialog]") || (await jobs()) !== before)
    throw Error("schedule started before confirmation");
  suggestion("schedule-new", request)!.click();
  await wait(
    () =>
      !!button("保存并启用") &&
      !!document.querySelector<HTMLTextAreaElement>("[role=dialog] form textarea")
        ?.value.includes("库存简报") &&
      !!document.querySelector('[role=dialog] option[value="interval"]:checked'),
    "schedule-opens-editor-on-click",
  );
  escape();
  await wait(() => !document.querySelector("[role=dialog]"), "schedule-cancel");
  if ((await jobs()) !== before) throw Error("cancelled schedule was saved");
  button("工作台")!.click();
  await wait(() => !!prompt(), "schedule-return-to-chat");
}
