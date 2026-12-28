import { getAllWebviewWindows } from "@tauri-apps/api/webviewWindow";
import { api, type Msg } from "./core";

type Run = { id: string; mid: number };
type Step = {
  id: number;
  state: string;
  input: { op?: string };
  browserReview?: { op: string; url: string };
};
type Status = { active: boolean; steps: Step[] };

export async function checkExternalBrowser({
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
  const url = "http://127.0.0.1:42971/browser-check?case=review-only";
  const profile = await api<string>("saveProfile", {
    name: "系统浏览器验证",
    model: "external-browser-test",
    url: "http://127.0.0.1:42971/v1",
    protocol: "chat",
  });
  await api("savePref", { id: "approval", value: "ask" });
  const title = "浏览器环境纠正验证";
  const initial = await api<Run>("send", { profile, body: title });
  const result = async (run: Run) =>
    (await api<Msg[]>("result", { mid: run.mid }))[0];
  await wait(
    async () => (await result(initial)).state === "done" && !!button(title),
    "external-chat",
  );
  button(title)!.click();
  const windows = async () =>
    (await getAllWebviewWindows()).filter((w) =>
      w.label.startsWith("agent-browser-"),
    );
  const status = (run: Run) =>
    api<Status | null>("agentStatus", { mid: run.mid });
  const send = (body: string) =>
    api<Run>("send", {
      id: initial.id,
      profile,
      body,
      tool: "",
      workflow: null,
      agent: false,
      autoProject: true,
      agentProject: "",
      agentRoot: "",
      agentApproval: "ask",
    });
  const old = await send("请从这个页面导出内容 " + url);
  await wait(
    async () => (await status(old))?.steps[0]?.state === "waiting",
    "external-old-export-waiting",
  );
  const oldApproval = (await status(old))!.steps[0].id;
  for (const [index, body] of [
    "你把它交给我平时用的那个窗口就行，接下来的步骤我自己来。",
    "还是刚才那个地址，让我自己处理就好。",
    "现在指定使用已登录的 Chrome 打开原地址。",
  ].entries()) {
    const chrome = index === 2;
    const op = chrome ? "open_chrome" : "open_external";
    let run = old;
    if (index === 0) {
      await wait(
        () => !!document.querySelector(`[data-agent-step="${oldApproval}"]`),
        "external-old-approval-visible",
      );
      set(document.querySelector<HTMLTextAreaElement>("#prompt")!, body);
      await wait(
        () => !!document.querySelector("#interrupt-send:enabled"),
        "external-interrupt-ready",
      );
      document.getElementById("interrupt-send")!.click();
      await wait(async () => {
        const rows = await api<Msg[]>("messages", { id: old.id });
        const last = rows.at(-1)!;
        if (last.id <= old.mid || rows.at(-2)?.body !== body) return false;
        run = { id: old.id, mid: last.id };
        return (
          (await result(old)).state === "stopped" &&
          !(await status(old))?.active
        );
      }, "external-old-export-stopped");
      const stale = await api("agentApprove", {
        mid: old.mid,
        step: oldApproval,
        allow: true,
      }).then(
        () => true,
        () => false,
      );
      if (stale) throw Error("obsolete approval remained active");
    } else {
      run = await send(body);
    }
    let step: Step | undefined;
    await wait(async () => {
      const message = await result(run);
      if (message.state !== "running")
        throw Error("external routing failed " + message.body);
      const current = await status(run);
      step = current?.steps[0];
      if (step?.state !== "waiting") return false;
      if (
        current?.steps.length !== 1 ||
        step.input.op !== op ||
        step.browserReview?.url !== url
      )
        throw Error("wrong browser action reached approval");
      if ((await windows()).length)
        throw Error("wrong browser selection created a WebView");
      return true;
    }, "external-system-approval-" + index);
    await wait(
      () =>
        document
          .querySelector(`[data-agent-step="${step!.id}"]`)
          ?.textContent?.includes(
            chrome ? "Google Chrome" : "系统默认浏览器",
          ) === true,
      "external-label-" + index,
    );
    await api("agentApprove", { mid: run.mid, step: step!.id, allow: true });
    await wait(async () => {
      const message = await result(run);
      if (message.state === "running") return false;
      if (
        message.state !== "done" ||
        message.body !==
          (chrome
            ? "已交给 Chrome，后续由用户操作"
            : "已交给系统默认浏览器，后续由用户操作")
      )
        throw Error("external execution failed " + message.body);
      const current = await status(run);
      if (
        current?.active ||
        current?.steps.length !== 1 ||
        current.steps[0].input.op !== op
      )
        throw Error("external turn retained an internal browser action");
      if (
        (await api<string>(chrome ? "testChromeUrl" : "testExternalUrl")) !==
          url ||
        (await windows()).length
      )
        throw Error(
          "external handoff was missing or created an internal browser",
        );
      return true;
    }, "external-system-completed-" + index);
  }
}
