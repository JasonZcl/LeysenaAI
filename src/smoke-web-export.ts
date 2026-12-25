import { api, type Msg } from "./core";
import type { ProjectStep } from "./project-changes";

export async function checkWebExport({
  wait,
  button,
  set,
}: {
  wait: (
    check: () => boolean | Promise<boolean>,
    label: string,
  ) => Promise<void>;
  button: (label: string) => HTMLButtonElement | undefined;
  set: (input: HTMLTextAreaElement, text: string) => void;
}) {
  const origin = "http://127.0.0.1:42971";
  const profile = await api<string>("saveProfile", {
    name: "网页导出测试",
    model: "web-exports",
    url: origin + "/v1",
    protocol: "chat",
  });
  await api("savePref", { id: "approval", value: "fullAccess" });
  window.dispatchEvent(
    new CustomEvent("approval-changed", { detail: "fullAccess" }),
  );
  const title = "网页导出测试会话";
  const { id } = await api<{ id: string }>("send", { profile, body: title });
  await wait(() => !!button(title), "exports-unbound-chat");
  button(title)!.click();
  const rows = () => api<Msg[]>("messages", { id });
  await wait(
    () =>
      !!document
        .querySelector(".messages")
        ?.textContent?.includes("网页测试就绪"),
    "exports-ordinary-reply",
  );
  const url = origin + "/web-export/123";
  const prompt = document.querySelector<HTMLTextAreaElement>("#prompt")!;
  const request =
    url +
    "把这个地址的页面给我导出HTML。你可以在这个app上面开发一个浏览器访问功能就像codex一样。开始干活吧";
  set(prompt, request);
  await wait(
    () =>
      prompt.value === request &&
      !document.querySelector(".projectAudience, .projectDestination") &&
      !!document.querySelector("#send:enabled"),
    "exports-scope",
  );
  document.querySelector<HTMLButtonElement>("#send")!.click();
  await wait(async () => {
    const messages = await rows();
    if (messages.length < 4) return false;
    if (messages[3].projectMode === "web") return true;
    if (messages[3].state !== "running")
      throw Error("web decision failed: " + (messages[3].notice || messages[3].body));
    return false;
  }, "exports-sent");
  const messages = await rows();
  const mid = messages.at(-1)!.id;
  if (
    messages.at(-1)!.projectMode !== "web" ||
    messages[2].body !== request
  )
    throw Error("wrong web route or url");
  const read = () =>
    api<{ mode: string; active: boolean; steps: ProjectStep[] }>(
      "agentStatus",
      { mid },
    );
  for (const [i, op] of [
    "open",
    "snapshot",
    "login",
    "save_html",
    "snapshot",
    "download",
    "extract",
    "verify",
    "index",
    "zip",
  ].entries()) {
    let clicked = false;
    await wait(
      async () => {
        const run = await read();
        const step = run.steps[i];
        if (!step && !run.active)
          throw Error("missing " + op + ": " + (await rows()).at(-1)?.body);
        if (!step) return false;
        if (step.input.op !== op || step.state === "error")
          throw Error(
            "bad " + op + " " + JSON.stringify(step.output)?.slice(0, 450),
          );
        if (step.state === "waiting" && !clicked) {
          if (!["login", "download", "save_html"].includes(op))
            throw Error("unexpected approval: " + op);
          const el = document.querySelector<HTMLButtonElement>(
            '[data-agent-step="' +
              step.id +
              '"] .projectRunActions button.primary:enabled',
          );
          if (!el) return false;
          clicked = true;
          el.click();
        }
        if (step.state !== "done") return false;
        if (["login", "download", "save_html"].includes(op) && !clicked)
          throw Error("missed approval " + op);
        return true;
      },
      "exports-" + i + "-" + op,
    );
  }
  await wait(async () => !(await read()).active, "exports-complete");
  if ((await rows()).at(-1)?.body !== "已导出并核对29页")
    throw Error("unexpected completion " + (await rows()).at(-1)?.body);
  const status = await read();
  if (
    JSON.stringify(status.steps).includes("private-fixture") ||
    status.steps.some((s) => s.browserReview)
  )
    throw Error("private web content persisted");
  await wait(
    () =>
      document.querySelectorAll(".webFiles div button").length >= 4 &&
      !!document.querySelector(".webFiles")?.textContent?.includes("29 / 29"),
    "exports-download-cards",
  );
  set(prompt, "继续");
  await wait(
    () => prompt.value === "继续" && !document.querySelector(".projectAudience"),
    "exports-follow-up",
  );
  // Unbound conversations have no project bar. Explicit plain chat must
  // bypass the decision protocol even when the message contains a URL.
  prompt.focus();
  set(prompt, "/普通对话");
  await wait(
    () => !!document.querySelector("#slash-0")?.textContent?.includes("普通对话"),
    "exports-opt-out-ready",
  );
  prompt.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
  );
  await wait(
    () =>
      !prompt.value &&
      !!button("恢复自动") &&
      !!document.querySelector("#send:enabled"),
    "exports-opted-out",
  );
  set(prompt, "打开 " + url + " 并下载 HTML");
  await wait(
    () => !!button("恢复自动") && prompt.value.includes(url),
    "exports-plain-url",
  );
  document.querySelector<HTMLButtonElement>("#send")!.click();
  await wait(async () => {
    const response = await rows();
    if (response.length !== 6 || response[5].state === "running") return false;
    if (
      response[5].tool ||
      response[5].projectMode ||
      response[5].body !== "网页测试就绪"
    )
      throw Error("ordinary chat unexpectedly invoked a web tool");
    return true;
  }, "exports-opt-out-sent");
}
