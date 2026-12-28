import { api, type Msg } from "./core";
import { taskDock } from "./smoke-dock";

type Step = {
  id: number;
  seq: number;
  tool: string;
  state: string;
  input: { op: string };
  output?: { error?: string; textChars?: number; elementCount?: number };
  browserReview?: { op: string; url?: string; text?: string; tabId?: number };
  changes: unknown[];
};
type Status = { active: boolean; mode: string; steps: Step[] };

export async function checkAgentTabs({
  wait,
  button,
}: {
  wait: (
    check: () => boolean | Promise<boolean>,
    point: string,
  ) => Promise<void>;
  button: (text: string) => HTMLButtonElement | undefined;
  set: (node: HTMLInputElement | HTMLTextAreaElement, text: string) => void;
}) {
  const folder = "test-project";
  const origin = "http://127.0.0.1:42971";
  const profile = await api<string>("saveProfile", {
    name: "多页浏览验证",
    url: origin + "/v1",
    protocol: "chat",
    model: "agent-tabs",
  });
  await api("folder", {
    id: folder,
    kind: "project",
    name: "多页测试项目",
    docs: [],
  });
  const agentRoot = await api<string>("seedCode");
  // Even full project access does not grant interactive browser access.
  await api("savePref", { id: "approval", value: "fullAccess" });
  const { mid } = await api<{ mid: number }>("send", {
    profile,
    folder,
    body: "独立浏览器多页测试",
    tool: "code",
    agent: true,
    agentProject: folder,
    agentRoot,
    agentApproval: "fullAccess",
    codeMode: "browser",
  });
  const status = () => api<Status>("agentStatus", { mid });
  await wait(() => !!button("多页测试项目"), "agent-tabs-folder");
  const project = button("多页测试项目")!;
  if (project.getAttribute("aria-expanded") !== "true") project.click();
  await wait(() => !!button("独立浏览器多页测试"), "agent-tabs-chat");
  button("独立浏览器多页测试")!.click();
  const result = async () => (await api<Msg[]>("result", { mid }))[0];
  const operations = [
    "open",
    "snapshot",
    "fill",
    "snapshot",
    "open",
    "snapshot",
    "tabs",
    "switch",
    "snapshot",
    "switch",
    "tabs",
    "close",
    "tabs",
    "close",
  ];
  const denied = 10;
  for (const [index, op] of operations.entries()) {
    const seq = index + 1;
    await wait(
      async () => {
        const run = await status();
        const step = run.steps[index];
        if (step?.state === "error")
          throw Error("browser step " + seq + ": " + step.output?.error);
        if (!run.active)
          throw Error(
            "browser stopped at " + seq + ": " + (await result()).body,
          );
        if (!step || step.state === "running") return false;
        const review = step.browserReview;
        if (
          run.mode !== "browser" ||
          step.seq !== seq ||
          step.tool !== "browser" ||
          step.state !== "waiting" ||
          step.input.op !== op ||
          review?.op !== op ||
          (op === "open" &&
            review.url !==
              origin +
                "/browser-check?case=" +
                (seq === 1 ? "review-only" : "manual")) ||
          (op === "fill" && review.text !== "Leysena 浏览验证") ||
          (op === "switch" && review.tabId !== (seq === 8 ? 1 : 2)) ||
          (seq === 12 && review.tabId !== 2)
        )
          throw Error("unexpected browser approval at " + seq);
        const card = document.querySelector(
          `[data-agent-step="${step.id}"][data-state="waiting"]`,
        );
        const details = card?.querySelector(`[data-browser-op="${op}"]`);
        const choice = card?.querySelector<HTMLButtonElement>(
          ".projectRunActions button:enabled" +
            (seq === denied ? ":not(.primary)" : ".primary"),
        );
        if (!details || !choice) return false;
        if (seq === 2 && !(await taskDock(mid, 1, 1))) return false;
        if (
          seq === 2 &&
          !document
            .querySelector('.browserTab[data-task="true"]')
            ?.textContent?.includes("浏览器本地交互验证")
        )
          return false;
        if (seq === 6 && !(await taskDock(mid, 2, 2))) return false;
        if (seq === 9 && !(await taskDock(mid, 1, 2))) return false;
        if (seq === 13 && !(await taskDock(mid, 1, 1))) return false;
        if (
          op !== "tabs" &&
          !details
            .querySelector(".projectBrowserHeading")
            ?.textContent?.includes("#" + review.tabId)
        )
          throw Error("missing tab id on approval at " + seq);
        choice.click();
        return true;
      },
      "agent-tabs-" + seq + "-" + op + (seq === denied ? "-denied" : ""),
    );
  }
  await wait(async () => {
    const run = await status();
    if (run.active) return false;
    const message = await result();
    if (message.state !== "done" || message.body !== "独立浏览器多页验证通过")
      throw Error("unexpected browser result: " + message.body);
    if (
      run.steps.length !== operations.length ||
      run.steps.some(
        (step) =>
          step.state !== (step.seq === denied ? "denied" : "done") ||
          step.changes.length > 0 ||
          (step.input.op === "snapshot" &&
            (!step.output?.textChars ||
              !step.output.elementCount ||
              "text" in step.output ||
              "elements" in step.output)),
      )
    )
      throw Error("unexpected browser receipts");
    if (
      /browserReview|case=|Leysena 浏览验证|测试关键词|等待填写|已收到输入事件|浏览器本地测试页|浏览器本地交互验证|fixture-/.test(
        JSON.stringify(run.steps),
      )
    )
      throw Error(
        "browser history retained a URL query, form value or snapshot text",
      );
    return true;
  }, "agent-tabs-state-and-redacted-history");
  await wait(
    async () =>
      (await taskDock(mid, 0, 0)) && !document.querySelector(".browserPane"),
    "agent-tabs-closed",
  );
}
