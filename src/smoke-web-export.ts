import { api, type Msg } from "./core";
import { checkTaskVisibility, taskDock } from "./smoke-dock";
import type { TaskInventory } from "./browser-tabs";
import type { ProjectStep } from "./project-changes";

export async function checkWebExport({
  wait,
  button,
  set,
  local,
}: {
  local?: boolean;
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
    "把这个地址的页面给我导出HTML。你可以在这个app上面开发一个浏览器访问功能就像codex一样。开始干活吧" +
    (local ? " https://stitch.google.com/projects/64321" : "");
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
      throw Error(
        "web decision failed: " + (messages[3].notice || messages[3].body),
      );
    return false;
  }, "exports-sent");
  const messages = await rows();
  const mid = messages.at(-1)!.id;
  if (messages.at(-1)!.projectMode !== "web" || messages[2].body !== request)
    throw Error("wrong web route or url");
  const read = () =>
    api<{ mode: string; active: boolean; steps: ProjectStep[] }>(
      "agentStatus",
      { mid },
    );
  if (local) {
    const selector =
      '.projectBrowserPanel[data-browser-op="login"] .webImportNote button';
    await wait(() => !!document.querySelector(selector), "import-offered");
    if (navigator.platform.startsWith("Win")) {
      const panel = document.querySelector(
        '.projectBrowserPanel[data-browser-op="login"]',
      );
      if (!panel?.textContent?.includes("用 Chrome 导出全部页面"))
        throw Error("missing key-free choice for sign-in recovery");
    }
    document.querySelector<HTMLButtonElement>(selector)!.click();
    await wait(async () => {
      const status = await read();
      const step = status.steps.at(-1);
      if (step?.state === "error")
        throw Error("Import failed: " + JSON.stringify(step.output));
      if (status.active) return false;
      if (
        status.steps.length !== 3 ||
        step?.input.op !== "import" ||
        step.state !== "done"
      )
        throw Error("Unexpected model activity after local import");
      const info = step.output as {
        localImport: boolean;
        loaded: number;
        pageCount: number;
      };
      if (
        !info.localImport ||
        info.loaded !== 29 ||
        info.pageCount !== 29 ||
        /stitch_pda|example\.zip|private-fixture|:\\\\/.test(
          JSON.stringify(status.steps),
        )
      )
        throw Error("Incorrect or unredacted import receipt");
      return true;
    }, "import-local-zip-29");
  } else
    for (const [i, op] of [
      "open",
      "snapshot",
      "login",
      "save_html",
      "open",
      "snapshot",
      "click",
      "snapshot",
      "click",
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
            if (!["login", "download", "save_html", "click"].includes(op))
              throw Error("unexpected approval: " + op);
            const el = document.querySelector<HTMLButtonElement>(
              '[data-agent-step="' +
                step.id +
                '"] .projectRunActions button.primary:enabled',
            );
            if (!el) return false;
            if (op === "login") await checkTaskVisibility(wait, mid, step.id);
            if (op === "download") {
              if (!(await taskDock(mid, 1, 1))) return false;
              const details = el
                .closest("[data-agent-step]")
                ?.querySelector(".projectBrowserField strong");
              if (!details?.textContent?.includes("Export"))
                throw Error("missing nested target");
            }
            clicked = true;
            el.click();
          }
          if (step.state !== "done") return false;
          if (
            ["login", "download", "save_html", "click"].includes(op) &&
            !clicked
          )
            throw Error("missed approval " + op);
          return true;
        },
        "exports-" + i + "-" + op,
      );
    }
  await wait(async () => !(await read()).active, "exports-complete");
  if (!local && (await rows()).at(-1)?.body !== "已导出并核对29页")
    throw Error("unexpected completion " + (await rows()).at(-1)?.body);
  await wait(() => taskDock(mid, 1, 1), "exports-kept-after-finish");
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
  const preview = () =>
    document.querySelector<HTMLButtonElement>(
      '.webFiles div button[title="在右侧打开离线预览"]',
    );
  preview()!.click();
  const pane = () =>
    document.querySelector<HTMLElement>('.browserPane[data-offline="true"]');
  await wait(() => {
    const error = pane()?.querySelector(".browserError");
    if (error) throw Error("Reader: " + error.textContent);
    return pane()?.getAttribute("aria-busy") === "false";
  }, "exports-offline-preview");
  const tabId = Number(pane()!.dataset.tabId);
  if (local) {
    const decoded = (references: boolean) =>
      api<number>("browserPane", {
        modal: false,
        mode: "testReaderImages",
        tabId,
        references,
      });
    await wait(
      async () => (await decoded(true)) === 11,
      "gallery-reference-images-loaded",
    );
    await wait(
      async () => (await decoded(false)) === 29,
      "gallery-all-thumbnails-in-view",
    );
  }
  const reader = await api<{
    count: number;
    images: number;
    filtered: number;
    moved: boolean;
    source: boolean;
    sandbox: string;
    board: boolean;
    references: number;
    guide: boolean;
  }>("browserPane", { modal: false, mode: "testReader", tabId });
  if (
    reader.count !== 29 ||
    (local &&
      (reader.images !== 29 ||
        !reader.board ||
        reader.references !== 11 ||
        !reader.guide)) ||
    reader.filtered ||
    !reader.moved ||
    !reader.source ||
    reader.sandbox !== ""
  )
    throw Error("Offline viewer failed: " + JSON.stringify(reader));
  preview()!.click();
  await wait(
    () =>
      pane()?.dataset.tabId === String(tabId) &&
      pane()?.querySelectorAll(".browserTab").length === 2,
    "exports-offline-reuse",
  );
  pane()!
    .querySelector<HTMLButtonElement>(
      '.browserTab[data-active="true"] [aria-label="关闭标签页"]',
    )!
    .click();
  await wait(() => taskDock(mid, 1, 1), "exports-return-to-project");
  if (local) {
    document
      .querySelector<HTMLButtonElement>(
        '.browserPane .browserTabs [aria-label="新建标签页"]',
      )!
      .click();
    await wait(
      () => !!document.querySelector(".browserLocal"),
      "manual-local-new-tab",
    );
    document.querySelector<HTMLButtonElement>(".browserLocal")!.click();
    await wait(() => {
      const error = document.querySelector(".browserPane .browserError");
      if (error) throw Error("manual reader: " + error.textContent);
      return pane()?.getAttribute("aria-busy") === "false";
    }, "manual-local-open");
    const opened = await api<typeof reader>("browserPane", {
      modal: false,
      mode: "testReader",
      tabId: Number(pane()!.dataset.tabId),
    });
    if (
      opened.count !== 29 ||
      !opened.board ||
      !opened.guide ||
      opened.references !== 11 ||
      (await rows()).length !== 4 ||
      pane()!
        .querySelector<HTMLInputElement>(".browserToolbar input")!
        .value.includes("\\")
    )
      throw Error("Standalone preview changed the chat or exposed a path");
    pane()!
      .querySelector<HTMLButtonElement>(
        '.browserTab[data-active="true"] [aria-label="关闭标签页"]',
      )!
      .click();
    await wait(() => taskDock(mid, 1, 1), "manual-local-close");
    const stitch = (op: string, projectId = "64321") =>
      api<{ pageCount: number; loaded: number }>(op, {
        mid,
        projectId,
        stitchKey: "fixture-stitch-key",
      });
    for (const params of [
      { projectId: "777" },
      { projectId: "64321", stitchKey: "fixture-stitch-key" },
      { projectId: "64321", path: "example.zip" },
    ]) {
      const rejection = await api("exportStitchChrome", {
        mid,
        ...params,
      }).then(
        () => "",
        (e) => String(e),
      );
      if (!/仅支持本轮|不能同时/.test(rejection))
        throw Error("unbound or mixed Chrome export was not rejected");
    }
    if (
      await stitch("exportStitch", "777").then(
        () => true,
        () => false,
      )
    )
      throw Error("cross-project connector request");
    await wait(async () => {
      const denial = await stitch("exportStitch").then(
        () => "",
        (e) => String(e),
      );
      if (
        !denial.includes("拒绝访问") ||
        /private-fixture|fixture-stitch-key/.test(denial)
      )
        throw Error("invalid authorization error");
      return true;
    }, "stitch-rejects-invalid-credentials");
    const connect = Array.from(
      document.querySelectorAll<HTMLButtonElement>(".webFiles button"),
    ).find((button) =>
      /^(从 Stitch 直接导出|使用 Stitch API Key)$/.test(
        button.textContent || "",
      ),
    );
    if (!connect) throw Error("missing Stitch export");
    connect.click();
    await wait(
      () => !!document.querySelector(".stitchExport input"),
      "stitch-direct-connection",
    );
    const field = document.querySelector<HTMLInputElement>(
      ".stitchExport input",
    )!;
    field.value = "fixture-stitch-key";
    document
      .querySelector<HTMLButtonElement>(".stitchExport .primary")!
      .click();
    await wait(async () => {
      const run = await read();
      if (run.steps.length < 4) return false;
      if (/private-fixture|fixture-stitch-key/.test(JSON.stringify(run.steps)))
        throw Error("Stitch response in history");
      return !!document
        .querySelector(".webFiles")
        ?.textContent?.includes("2 / 2");
    }, "stitch-v1-recovery");
    // Publishing the verified files and loading a native WebView are distinct
    // operations. A second checkpoint makes a slow renderer distinguishable
    // from a failed retry or missing import.
    await wait(() => {
      const error = pane()?.querySelector(".browserError");
      if (error) throw Error("Stitch reader: " + error.textContent);
      return pane()?.getAttribute("aria-busy") === "false";
    }, "stitch-v1-preview");
    const recovered = await api<typeof reader>("browserPane", {
      modal: false,
      mode: "testReader",
      tabId: Number(pane()!.dataset.tabId),
    });
    if (recovered.count !== 2) throw Error("Stale Stitch preview after retry");
    const modern = await stitch("exportStitch");
    if (modern.pageCount !== 3 || modern.loaded !== 3)
      throw Error("modern Stitch export failed");
    const countBefore = (await read()).steps.length;
    const retry = Array.from(
      document.querySelectorAll<HTMLButtonElement>(".webFiles button"),
    ).find((button) =>
      /^(从 Stitch 直接导出|使用 Stitch API Key)$/.test(
        button.textContent || "",
      ),
    );
    if (!retry) throw Error("No export retry");
    retry.click();
    await wait(
      () => !!document.querySelector(".stitchExport input"),
      "stitch-cancel-retry",
    );
    document.querySelector<HTMLInputElement>(".stitchExport input")!.value =
      "fixture-stitch-key";
    document
      .querySelector<HTMLButtonElement>(".stitchExport .primary")!
      .click();
    await wait(
      () =>
        !!document
          .querySelector(".webImportProgress")
          ?.textContent?.includes("1 / 3"),
      "stitch-read-progress",
    );
    await api("cancelWebImport", { mid, jobId: "old-request" });
    if (
      await stitch("exportStitch").then(
        () => true,
        (e) => !String(e).includes("正在导出"),
      )
    )
      throw Error("Competing import was accepted");
    document
      .querySelector<HTMLButtonElement>(".webImportProgress button")!
      .click();
    await wait(
      async () =>
        !document.querySelector(".webImportProgress") &&
        !!document
          .querySelector(".webFiles")
          ?.textContent?.includes("已停止") &&
        (await read()).steps.length === countBefore,
      "stitch-cancel-without-incomplete-delivery",
    );
    // A user can choose the connector before the first browser visit.
    await api("savePref", { id: "approval", value: "ask" });
    const direct = await api<{ mid: number }>("send", {
      id,
      profile,
      body: url + " 复查 https://stitch.google.com/projects/64321 导出 HTML",
      tool: "code",
      agent: true,
      codeMode: "web",
      agentApproval: "ask",
    });
    const first = () =>
      document.querySelector<HTMLElement>(
        '.projectBrowserPanel[data-browser-op="open"]',
      );
    await wait(
      () =>
        /(从 Stitch 直接导出|使用 Stitch API Key)/.test(
          first()?.textContent || "",
        ),
      "stitch-before-open",
    );
    Array.from(first()!.querySelectorAll("button"))
      .find((button) =>
        /^(从 Stitch 直接导出|使用 Stitch API Key)$/.test(
          button.textContent || "",
        ),
      )!
      .click();
    await wait(
      () => !!first()?.querySelector(".stitchExport input"),
      "stitch-before-open-form",
    );
    first()!.querySelector<HTMLInputElement>(".stitchExport input")!.value =
      "fixture-stitch-key";
    first()!
      .querySelector<HTMLButtonElement>(".stitchExport .primary")!
      .click();
    await wait(async () => {
      const run = await api<{ active: boolean; steps: ProjectStep[] }>(
        "agentStatus",
        { mid: direct.mid },
      );
      if (run.active) return false;
      if (
        run.steps.length !== 1 ||
        run.steps[0].state !== "done" ||
        run.steps[0].input.op !== "import" ||
        (run.steps[0].output as { loaded?: number })?.loaded !== 3 ||
        /private-fixture|fixture-stitch-key/.test(JSON.stringify(run))
      )
        throw Error("Connector did not replace browser request");
      const tabs = (await api<TaskInventory>("agentBrowserTabs")).tabs;
      return tabs.length === 1 && tabs[0].mid === mid;
    }, "stitch-direct-no-browser");
    return;
  }
  set(prompt, "继续");
  await wait(
    () =>
      prompt.value === "继续" && !document.querySelector(".projectAudience"),
    "exports-follow-up",
  );
  // Unbound conversations have no project bar. Explicit plain chat must
  // bypass the decision protocol even when the message contains a URL.
  prompt.focus();
  set(prompt, "/普通对话");
  await wait(
    () =>
      !!document.querySelector("#slash-0")?.textContent?.includes("普通对话"),
    "exports-opt-out-ready",
  );
  prompt.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
    }),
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

  const inventory = async () =>
    (await api<TaskInventory>("agentBrowserTabs")).tabs;
  const original = (await inventory())[0];
  const revisit = (body: string, chat?: string) =>
    api<{ id: string; mid: number }>("send", {
      id: chat,
      profile,
      body: url + " 复查" + body,
      tool: "code",
      agent: true,
      codeMode: "web",
      agentApproval: "fullAccess",
    });
  const follow = await revisit("导出页面", id);
  await wait(async () => {
    const last = (await rows()).at(-1);
    if (!last || last.id !== follow.mid || last.state === "running")
      return false;
    if (last.body !== "原页面仍在")
      throw Error("Page state lost on next turn: " + last.body);
    const tabs = await inventory();
    return (
      tabs[0]?.key === original.key &&
      !tabs[0].running &&
      (await taskDock(follow.mid, 1, 1))
    );
  }, "exports-reuse-later-turn");
  const cancel = await revisit("并等待确认", id);
  await wait(async () => {
    const run = await api<{ steps: ProjectStep[] }>("agentStatus", {
      mid: cancel.mid,
    });
    return (
      run.steps[2]?.state === "waiting" && (await taskDock(cancel.mid, 1, 1))
    );
  }, "exports-reuse-until-stopped");
  await api("stop", cancel);
  await wait(async () => {
    const tab = (await inventory())[0];
    return (
      tab?.key === original.key &&
      !tab.running &&
      (await rows()).at(-1)?.state !== "running"
    );
  }, "exports-reuse-after-stop");
  const other = await revisit("独立会话");
  await wait(async () => {
    const latest = (await api<Msg[]>("messages", { id: other.id })).at(-1);
    if (!latest || latest.state === "running") return false;
    if (latest.body !== "新的页面")
      throw Error("A different chat attached the previous task page");
    return (
      document.querySelectorAll(".browserTab[data-task=true]").length === 1 &&
      (await taskDock(cancel.mid, 1, 2))
    );
  }, "exports-background-chat-isolated");
  await api("deleteChat", { id: other.id });
  await wait(() => taskDock(cancel.mid, 1, 1), "exports-delete-other-chat");
  document
    .querySelector<HTMLButtonElement>(
      '.browserTab[data-task="true"] [aria-label="关闭标签页"]',
    )!
    .click();
  await wait(() => taskDock(0, 0, 0), "exports-close-task");
  const restricted = origin + "/web-export/private";
  const signIn = await revisit("授权跳转 " + restricted, id);
  const readSignIn = () =>
    api<{ active: boolean; steps: ProjectStep[] }>("agentStatus", {
      mid: signIn.mid,
    });
  await wait(async () => {
    const run = await readSignIn();
    return (
      run.steps[2]?.state === "waiting" && (await taskDock(signIn.mid, 1, 1))
    );
  }, "exports-login-redirect");
  const loginTab = (await inventory())[0];
  if (loginTab.url !== origin + "/web-export/login")
    throw Error("Leaked redirect credential");
  await api("agentApprove", {
    mid: signIn.mid,
    step: (await readSignIn()).steps[2].id,
    allow: true,
  });
  await wait(async () => {
    const run = await readSignIn();
    if (run.steps.slice(3).some((step) => step.state === "waiting"))
      throw Error("Repeated sign-in approval");
    if (run.active) return false;
    if (
      run.steps.map((step) => step.state).join("/") !==
        "done/error/error/error/error/done" ||
      (await rows()).at(-1)?.body !== "登录页已保留" ||
      /private-fixture/.test(JSON.stringify(run))
    )
      throw Error(
        "Incorrect login guard: " +
          run.steps.map((step) => step.state).join("/"),
      );
    return await taskDock(signIn.mid, 1, 1);
  }, "exports-login-only-once");
  const resumed = await revisit("恢复登录页 " + restricted, id);
  await wait(async () => {
    const response = (await rows()).at(-1);
    if (response?.id !== resumed.mid || response.state === "running")
      return false;
    if (response.body !== "已恢复登录页")
      throw Error("Sign-in unexpectedly restarted");
    return (
      (await inventory())[0]?.key === loginTab.key &&
      (await taskDock(resumed.mid, 1, 1))
    );
  }, "exports-login-reattach");
}
