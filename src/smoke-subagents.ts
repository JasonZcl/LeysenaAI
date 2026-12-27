import { api, type Msg } from "./core";
import type { Subagent } from "./subagents";

type Run = { id: string; mid: number };
type Activity = {
  children: Subagent[];
  runs: { mid: number; steps: number }[];
  changes: unknown[];
};
type Status = {
  active: boolean;
  mode: string;
  progress?: { paused: boolean };
  steps: {
    tool: string;
    state: string;
    changes: unknown[];
    output?: { children?: Subagent[] };
  }[];
};

export async function checkSubagents({
  wait,
  button,
  set,
  settingsPage,
  closeSettings,
}: {
  wait: (
    check: () => boolean | Promise<boolean>,
    point: string,
  ) => Promise<void>;
  button: (text: string) => HTMLButtonElement | undefined;
  set: (node: HTMLInputElement, text: string) => void;
  settingsPage: (section: string) => Promise<void>;
  closeSettings: () => Promise<void>;
}) {
  const folder = "test-project";
  const projectName = "并行测试项目";
  const base = "http://127.0.0.1:42971";
  const profile = await api<string>("saveProfile", {
    name: "并行任务验证",
    url: base + "/v1",
    protocol: "chat",
    model: "subagents",
  });
  await api("folder", {
    id: folder,
    kind: "project",
    name: projectName,
    docs: [],
  });
  const agentRoot = await api<string>("seedCode");
  await api("savePref", { id: "approval", value: "fullAccess" });
  const setting = { id: "subagentConcurrency" };
  await api("savePref", { ...setting, value: 5 });
  // The existing localhost-only HEAD probe synchronizes with the test model
  // without changing the desktop CSP or sending extra conversation messages.
  const signal = async (name: string) =>
    (
      await api<{ status: number }>("testProxy", {
        mode: "direct",
        endpoint: base + "/subagents/" + name,
      })
    ).status === 200;
  const send = (body: string) =>
    api<Run>("send", {
      profile,
      folder,
      body,
      tool: "",
      workflow: null,
      agent: false,
      autoProject: true,
      agentProject: folder,
      agentRoot,
      agentApproval: "fullAccess",
    });
  const activity = ({ id }: Run) => api<Activity>("summaryActivity", { id });
  const status = ({ mid }: Run) => api<Status | null>("agentStatus", { mid });
  const result = async ({ mid }: Run) =>
    (await api<Msg[]>("result", { mid }))[0];
  // Wait for the desktop to process the released responses. A short delay
  // alone can pass on slow machines before the callbacks have run.
  const received = async () =>
    (
      await api<{ profile: string; model: string; reported: number }[]>(
        "ledger",
      )
    )
      .filter((row) => row.profile === profile && row.model === "subagents")
      .reduce((sum, row) => sum + row.reported, 0);
  async function pending(run: Run, gate: string) {
    await wait(async () => {
      const message = await result(run);
      if (message.state !== "running")
        throw Error(
          "early parent completion: " + (message.notice || message.body),
        );
      if (!(await signal(gate))) return false;
      const { children, runs } = await activity(run);
      if (
        runs.length !== 1 ||
        runs[0].mid !== run.mid ||
        children.length !== 2 ||
        children.some(
          (c) =>
            c.mid !== run.mid ||
            c.state !== "running" ||
            c.finished != null ||
            c.steps !== 0,
        )
      )
        throw Error("inconsistent active child records");
      return true;
    }, "subagents-parallel-" + gate);
  }
  async function complete(
    run: Run,
    state: "done" | "failed" | "stopped",
    answer?: string,
    batch = false,
  ) {
    const count = batch ? 7 : state === "failed" ? 3 : 2;
    const steps = state !== "done" ? 0 : batch ? 1 : 2;
    await wait(
      async () => {
        const message = await result(run);
        if (message.state === "running") return false;
        if (
          message.state !== (state === "stopped" ? "stopped" : "done") ||
          (answer && message.body !== answer)
        )
          throw Error(
            "unexpected parent reply: " + (message.notice || message.body),
          );
        if (state !== "stopped") {
          // One decision, one delegation, one final answer, plus each child's
          // own model calls. The fixture bills 8 input / 4 output per request.
          // On failure the parent also asks to repeat the batch once. It
          // gets a correction without creating or billing any more children.
          const calls = 3 + count * (steps + 1) + (state === "failed" ? 1 : 0);
          const messages = await api<Msg[]>("messages", { id: run.id });
          const parent = messages.find((row) => row.id === run.mid);
          if (
            messages.length !== 2 ||
            parent?.input !== calls * 8 ||
            parent.output !== calls * 4
          )
            throw Error("unexpected subagent message or usage totals");
        }
        const current = await status(run);
        if (!current) throw Error("parent never entered project mode");
        if (current.active) return false;
        const { children, runs, changes } = await activity(run);
        const step = current.steps[0];
        if (
          current.mode !== (state === "failed" ? "apply" : "inspect") ||
          current.steps.length !== 1 ||
          step.tool !== "delegate" ||
          step.state !==
            { done: "done", failed: "error", stopped: "interrupted" }[state] ||
          step.changes.length ||
          changes.length ||
          runs.length !== 1 ||
          runs[0].mid !== run.mid ||
          runs[0].steps !== 1 ||
          children.length !== count ||
          new Set(children.map((c) => c.id)).size !== children.length
        )
          throw Error(
            "unexpected delegation receipt: " +
              JSON.stringify(current.steps).slice(0, 480),
          );
        for (const child of children) {
          const report = step.output?.children?.find(
            (entry) => entry.id === child.id,
          );
          if (
            child.mid !== run.mid ||
            child.state !== state ||
            !child.task ||
            (!child.started && state !== "stopped") ||
            !child.finished ||
            (child.started && child.finished < child.started) ||
            child.steps !== steps ||
            (state !== "stopped" &&
              (!child.result ||
                report?.name !== child.name ||
                report.state !== state ||
                report.steps !== child.steps ||
                report.result !== child.result))
          )
            throw Error("inconsistent child result: " + JSON.stringify(child));
        }
        return true;
      },
      (batch ? "subagents-batch-" : "subagents-parent-and-children-") + state,
    );
  }

  const title = "子任务并行核对";
  const first = await send(title);
  await pending(first, "parallel");
  await wait(() => !!button(projectName), "subagents-folder");
  if (button(projectName)!.getAttribute("aria-expanded") !== "true")
    button(projectName)!.click();
  await wait(() => !!button(title), "subagents-chat");
  button(title)!.click();
  const turn = `[data-agent-mid="${first.mid}"]`;
  const control = (selector: string) =>
    document.querySelector<HTMLElement>(selector);
  const summary = '[data-summary-section="children"]';
  const rows = (state: string) =>
    document.querySelectorAll<HTMLDetailsElement>(
      summary + ` details[data-child-id][data-state="${state}"]`,
    );
  await wait(
    () => !!control(turn) && !!control('[aria-label="展开摘要"]'),
    "subagents-project-run",
  );
  await wait(
    () =>
      document.querySelectorAll(
        turn + ' [data-delegate-child][data-state="running"]',
      ).length === 2 &&
      control(turn + ' [data-delegate-count="running"]')?.textContent ===
        "运行中 2",
    "subagents-inline-live",
  );
  if (document.querySelector(turn + ' [data-delegate-detail="task"][open]'))
    throw Error("task instructions obscured live progress");
  control('[aria-label="展开摘要"]')!.click();
  await wait(() => rows("running").length === 2, "subagents-summary-live");
  await wait(() => {
    const meters = (parent: string) =>
      Array.from(
        document.querySelectorAll(parent + " [data-live-child]"),
        (element) => [
          element.getAttribute("data-live-child"),
          element.textContent,
        ],
      ).sort();
    const inline = meters(turn);
    const drawer = meters(summary);
    return (
      inline.length === 2 &&
      drawer.length === 2 &&
      inline.every(
        ([id, label], index) =>
          id === drawer[index][0] &&
          label?.includes("等待模型") &&
          label.includes("第 1 次调用") &&
          drawer[index][1]?.includes("等待模型"),
      )
    );
  }, "subagents-live-request-counters");
  await api("pause", first);
  await wait(
    async () =>
      !!(await status(first))?.progress?.paused && rows("paused").length === 2,
    "subagents-summary-paused",
  );
  await wait(
    () => !control("[data-live-child]"),
    "subagents-paused-no-counters",
  );
  const beforeFirst = await received();
  if (!(await signal("release")))
    throw Error("child requests were not concurrent");
  await wait(
    async () => (await received()) >= beforeFirst + 2,
    "subagents-paused-responses",
  );
  await new Promise((resolve) => setTimeout(resolve, 250));
  if (!(await signal("paused")) || rows("paused").length !== 2)
    throw Error("paused children started another model request");
  await api("resume", first);
  await complete(first, "done", "示例初始值是 before，设置组件返回 null");
  await wait(() => rows("done").length === 2, "subagents-summary-finished");
  const completed = (await activity(first)).children;
  for (const child of completed) {
    const selector = summary + ` details[data-child-id="${child.id}"]`;
    const label = control(selector + " summary")!;
    if (
      !label.textContent?.includes(child.name) ||
      !label.textContent.includes("2 步")
    )
      throw Error("missing child label or step count");
    label.click();
    await wait(
      () =>
        control(selector + " [data-child-task]")?.textContent === child.task &&
        control(selector + " [data-child-result]")?.textContent ===
          child.result,
      "subagents-summary-details-" + child.id,
    );
  }
  control('[aria-label="收起摘要"]')!.click();
  const open = (selector: string) => {
    const button = control(selector)!;
    if (button.getAttribute("aria-expanded") !== "true") button.click();
  };
  open(turn + " .projectRunToggle");
  const delegate = turn + ' [data-tool="delegate"]';
  await wait(
    () => !!control(delegate + " .projectStepToggle"),
    "subagents-delegate-step",
  );
  open(delegate + " .projectStepToggle");
  const details = (id: number) => delegate + ` [data-delegate-child="${id}"]`;
  await wait(
    () =>
      completed.every(
        (child) =>
          !!control(
            details(child.id) + ' [data-delegate-detail="result"] summary',
          ),
      ),
    "subagents-delegate-details",
  );
  for (const child of completed)
    control(
      details(child.id) + ' [data-delegate-detail="result"] summary',
    )!.click();
  await wait(
    () =>
      document.querySelectorAll(delegate + " [data-delegate-child]").length ===
        2 &&
      completed.every((child) =>
        control(details(child.id))?.textContent?.includes(child.result),
      ),
    "subagents-delegate-reports",
  );

  const denied = await send("子任务权限核对");
  await complete(denied, "failed", "三项越权请求均已拦截");
  const files = await api<string[]>("scan", { id: folder });
  const snapshot = await api<{ files: { text: string }[] }>("source", {
    id: folder,
    paths: ["demo.rs", "src/AppSettings.tsx"],
    readOnly: true,
  });
  if (
    files.includes("child-denied.rs") ||
    snapshot.files.map((file) => file.text).join("|") !==
      "before|export const AppSettings = () => null;"
  )
    throw Error("child bypassed the read-only boundary");

  const last = await send("子任务中止核对");
  await pending(last, "cancelling");
  await api("stop", last);
  await complete(last, "stopped");
  await wait(() => signal("cancelled"), "subagents-cancelled-both-requests");

  button("设置")!.click();
  await wait(() => !!control(".appSettings"), "subagents-open-settings");
  await settingsPage("tools");
  const limit = () =>
    document.querySelector<HTMLInputElement>(
      "input[data-subagent-concurrency]",
    );
  await wait(() => limit()?.value === "5", "subagents-load-concurrency");
  async function saveConcurrency(value: number) {
    const expected = value === 0 ? "" : String(value);
    await wait(
      () =>
        limit()?.value === expected && button("保存并应用")?.disabled === false,
      "subagents-concurrency-edit-" + value,
    );
    button("保存并应用")!.click();
    await wait(
      async () =>
        (await api<number>("pref", setting)) === value &&
        button("保存并应用")?.disabled === false,
      "subagents-concurrency-save-" + value,
    );
  }
  control("[data-subagent-concurrency-reset]")!.click();
  await saveConcurrency(0);
  set(limit()!, "5");
  await saveConcurrency(5);
  await closeSettings();

  // New requests are held by the mock, so every observed transition is a
  // real slot becoming free. Network scheduling cannot dictate result order.
  async function batchProgress(
    run: Run,
    gate: string,
    done: number[],
    queued: number[],
  ) {
    await wait(async () => {
      const message = await result(run);
      if (message.state !== "running")
        throw Error("batch ended early: " + (message.notice || message.body));
      if (!(await signal(gate))) return false;
      const { children } = await activity(run);
      if (children.length !== 7 || children.some((c) => c.mid !== run.mid))
        throw Error("missing or unrelated queued children");
      for (let index = 1; index <= 7; index++) {
        const name =
          (gate === "batch-cancelling" ? "取消检查" : "排队检查") + index;
        const item = children.find((c) => c.name === name);
        const state = done.includes(index)
          ? "done"
          : queued.includes(index)
            ? "queued"
            : "running";
        if (
          !item ||
          item.state !== state ||
          item.steps !== (state === "done" ? 1 : 0) ||
          !!item.finished !== (state === "done")
        )
          throw Error("unexpected " + gate + " child: " + JSON.stringify(item));
      }
      return true;
    }, "subagents-" + gate);
  }
  const batchTitle = "七项并发核对";
  const batch = await send(batchTitle);
  await batchProgress(batch, "batch-five", [], [6, 7]);
  await wait(() => !!button(batchTitle), "subagents-batch-chat");
  button(batchTitle)!.click();
  await wait(
    () =>
      !!control(`[data-agent-mid="${batch.mid}"]`) &&
      !!control('[aria-label="展开摘要"]'),
    "subagents-batch-turn",
  );
  control('[aria-label="展开摘要"]')!.click();
  const countLabel = (name: string) =>
    control(summary + ` [data-subagent-count="${name}"]`)?.textContent;
  await wait(
    () =>
      !!countLabel("running")?.includes("5") &&
      !!countLabel("queued")?.includes("2") &&
      rows("running").length === 5 &&
      rows("queued").length === 1 &&
      !!control(summary + " [data-subagents-more]"),
    "subagents-batch-summary-counts",
  );
  control(summary + " [data-subagents-more]")!.click();
  await wait(
    () => rows("running").length === 5 && rows("queued").length === 2,
    "subagents-batch-summary-queue-expanded",
  );
  await api("pause", batch);
  await wait(
    async () =>
      !!(await status(batch))?.progress?.paused &&
      rows("paused").length === 5 &&
      rows("queued").length === 2,
    "subagents-batch-pause",
  );
  control('[aria-label="收起摘要"]')!.click();
  const beforeThird = await received();
  if (!(await signal("batch-release-third"))) throw Error("missing third slot");
  await wait(
    async () => (await received()) > beforeThird,
    "subagents-batch-paused-response",
  );
  await new Promise((resolve) => setTimeout(resolve, 250));
  await batchProgress(batch, "batch-paused", [], [6, 7]);
  await api("resume", batch);
  await batchProgress(batch, "batch-six", [3], [7]);
  if (!(await signal("batch-release-sixth"))) throw Error("missing sixth slot");
  await batchProgress(batch, "batch-seven", [3, 6], []);
  if (!(await signal("batch-release-all"))) throw Error("missing final slots");
  await complete(batch, "done", "七项检查按分工顺序汇总", true);
  const reports = (await status(batch))?.steps[0].output?.children;
  if (
    reports?.length !== 7 ||
    reports.some((entry, i) => entry.name !== "排队检查" + (i + 1))
  )
    throw Error(
      "parent results followed completion order rather than task order",
    );

  const queuedStop = await send("排队中止核对");
  await batchProgress(queuedStop, "batch-cancelling", [], [6, 7]);
  await api("stop", queuedStop);
  await complete(queuedStop, "stopped", undefined, true);
  await wait(
    () => signal("batch-cancelled"),
    "subagents-batch-cancelled-no-extra-requests",
  );
  const repeated = await send("子任务重复读取收尾核对");
  await wait(async () => {
    const message = await result(repeated);
    if (message.state === "running") return false;
    if (
      message.state !== "done" ||
      message.body !== "已收到收尾报告，已有证据和未验证事项均已保留"
    )
      throw Error("bounded child did not return a report: " + message.body);
    const current = await status(repeated);
    if (current?.active) return false;
    const { children } = await activity(repeated);
    const child = children[0];
    const report = current?.steps[0]?.output?.children?.[0];
    if (
      children.length !== 1 ||
      child.state !== "done" ||
      child.steps !== 5 ||
      !child.finished ||
      !child.result.includes("连续读取未获得新信息") ||
      !child.result.includes("demo.rs 初始值 before") ||
      !child.result.includes("尚未进行修改或运行测试") ||
      current?.steps[0]?.state !== "done" ||
      report?.result !== child.result
    )
      throw Error("bounded child left incomplete state or lost its evidence");
    return true;
  }, "subagents-repeat-summary-returned-to-parent");
  if (
    JSON.stringify((await activity(first)).children) !==
    JSON.stringify(completed)
  )
    throw Error("another conversation changed the completed children");
}
