import { getVersion } from "@tauri-apps/api/app";
import {
  checkInterruptedTask,
  checkProjectImages,
  checkWorkspace,
} from "./smoke-workspace";
import { checkAgentTabs } from "./smoke-agent-tabs";
import { backgroundFrames } from "./smoke-frames";
import { api, type Meta, type Msg, type Chat, readFile } from "./core";
import { displayProjectPath } from "./project-progress";
import type { ApprovalMode } from "./approval";
// WebKit may clamp every background timer to a second. Keep the test
// driver's polling clock independent of the application's own timers.
const sleep = (ms: number) =>
  document.hidden
    ? api("testDelay", { ms })
    : new Promise<void>((resolve) => setTimeout(resolve, ms));
export async function run() {
  const previewModelOptions = await api<boolean>("testPreview");
  const previewMode = await api<string>("testPreviewMode");
  backgroundFrames();
  let previewReady = false;
  const milestones: string[] = [];
  let lastProgress = performance.now();
  const report = (point: string) =>
    api("testReport", {
      point,
      milestones,
      frontendMs: Math.round(performance.now()),
      window: [innerWidth, innerHeight],
      rendered: document.querySelectorAll("article").length,
      hidden: document.hidden,
      running: !!document.getElementById("pause"),
      overflow: document.body.scrollWidth > innerWidth,
    });
  const wait = async (check: () => boolean | Promise<boolean>, msg: string) => {
    for (let i = 0; i < 160; i++) {
      if (await check()) {
        milestones.push(msg);
        // Report real progress even when none of the individual steps stalls.
        // WebKit can throttle a background run far beyond its foreground time.
        if (!previewMode && performance.now() - lastProgress > 12_000) {
          await report("passed " + msg);
          lastProgress = performance.now();
        }
        return;
      }
      if (i === 30) await report("waiting for " + msg);
      await sleep(50);
    }
    const detail = document.querySelector(
      "[role=alert], .appFeedbackToast",
    )?.textContent;
    throw Error(msg + " timeout" + (detail ? " " + detail : ""));
  };
  const button = (txt: string) =>
    [...document.querySelectorAll("button")].find(
      (e) => e.textContent?.trim() === txt,
    );
  const set = (node: HTMLInputElement | HTMLTextAreaElement, s: string) => {
    Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(node),
      "value",
    )!.set!.call(node, s);
    node.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const changeSelect = (node: HTMLSelectElement, value: string) => {
    node.value = value;
    node.dispatchEvent(new Event("change", { bubbles: true }));
  };
  const addButton = () =>
    document.querySelector<HTMLButtonElement>("button.composeAdd")!;
  const addMenu = () => document.querySelector<HTMLElement>(".composeAddMenu");
  const addAction = (name: string) =>
    addMenu()?.querySelector<HTMLButtonElement>(
      `button[data-action="${name}"]`,
    );
  const openAdd = async () => {
    addButton().click();
    await wait(
      () =>
        !!addAction("file") &&
        addButton().getAttribute("aria-expanded") === "true" &&
        getComputedStyle(addMenu()!).visibility === "visible",
      "composer-add-open",
    );
  };
  const checkButtonTargets = (control: HTMLButtonElement) => {
    const box = control.getBoundingClientRect();
    const icon = control.querySelector("svg")!.getBoundingClientRect();
    for (const x of [box.left + 3, icon.left + icon.width / 2, box.right - 3]) {
      const hit = document.elementFromPoint(x, box.top + box.height / 2);
      if (hit?.closest("button") !== control)
        throw Error("composer icon and padding must activate the same button");
    }
  };
  const checkComposerTargets = () => {
    if (
      document.querySelector(
        '.composer select[aria-label="工作流"], .composer select[aria-label="工具"], .composeTools .composeAction',
      )
    )
      throw Error("old workflow, tool or library controls remain visible");
    checkButtonTargets(addButton());
    for (const label of document.querySelectorAll<HTMLElement>(
      ".composeSelect",
    )) {
      const select = label.querySelector("select")!;
      const box = label.getBoundingClientRect();
      for (const x of [
        box.left + 2,
        box.left + 12,
        (box.left + box.right) / 2,
        box.right - 12,
        box.right - 2,
      ]) {
        const hit = document.elementFromPoint(x, box.top + box.height / 2);
        if (hit !== select)
          throw Error(
            "composer hit target " + select.getAttribute("aria-label"),
          );
      }
    }
  };
  const confirmation = () => document.querySelector<HTMLElement>(".appConfirm");
  const confirmButton = (action: "cancel" | "accept") =>
    confirmation()!.querySelector<HTMLButtonElement>(
      `[data-confirm-action="${action}"]`,
    )!;
  const escape = () =>
    document.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );
  const usageButton = () =>
    document.querySelector<HTMLButtonElement>('button[aria-label="用量概览"]')!;
  const usageCard = () =>
    document.querySelector<HTMLElement>(".usageQuickPopover");
  const usageIdle = () =>
    !!usageCard() && usageCard()!.getAttribute("aria-busy") === "false";
  const closeUsage = async () => {
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    await wait(() => !usageCard(), "usage-quick-dismissed");
  };
  const settingsPage = async (section: string) => {
    document
      .querySelector<HTMLButtonElement>(
        `button[data-settings-section="${section}"]`,
      )!
      .click();
    await wait(
      () =>
        !!document.querySelector(`[data-settings-page="${section}"]`) &&
        !document
          .querySelector(".controlEmbedded")
          ?.textContent?.includes("读取设置中"),
      "settings-page-" + section,
    );
  };
  const closeSettings = async () => {
    document
      .querySelector<HTMLButtonElement>(
        '[role="dialog"][aria-label="设置"] [title="关闭"]',
      )!
      .click();
    await wait(
      () => !document.querySelector('[role="dialog"][aria-label="设置"]'),
      "settings-closed",
    );
  };
  const approvalTrigger = () =>
    document.querySelector<HTMLButtonElement>(
      '.approvalTrigger[aria-label="操作权限"]',
    );
  const approvalPopup = () =>
    document.querySelector<HTMLElement>(".approvalPopover");
  const approvalReady = (mode: ApprovalMode) =>
    approvalTrigger()?.dataset.mode === mode && !approvalTrigger()!.disabled;
  const openApproval = async (mode: ApprovalMode) => {
    await wait(() => approvalReady(mode), "approval-trigger-" + mode);
    approvalTrigger()!.click();
    await wait(
      () =>
        !!approvalPopup() &&
        approvalTrigger()?.getAttribute("aria-expanded") === "true",
      "approval-popup-" + mode,
    );
    const menu = approvalPopup()!;
    const box = menu.getBoundingClientRect();
    const anchor = approvalTrigger()!.getBoundingClientRect();
    const entries = [
      ...menu.querySelectorAll<HTMLButtonElement>(
        'button[role="menuitemradio"]',
      ),
    ];
    if (
      entries.map((entry) => entry.dataset.mode).join(",") !==
        "ask,assist,fullAccess" ||
      entries.some(
        (entry) =>
          entry.getAttribute("aria-checked") !==
          String(entry.dataset.mode === mode),
      ) ||
      box.left < 0 ||
      box.top < 0 ||
      box.right > innerWidth ||
      box.bottom > innerHeight ||
      (box.top < anchor.bottom && box.bottom > anchor.top) ||
      menu.scrollWidth > menu.clientWidth + 1 ||
      confirmation()
    )
      throw Error("approval options, selection or popup geometry incorrect");
    return menu;
  };
  const chooseApproval = async (
    from: ApprovalMode,
    to: Exclude<ApprovalMode, "full">,
    decision: "cancel" | "accept" = "accept",
  ) => {
    const menu = await openApproval(from);
    menu.querySelector<HTMLButtonElement>(`button[data-mode="${to}"]`)!.click();
    if (to === "fullAccess" && from !== to) {
      await wait(() => !!confirmation(), "approval-full-confirm-" + decision);
      if (
        !confirmation()!.textContent?.includes("终端命令") ||
        !confirmation()!.textContent?.includes("网络") ||
        approvalTrigger()!.dataset.mode !== from ||
        (await api<string>("pref", { id: "approval" })) !== from
      )
        throw Error(
          "full access missing disclosure or granted before approval",
        );
      confirmButton(decision).click();
    }
    const expected = decision === "cancel" ? from : to;
    await wait(
      () => !approvalPopup() && !confirmation() && approvalReady(expected),
      "approval-menu-saved-" + expected,
    );
    if ((await api<string>("pref", { id: "approval" })) !== expected)
      throw Error("approval preference and composer disagree");
  };
  async function send(prompt: string) {
    set(document.querySelector<HTMLTextAreaElement>("#prompt")!, prompt);
    await sleep(80);
    document.getElementById("send")!.click();
  }
  const checkFind = async () => {
    const pane = () =>
      document.querySelector<HTMLElement>(
        ".messages [data-virtuoso-scroller]",
      )!;
    const latest = () =>
      document.querySelector<HTMLButtonElement>(".messages .latest");
    const reading = () => {
      const top = pane()?.getBoundingClientRect().top;
      const article = [...(pane()?.querySelectorAll("article") ?? [])].find(
        (item) => item.textContent?.includes("第12条"),
      );
      return article ? article.getBoundingClientRect().top - top : Infinity;
    };
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "f", metaKey: true }),
    );
    const box = () =>
      document.querySelector<HTMLInputElement>(
        '.commandSearch input[aria-label="在当前会话中查找"]',
      );
    await wait(() => !!box(), "chat-find-shortcut");
    set(box()!, "第12条");
    await wait(
      () =>
        document.querySelector(".commandList mark")?.textContent === "第12条",
      "chat-find-match",
    );
    box()!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    await wait(
      () => !box() && Math.abs(reading()) < 3 && !!latest(),
      "chat-find-jump",
    );
    await sleep(440);
    if (Math.abs(reading()) > 3) throw Error("find drift " + reading());
    pane().scrollTop += 75;
    await wait(() => Math.abs(reading() + 75) < 3, "chat-read-offset");
    await sleep(100);
    if (Math.abs(reading() + 75) > 3)
      throw Error("search jumped back after scrolling");
    document.querySelector<HTMLButtonElement>("button.new")!.click();
    await wait(() => !pane(), "chat-read-depart");
    button("性能测试长会话")!.click();
    await wait(() => Math.abs(reading() + 75) < 3, "chat-read-restore");
    await sleep(400);
    if (Math.abs(reading() + 75) > 3) throw Error("restore drift " + reading());
    const next = button("加载较新的消息");
    if (!next) throw Error("missing newer messages");
    next.click();
    await sleep(300);
    if (Math.abs(reading() + 75) > 3) throw Error("append drift " + reading());
    latest()!.click();
    await wait(
      () =>
        !latest() &&
        !button("加载较新的消息") &&
        !!pane()?.querySelector("article") &&
        Math.abs(pane().scrollHeight - pane().clientHeight - pane().scrollTop) <
          3,
      "chat-find-latest",
    );
  };
  try {
    const cleanChat = () =>
      !!document.querySelector(".newChat #prompt") &&
      !document.querySelector(
        ".hello, .connections, #chatgpt-login, [role=dialog]",
      ) &&
      !document.body.innerText.includes("今天想完成什么") &&
      !button("使用 ChatGPT 登录") &&
      !button("重新连接 ChatGPT") &&
      !button("使用 API 密钥连接");
    await wait(() => cleanChat() && !!button("模型连接"), "home");
    await report("home");
    if (previewMode === "pilot") {
      const { checkPilot } = await import("./smoke-pilot");
      await checkPilot({ wait, set, changeSelect });
      await report("ok");
      return;
    }
    if (previewMode === "web-import" && navigator.platform.startsWith("Win")) {
      const prompt = document.querySelector<HTMLTextAreaElement>("#prompt")!;
      const url = "https://stitch.google.com/projects/64321";
      set(prompt, url + "把这个项目全选导出 HTML");
      await wait(
        () => !!document.querySelector(".chromeExport button.primary"),
        "stitch-no-provider-shortcut",
      );
      if (
        document.querySelector(".chromeExport input") ||
        document.querySelector(".browserPane")
      )
        throw Error("Chrome quick export asked for a key or created a browser");
      document
        .querySelector<HTMLButtonElement>(".chromeExport button.primary")!
        .click();
      await wait(
        () =>
          !!document
            .querySelector('.chromeExport [role="alert"]')
            ?.textContent?.includes("不会操作真实 Chrome"),
        "stitch-automated-test-safety",
      );
      if (
        (await api("quickStitchStatus")) !== null ||
        document.querySelector(".browserPane") ||
        !cleanChat()
      )
        throw Error(
          "failed Chrome request retained a job or replaced the chat",
        );
      set(prompt, url + " https://stitch.google.com/projects/987");
      await wait(
        () => !document.querySelector(".chromeExport"),
        "stitch-rejects-multiple-projects",
      );
      set(prompt, "");
    }
    if (previewMode === "stitch-canvas") {
      const open = document.querySelector<HTMLButtonElement>(
        'button[title="打开浏览器"]',
      );
      if (!open) throw Error("missing open browser");
      open.click();
      await wait(
        () => !!document.querySelector(".browserLocal"),
        "canvas-new-local-view",
      );
      document.querySelector<HTMLButtonElement>(".browserLocal")!.click();
      const pane = () =>
        document.querySelector<HTMLElement>(
          '.browserPane[data-offline="true"]',
        );
      await wait(() => {
        const error = document.querySelector(".browserPane .browserError");
        if (error) throw Error("canvas: " + error.textContent);
        return pane()?.getAttribute("aria-busy") === "false";
      }, "canvas-in-app-loaded");
      const tabId = Number(pane()!.dataset.tabId);
      const until = performance.now() + 72000;
      while (performance.now() < until) {
        const state = await api<{
          error?: string;
          pages: number;
          photos: number;
          guides: number;
          flows: number;
          links: number;
          compared: number;
          checked: number;
        } | null>("browserPane", { mode: "testCanvas", modal: false, tabId });
        if (!state) {
          await sleep(150);
          continue;
        }
        if (
          state.error ||
          !state.pages ||
          state.pages !== state.compared ||
          !state.checked ||
          !cleanChat() ||
          document.querySelectorAll(".browserTab").length !== 1
        )
          throw Error("canvas validation failed " + JSON.stringify(state));
        milestones.push(
          "canvas-all-pages-checked",
          "canvas-single-tab",
          "canvas-unchanged-chat",
        );
        await api("testReport", { point: "ok", milestones, result: state });
        return;
      }
      throw Error("canvas validation timeout");
    }
    if (previewMode === "stitch-live") {
      // From an empty workspace, exercise the real composer, including the
      // click, Chrome hand-off, download, and in-app preview. No archive
      // input, seeded provider or fake server is available in this mode.
      const projectId = await api<string>("testLiveStitchProject");
      if (!/^\d{1,32}$/.test(projectId)) throw Error("invalid live project");
      const prompt = document.querySelector<HTMLTextAreaElement>("#prompt")!;
      const url = "https://stitch.google.com/projects/" + projectId;
      set(prompt, url + "把这个地址的页面给我导出HTML");
      const shortcut = () =>
        document.querySelector<HTMLButtonElement>(
          ".chromeExport button.primary",
        );
      await wait(() => !!shortcut(), "stitch-live-composer");
      if (
        document.querySelector(".chromeExport input, .browserPane") ||
        !cleanChat()
      )
        throw Error("unexpected browser or credentials prompt");
      shortcut()!.click();
      const until = performance.now() + 415000;
      const card = () => document.querySelector<HTMLElement>(".chromeExport");
      const folderButton = () =>
        Array.from(card()?.querySelectorAll("button") ?? []).find(
          (b) => b.textContent?.trim() === "打开目录",
        );
      while (!folderButton() && performance.now() < until) {
        const issue = card()?.querySelector('[role="alert"]')?.textContent;
        if (issue) throw Error(issue);
        if (
          document.querySelector(
            '.browserPane[data-offline="false"], .chromeExport input, article',
          )
        )
          throw Error(
            "unexpected online webview, credentials or chat during export",
          );
        await sleep(250);
      }
      const folder = folderButton()?.title;
      const detail =
        card()?.querySelector('[role="status"]')?.textContent || "";
      const count = detail.match(/已导出\s*(\d+)\s*页/);
      const verification = detail.match(/已加载\s*(\d+)\s*\/\s*(\d+)/);
      if (
        !folder?.startsWith("LeysenaAI-Stitch-") ||
        !count ||
        !verification ||
        count[1] !== verification[2] ||
        (await api("quickStitchStatus")) !== null
      )
        throw Error("incomplete export receipt");
      milestones.push("stitch-live-chrome-download");
      const previewReady = () => {
        const viewer = document.querySelector(
          '.browserPane[data-offline="true"][aria-busy="false"]',
        );
        const error = viewer?.querySelector(".browserError")?.textContent;
        if (error) throw Error(error);
        return (
          viewer?.querySelector<HTMLInputElement>(
            'input[aria-label="网页地址"]',
          )?.value ===
          (detail.includes("画布")
            ? "离线预览 / Stitch · 全景画布"
            : "离线预览 / Stitch · 页面总览")
        );
      };
      await wait(previewReady, "stitch-live-offline-preview");
      button("预览")!.click();
      await sleep(400);
      if (
        !previewReady() ||
        document.querySelectorAll(".browserTab").length !== 1 ||
        document.querySelector("article, .chromeExport input") ||
        !prompt.value.startsWith(url)
      )
        throw Error("preview tab was not reused or draft was sent");
      milestones.push("stitch-live-single-tab");
      const result = {
        pageCount: Number(count[1]),
        loaded: Number(verification[1]),
        offline: true,
        ok: detail.includes("静态检查通过"),
        mapped: detail.includes("已还原画布布局"),
        links: Number(detail.match(/已修复\s*(\d+)\s*处跳转/)?.[1] ?? 0),
        folder,
      };
      await api("testReport", { point: "ok", milestones, result });
      return;
    }
    if (previewMode === "sidebar-pages") {
      const entries = () =>
        [...document.querySelectorAll<HTMLButtonElement>(".entry .grow")].map(
          (node) => node.title,
        );
      await api("seedSidebar");
      await wait(
        () => entries().length === 50 && !!button("更多会话"),
        "sidebar-first-page",
      );
      button("更多会话")!.click();
      await wait(() => entries().length === 100, "sidebar-second-page");
      await api("pin", { id: "sidebar-001" });
      // A new chat in the background causes both the order and the page
      // boundary to change. The loaded range must stay visible.
      await api("seedLong", { profile: "" });
      await wait(
        () =>
          entries()[0] === "性能测试长会话" && entries()[1] === "分页会话 001",
        "sidebar-background-refresh",
      );
      const rows = entries();
      if (
        rows.length !== 100 ||
        new Set(rows).size !== 100 ||
        rows.at(-1) !== "分页会话 023"
      )
        throw Error("lost expanded sidebar rows: " + rows.length);
      const search = document.querySelector<HTMLInputElement>(
        'input[placeholder="搜索项目、分组和会话"]',
      )!;
      set(search, "分页会话");
      await wait(
        () => entries().length === 50 && entries()[1] === "分页会话 120",
        "sidebar-new-filter",
      );
      set(search, "");
      await wait(
        () => entries().length === 50 && entries()[0] === "性能测试长会话",
        "sidebar-clear-filter",
      );
      await report("ok");
      return;
    }
    if (previewMode === "provider-routing") {
      const { checkProviderRouting } = await import("./smoke-providers");
      await checkProviderRouting({ wait, set, confirmButton });
      await report("ok");
      return;
    }
    if (previewMode === "chat-scroll" || previewMode === "model-decisions") {
      const profile = await api<string>("saveProfile", {
        name: "Local",
        url: "http://127.0.0.1:42971/v1",
        protocol: "chat",
        model: "offline-test",
      });
      if (previewMode === "model-decisions") {
        const { checkModelDecisions } = await import("./smoke-decisions");
        await checkModelDecisions(profile, { wait, button, send, escape });
        await report("ok");
      } else {
        await checkLongChat(profile);
      }
      return;
    }
    if (previewMode === "read-progress") {
      const { checkReadProgress } = await import("./smoke-read-progress");
      await checkReadProgress({ wait, button });
      await report("ok");
      return;
    }
    if (previewMode === "followups") {
      const { checkFollowups } = await import("./smoke-followups");
      await checkFollowups({ wait, button, set });
      await report("ok");
      return;
    }
    if (
      previewMode === "project-steer" ||
      previewMode === "project-steer-pane"
    ) {
      const { checkSteering } = await import("./smoke-steering");
      const preview = previewMode === "project-steer-pane";
      await checkSteering({ wait, button, set, closeSettings, preview });
      previewReady = preview;
      await report(preview ? previewMode : "ok");
      return;
    }
    if (previewMode === "chat-retry" || previewMode === "chat-recovery") {
      const recovery = previewMode === "chat-recovery";
      const profile = await api<string>("saveProfile", {
        name: "重试验证",
        url: "http://127.0.0.1:42971/v1",
        protocol: "chat",
        model: previewMode,
      });
      const body = (recovery ? "模拟流式中断" : "模拟网关错误") + Date.now();
      const { id, mid } = await api<{ id: string; mid: number }>("send", {
        profile,
        body,
        codeAgent: false,
      });
      await wait(() => !!button(body), "retry-chat");
      button(body)!.click();
      const retry = () =>
        document.querySelector<HTMLButtonElement>("[data-chat-retry]");
      if (recovery) {
        // The backend deliberately omits the second notification. The model
        // stays connected and silent, so only a local snapshot can fill it.
        const expected = "第一段🌍第三段";
        await wait(
          () => document.querySelector(".bot .plain")?.textContent === expected,
          "stream-gap-recovered",
        );
        const count = (await api<Record<string, number>>("testReadCounts"))[
          "streamSnapshot:" + id
        ];
        if (!count || count > 2) throw Error("unexpected snapshot requests");
        if (
          (await api("streamSnapshot", { id, mid: mid - 1 })) !== null ||
          (await api("streamSnapshot", { id: "other", mid })) !== null
        )
          throw Error("snapshot crossed conversation or turn");
        document.getElementById("pause")!.click();
        await wait(
          async () =>
            !!document.querySelector('#pause[title="继续接收"]') &&
            (await api<number>("testCheckpointBytes", { mid })) ===
              new TextEncoder().encode(expected).length,
          "paused-checkpoint-saved",
        );
        document.getElementById("send")!.click();
        await wait(
          () => !!retry() && document.body.innerText.includes("已停止生成"),
          "stopped-retry-available",
        );
        if ((await api<number>("testCheckpointBytes", { mid })) !== 0)
          throw Error("settled reply retained a checkpoint");
      } else {
        await wait(
          () =>
            !!retry() && document.body.innerText.includes("HTTP 502 · 网关"),
          "retry-error",
        );
      }
      const prompt = document.querySelector<HTMLTextAreaElement>("#prompt")!;
      set(prompt, "不应覆盖草稿");
      retry()!.click();
      await wait(() => !!confirmation(), "retry-confirm-cancel");
      confirmButton("cancel").click();
      await wait(() => !confirmation(), "retry-cancelled");
      if ((await api<Msg[]>("messages", { id })).length !== 2)
        throw Error("unexpected retry");
      retry()!.click();
      await wait(() => !!confirmation(), "retry-confirm-accept");
      confirmButton("accept").click();
      await wait(
        () =>
          !retry() &&
          !document.querySelector("#pause") &&
          document.body.innerText.includes("已收到原始请求"),
        "retry-recovered",
      );
      const rows = await api<Msg[]>("messages", { id });
      if (
        rows.length !== 4 ||
        rows[2].body !== body ||
        rows[3].state !== "done" ||
        !rows[3].chatOnly ||
        prompt.value !== "不应覆盖草稿"
      )
        throw Error("retry changed mode or draft");
      if (!recovery) {
        // A failed ledger insert rolls back the previously written reply.
        // Exercise native recovery with a short answer and no checkpoint.
        await api("testRejectLedger");
        const saved = await api<{ mid: number }>("send", {
          id,
          profile,
          body: "模拟用量记录失败",
          codeAgent: false,
        });
        await wait(
          () =>
            document
              .querySelector(`article[data-message-id="${saved.mid}"]`)
              ?.textContent?.includes("已保留回复") === true,
          "failed-ledger-settled",
        );
        const result = (await api<Msg[]>("messages", { id })).at(-1);
        if (
          result?.state !== "done" ||
          result.canRetry ||
          retry() ||
          result.body !== "这条短回复需要完整保留" ||
          !result.notice.includes("已保留回复") ||
          prompt.value !== "不应覆盖草稿"
        )
          throw Error("lost reply after ledger failure");
        await wait(
          () => document.body.innerText.includes(result.body),
          "failed-ledger-visible-reply",
        );
      }
      await report("ok");
      return;
    }
    if (previewMode === "chat-find" || previewMode === "chat-sync") {
      const profile = await api<string>("saveProfile", {
        name: "Local",
        url: "http://127.0.0.1:42971/v1",
        protocol: "responses",
        model: "offline-test",
      });
      await api("seedLong", { profile });
      await wait(() => !!button("性能测试长会话"), "seed-400");
      button("性能测试长会话")!.click();
      if (previewMode === "chat-sync") {
        const prompt = () =>
          document.querySelector<HTMLTextAreaElement>("#prompt")!;
        const retry = () =>
          document.querySelector<HTMLButtonElement>(".chatReadError button");
        await wait(
          () => !!retry() && !!document.querySelector("#send:disabled"),
          "chat-read-failure",
        );
        set(prompt(), "保留草稿，不要发送");
        retry()!.click();
        await wait(
          () =>
            !retry() &&
            (!!document.querySelector("#pause") ||
              document.body.innerText.includes("第400条")),
          "chat-read-retry",
        );
        window.dispatchEvent(new Event("focus"));
        await wait(
          () =>
            !document.querySelector("#pause") &&
            document.body.innerText.includes("第400条"),
          "chat-missed-completion",
        );
        const reads = async () =>
          (await api<Record<string, number>>("testReadCounts"))[
            "messages:long"
          ];
        const count = await reads();
        window.dispatchEvent(new Event("focus"));
        await sleep(250);
        const after = await reads();
        if (count !== 3 || after !== count)
          throw Error("unexpected chat read counts " + count + "/" + after);
        if (prompt().value !== "保留草稿，不要发送")
          throw Error("lost draft after recovery");
        await report("ok");
        return;
      }
      await wait(
        () => document.body.innerText.includes("第400条"),
        "long-last",
      );
      const pane = document.querySelector<HTMLElement>(
        ".messages [data-virtuoso-scroller]",
      )!;
      const input = document.querySelector<HTMLTextAreaElement>("#prompt")!;
      const height = pane.clientHeight;
      const pinned = () =>
        Math.abs(pane.scrollHeight - pane.clientHeight - pane.scrollTop) <= 2 &&
        !document.querySelector(".messages .latest");
      await wait(pinned, "history-initial-bottom");
      await sleep(350);
      set(input, "测试输入框高度\n".repeat(10));
      await sleep(240);
      if (pane.clientHeight >= height || !pinned())
        throw Error("composer expansion covered the latest message");
      milestones.push("history-typing");
      set(input, "");
      await wait(
        () => pane.clientHeight === height && pinned(),
        "history-clear",
      );
      await checkFind();
      await report("ok");
      return;
    }
    if (previewMode === "project-interrupted") {
      const { checkProjectInterruption } = await import("./smoke-interrupted");
      await checkProjectInterruption({ wait, button, set });
      await report("ok");
      return;
    }
    if (previewMode === "subagents") {
      const { checkSubagents } = await import("./smoke-subagents");
      await checkSubagents({ wait, button, set, settingsPage, closeSettings });
      await report("ok");
      return;
    }
    if (previewMode === "chrome-export") {
      // Interactive only. The tester supplies the project in the composer and
      // clicks the real export button. No seeded files or automatic actions.
      previewReady = true;
      await report("chrome-export-preview");
      return;
    }
    if (previewMode === "external-browser") {
      const { checkExternalBrowser } = await import("./smoke-external-browser");
      await checkExternalBrowser({ wait, button, set });
      await report("ok");
      return;
    }
    if (previewMode === "web-export" || previewMode === "web-import") {
      const { checkWebExport } = await import("./smoke-web-export");
      await checkWebExport({
        wait,
        button,
        set,
        local: previewMode === "web-import",
      });
      await report("ok");
      return;
    }
    if (previewMode === "agent-tabs") {
      await checkAgentTabs({ wait, button, set });
      await report("ok");
      return;
    }
    if (
      previewMode === "project-continue" ||
      previewMode === "project-manual"
    ) {
      await checkInterruptedTask(
        { wait, button, set },
        previewMode === "project-manual",
      );
      await report("ok");
      return;
    }
    if (previewMode === "project-images") {
      await checkProjectImages({ wait, button, set });
      await report("ok");
      return;
    }
    if (previewMode === "browser-links" || previewMode === "browser-pane") {
      await checkWorkspace(previewMode, {
        wait,
        button,
        set,
        changeSelect,
        escape,
      });
      previewReady = previewMode === "browser-pane";
      await report(previewReady ? "browser-pane" : "ok");
      return;
    }
    await sleep(3500);
    checkComposerTargets();
    await openAdd();
    const menu = addMenu()!;
    const actions = [
      ...menu.querySelectorAll<HTMLButtonElement>("button[data-action]"),
    ];
    if (
      actions.length !== 5 ||
      !["file", "library", "search", "image", "more"].every((name) =>
        addAction(name),
      ) ||
      menu.scrollWidth > menu.clientWidth + 1
    )
      throw Error("expected five compact composer actions without overflow");
    for (const item of actions) checkButtonTargets(item);
    actions[0].focus();
    for (const [key, item] of [
      ["ArrowDown", actions[1]],
      ["ArrowUp", actions[0]],
    ] as const) {
      document.activeElement!.dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
      );
      await wait(() => document.activeElement === item, "composer-add-" + key);
    }
    escape();
    await wait(
      () => !addMenu() && document.activeElement === addButton(),
      "composer-add-escape",
    );
    await openAdd();
    let pickerOpened = false;
    document
      .querySelector<HTMLInputElement>('.composeTools input[type="file"]')!
      .addEventListener(
        "click",
        (e) => {
          e.preventDefault();
          pickerOpened = true;
        },
        { once: true },
      );
    addAction("file")!.click();
    await wait(() => pickerOpened && !addMenu(), "composer-add-file");
    await openAdd();
    addAction("more")!.click();
    await wait(() => !!addAction("templates"), "composer-more");
    addAction("templates")!.click();
    await wait(() => !!addAction("workflow-0"), "composer-templates");
    addAction("workflow-0")!.click();
    await wait(
      () =>
        !addMenu() &&
        !!document
          .querySelector(".composer .selection")
          ?.textContent?.includes("生成文档"),
      "composer-workflow-select",
    );
    document
      .querySelector<HTMLButtonElement>('.composer button[title="取消模板"]')!
      .click();
    await wait(
      () => !document.querySelector(".composer .selection"),
      "composer-workflow-reset",
    );
    await openAdd();
    addAction("search")!.click();
    await wait(
      () => !addMenu() && !!button("联网搜索"),
      "composer-tool-select",
    );
    document
      .querySelector<HTMLButtonElement>(
        '.composer button[aria-label="取消工具"]',
      )!
      .click();
    await wait(() => !button("联网搜索"), "composer-tool-reset");
    await openAdd();
    addAction("library")!.click();
    await wait(
      () =>
        document.querySelector("main > .top > strong")?.textContent ===
          "资料库" &&
        !!document.querySelector(".page .docgrid") &&
        !!document.querySelector('.page .toolbar input[type="file"]'),
      "composer-library-click",
    );
    button("工作台")!.click();
    await wait(cleanChat, "composer-targets-restored");
    usageButton().click();
    await wait(usageIdle, "usage-unconfigured");
    if (
      usageButton().dataset.remaining !== "unknown" ||
      usageCard()!.textContent?.includes("%") ||
      document.querySelector("[role=dialog]")
    )
      throw Error(
        "unconfigured usage must not invent a quota or open a dialog",
      );
    await closeUsage();
    button("设置")!.click();
    await wait(
      () => !!document.querySelector(".appSettings"),
      "settings-general-opened",
    );
    const nativeVersion = await getVersion();
    if (
      document.querySelector(".appSettingsVersion")?.textContent !==
      "LeysenaAI " + nativeVersion
    )
      throw Error("Settings version differs from the desktop app version");
    milestones.push("settings-version-matches-desktop");
    if (
      document.querySelectorAll(".appSettingsNav button[data-settings-section]")
        .length !== 10
    )
      throw Error("unified settings sections missing");
    if (previewMode === "app-settings") {
      await report("app-settings-preview");
      previewReady = true;
      return;
    }
    const settingsButton = (selector: string) =>
      document.querySelector<HTMLButtonElement>(".appSettings " + selector)!;
    const fits = (selector: string) =>
      [...document.querySelectorAll(selector)].every(
        (element) => element.scrollWidth <= element.clientWidth + 2,
      );
    settingsButton('button[data-language="en"]').click();
    await wait(
      () =>
        document.documentElement.lang === "en" &&
        document.querySelector(".appSettingsHeading h3")?.textContent ===
          "General" &&
        !!document.querySelector('[role=dialog][aria-label="Settings"]'),
      "english-settings",
    );
    await settingsPage("privacy");
    await wait(
      () => !!button("Review permissions"),
      "privacy-permissions-english",
    );
    if (!fits(".appSettingsNav button, .appSettingsMain, .supportBox"))
      throw Error("English settings overflow");
    await settingsPage("support");
    if (
      document.querySelector<HTMLSelectElement>(".supportBox select")?.value !==
      "off"
    )
      throw Error("Automatic network updates should start disabled");
    settingsButton("[data-check-update]").click();
    await wait(
      () =>
        !!document
          .querySelector(".updateStatus")
          ?.textContent?.includes("No public release"),
      "no-public-version-smoke",
    );
    settingsButton("[data-diagnostic]").click();
    await wait(
      () => !!document.querySelector(".reportPreview"),
      "redacted-report",
    );
    const reportText = document.querySelector(".reportPreview")!.textContent!;
    const diagnostic = JSON.parse(reportText);
    if (
      diagnostic.schema !== "LeysenaAI.support.v1" ||
      diagnostic.version !== nativeVersion ||
      /(?:https?:|127\.0\.0\.1|localhost|[a-z]:\\\\|@|password|api[_-]?key)/i.test(
        reportText,
      )
    )
      throw Error("Unexpected diagnostic data");
    if (!fits(".appSettingsMain, .supportBox"))
      throw Error("Support page overflow");
    await settingsPage("general");
    settingsButton('button[data-language="zh-CN"]').click();
    await wait(
      () =>
        document.querySelector(".appSettingsHeading h3")?.textContent ===
        "通用",
      "settings-language-reverts",
    );
    for (const appearance of ["dark", "light", "system"]) {
      document
        .querySelector<HTMLButtonElement>(
          `button[data-appearance="${appearance}"]`,
        )!
        .click();
      await wait(
        () =>
          document
            .querySelector(`button[data-appearance="${appearance}"]`)
            ?.getAttribute("aria-pressed") === "true" &&
          document.documentElement.dataset.mode ===
            (appearance === "system"
              ? matchMedia("(prefers-color-scheme: dark)").matches
                ? "dark"
                : "light"
              : appearance),
        "appearance-" + appearance,
      );
    }
    if (
      document
        .querySelector('[role=switch][aria-label="显示回复统计"]')
        ?.getAttribute("aria-checked") !== "false"
    )
      throw Error("reply statistics should be hidden by default");
    if (previewMode === "confirm-dialog") {
      document
        .querySelector<HTMLButtonElement>('[data-appearance="dark"]')!
        .click();
    }
    await settingsPage("tools");
    const originalApproval = await api<string | null>("pref", {
      id: "approval",
    });
    const approval = document.querySelector<HTMLSelectElement>(
      ".controlEmbedded .panel > select",
    )!;
    const saveTools = () =>
      document.querySelector<HTMLButtonElement>(
        ".controlEmbedded .panel .bar > button",
      )!;
    changeSelect(approval, "assist");
    await wait(() => approval.value === "assist", "tool-permission-draft");
    saveTools().focus();
    saveTools().click();
    await wait(() => !!confirmation(), "themed-permission-confirm");
    if (previewMode === "confirm-dialog") {
      await report("confirm-dialog-preview");
      previewReady = true;
      return;
    }
    if (
      confirmation()!.getAttribute("role") !== "alertdialog" ||
      !confirmation()!.textContent?.includes("允许自动执行部分工具") ||
      confirmation()!.scrollWidth > confirmation()!.clientWidth + 2
    )
      throw Error("permission confirmation missing or overflowing");
    await wait(
      () => document.activeElement === confirmButton("cancel"),
      "confirm-default-cancel-focus",
    );
    window.dispatchEvent(
      new PromiseRejectionEvent("unhandledrejection", {
        promise: Promise.resolve(),
        reason: "界面提示层级验证",
      }),
    );
    await wait(
      () => !!confirmation()?.querySelector(".appFeedbackToast"),
      "feedback-follows-top-dialog",
    );
    const feedback =
      confirmation()!.querySelector<HTMLElement>(".appFeedbackToast")!;
    const feedbackBox = feedback.getBoundingClientRect();
    const feedbackHit = document.elementFromPoint(
      feedbackBox.left + 18,
      feedbackBox.top + feedbackBox.height / 2,
    );
    if (
      !feedbackHit ||
      !feedback.contains(feedbackHit) ||
      feedback.closest('[inert], [aria-hidden="true"]') ||
      document.activeElement !== confirmButton("cancel")
    )
      throw Error("feedback hidden below modal or stole confirmation focus");
    if (previewMode === "feedback-layer") {
      await report("feedback-layer-preview");
      previewReady = true;
      return;
    }
    feedback
      .querySelector<HTMLButtonElement>('[aria-label="关闭提示"]')!
      .click();
    await wait(
      () => !document.querySelector(".appFeedbackToast"),
      "feedback-dismissed",
    );
    const accept = confirmButton("accept");
    accept.focus();
    document.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Tab",
        bubbles: true,
        cancelable: true,
      }),
    );
    if (
      !confirmation()!.contains(document.activeElement) ||
      document.activeElement === accept
    )
      throw Error("confirmation keyboard focus escaped the dialog");
    escape();
    await wait(
      () => !confirmation() && !saveTools().disabled,
      "confirm-escape-cancels-only-top",
    );
    if (
      !document.querySelector(".appSettings") ||
      (await api<string | null>("pref", { id: "approval" })) !==
        originalApproval
    )
      throw Error("cancel changed permission or closed parent settings");
    saveTools().click();
    await wait(() => !!confirmation(), "confirm-reopened-after-cancel");
    confirmButton("cancel").click();
    await wait(
      () => !confirmation() && !saveTools().disabled,
      "confirm-button-cancels",
    );
    if (
      (await api<string | null>("pref", { id: "approval" })) !==
      originalApproval
    )
      throw Error("cancel button saved an unapproved permission");
    saveTools().click();
    await wait(() => !!confirmation(), "confirm-explicit-permission");
    confirmButton("accept").click();
    await wait(
      () => !confirmation() && !saveTools().disabled,
      "confirm-explicit-save-completed",
    );
    if ((await api<string | null>("pref", { id: "approval" })) !== "assist")
      throw Error("explicit confirmation did not save permission");
    await wait(() => approvalReady("assist"), "approval-settings-to-composer");
    changeSelect(approval, "ask");
    await wait(() => approval.value === "ask", "permission-reset-draft");
    saveTools().click();
    await sleep(80);
    await wait(() => !saveTools().disabled, "permission-reset-completed");
    if ((await api<string | null>("pref", { id: "approval" })) !== "ask")
      throw Error("permission reset was not saved");
    const { confirm: confirmDialog } = await import("./dialogs");
    const firstConfirmation = confirmDialog("第一条测试确认", {
      title: "队列测试一",
    });
    const secondConfirmation = confirmDialog("第二条测试确认", {
      title: "队列测试二",
    });
    await wait(
      () => confirmation()?.getAttribute("aria-label") === "队列测试一",
      "confirm-queue-first",
    );
    if (document.querySelectorAll(".appConfirm").length !== 1)
      throw Error("confirmation queue showed multiple active dialogs");
    confirmButton("cancel").click();
    if (await firstConfirmation)
      throw Error("queued cancellation approved an action");
    await wait(
      () =>
        confirmation()?.getAttribute("aria-label") === "队列测试二" &&
        document.activeElement === confirmButton("cancel"),
      "confirm-queue-next-cancel-focus",
    );
    confirmButton("accept").click();
    if (!(await secondConfirmation))
      throw Error("queued explicit acceptance failed");
    await wait(
      () => !confirmation() && !!document.querySelector(".appSettings"),
      "confirm-queue-completed",
    );
    await settingsPage("data");
    if (!button("导入旧版数据") || !button("补齐旧版成果"))
      throw Error("data operations missing");
    for (const [action, warning] of [
      ["backup", "未加密"],
      ["restore", "独立工作区"],
    ]) {
      const selector = "[data-" + action + "]";
      await wait(
        () => !!settingsButton(selector) && !settingsButton(selector).disabled,
        action + "-available",
      );
      settingsButton(selector).click();
      await wait(
        () => !!confirmation()?.textContent?.includes(warning),
        action + "-disclosure",
      );
      confirmButton("cancel").click();
      await wait(
        () => !confirmation() && !settingsButton(selector).disabled,
        action + "-safe-cancel",
      );
    }
    await settingsPage("models");
    settingsButton(".healthDisclosure").click();
    await wait(
      () =>
        document.querySelectorAll(".connectionHealth [data-feature]").length ===
        22,
      "feature-coverage",
    );
    if (
      !document.querySelector(
        '.connectionHealth [data-feature="search"][data-support="member"]',
      ) ||
      !document.querySelector(
        '.connectionHealth [data-feature="voice"][data-support="openai"]',
      )
    )
      throw Error("Incorrect ChatGPT entitlement advice");
    settingsButton(".healthDisclosure").click();
    if (
      document
        .querySelector(".settings")
        ?.textContent?.includes("导入旧版数据") ||
      document.querySelector(".settings")?.textContent?.includes("补齐旧版成果")
    )
      throw Error("data operations remained in model connection sidebar");
    await closeSettings();
    await openApproval("ask");
    escape();
    await wait(
      () => !approvalPopup() && document.activeElement === approvalTrigger(),
      "approval-escape-restores-focus",
    );
    await chooseApproval("ask", "assist");
    (await openApproval("assist"))
      .querySelector<HTMLButtonElement>("header button")!
      .click();
    await wait(
      () =>
        !approvalPopup() &&
        document.querySelector<HTMLSelectElement>(
          ".controlEmbedded .panel > select",
        )?.value === "assist",
      "approval-composer-to-settings",
    );
    await closeSettings();
    await chooseApproval("assist", "fullAccess", "cancel");
    await chooseApproval("assist", "ask");
    const draftBox = document.querySelector<HTMLTextAreaElement>("#prompt")!;
    set(draftBox, "登录草稿");
    await sleep(80);
    const centerButton = (name: string) =>
      [
        ...document.querySelectorAll<HTMLButtonElement>(".settings button"),
      ].find((b) => b.textContent?.trim() === name);
    document.getElementById("send")!.click();
    await wait(
      () => !!centerButton("使用 ChatGPT 登录"),
      "unconfigured-send-opens-model-center",
    );
    centerButton("使用 ChatGPT 登录")!.click();
    await wait(() => !!button("取消登录"), "chatgpt-pending");
    button("取消登录")!.click();
    await wait(
      () => !button("取消登录") && !!centerButton("使用 ChatGPT 登录"),
      "chatgpt-cancel",
    );
    document
      .querySelector<HTMLButtonElement>('[aria-label="设置"] [title="关闭"]')!
      .click();
    await wait(cleanChat, "clean-chat-after-cancel");
    if (
      (await api<Meta>("overview")).profiles.length ||
      draftBox.value !== "登录草稿"
    )
      throw Error("cancel changed workspace");
    button("模型连接")!.click();
    await wait(
      () =>
        !!centerButton("使用 ChatGPT 登录") &&
        !document.querySelector(".settings input[type=password]"),
      "model-center-login-first",
    );
    centerButton("API 密钥")!.click();
    await wait(
      () =>
        !!document.querySelector(".settings input[type=password]") &&
        !!centerButton("测试 API 连接"),
      "model-center-api-form",
    );
    const apiModel = document.querySelector<HTMLInputElement>(
      '.settings input[placeholder="填写服务商提供的模型名称"]',
    )!;
    set(apiModel, "case-401");
    await sleep(90);
    centerButton("测试 API 连接")!.click();
    await wait(
      () =>
        !!document
          .querySelector('.connectionTestResult[data-state="error"]')
          ?.textContent?.includes("尚未填写 API 密钥"),
      "no-key-no-request",
    );
    centerButton("账号登录")!.click();
    await wait(
      () => !!centerButton("使用 ChatGPT 登录"),
      "model-center-member-tab",
    );
    centerButton("使用 ChatGPT 登录")!.click();
    await wait(() => !!button("取消登录"), "model-center-login-pending");
    button("取消登录")!.click();
    await wait(
      () => !button("取消登录") && !!centerButton("使用 ChatGPT 登录"),
      "cancel-keeps-model-center",
    );
    centerButton("使用 ChatGPT 登录")!.click();
    const connectedChat = () =>
      cleanChat() &&
      !!document.querySelector(
        '.model select option:checked:not([value="manage"])',
      ) &&
      !!document.querySelector('button[aria-label="模型与生成设置"]:enabled');
    await wait(connectedChat, "chatgpt-connected");
    checkComposerTargets();
    milestones.push("composer-connected-targets");
    const wrap = document.querySelector<HTMLElement>(".composeWrap")!;
    const previousMode = document.documentElement.dataset.mode!;
    const colors = new Set<string>();
    for (const mode of ["light", "dark"]) {
      document.documentElement.dataset.mode = mode;
      wrap.style.width = "490px";
      await openAdd();
      const menu = addMenu()!;
      const bounds = menu.getBoundingClientRect();
      const controls = document.querySelector<HTMLElement>(".composeTools")!;
      colors.add(getComputedStyle(menu).backgroundColor);
      if (
        bounds.left < 0 ||
        bounds.top < 0 ||
        bounds.right > innerWidth ||
        bounds.bottom > innerHeight ||
        menu.scrollWidth > menu.clientWidth + 1 ||
        controls.scrollWidth > controls.clientWidth + 1
      )
        throw Error("compact composer overflow in " + mode);
      checkComposerTargets();
      checkButtonTargets(addAction("more")!);
      milestones.push("composer-narrow-" + mode);
      if (mode === "dark" && previewMode === "compose-add") {
        await report("compose-add-preview");
        await sleep(45000);
        return;
      }
      escape();
      await wait(() => !addMenu(), "composer-add-dismiss-" + mode);
    }
    wrap.style.removeProperty("width");
    document.documentElement.dataset.mode = previousMode;
    if (colors.size !== 2) throw Error("add menu did not follow the theme");
    const [member] = (await api<Meta>("overview")).profiles;
    const billing = await api<
      Record<string, { isolated: boolean; mode: string }>
    >("pref", { id: "billing" });
    if (
      !member.member ||
      member.model !== "default-model" ||
      member.remember ||
      member.envKey ||
      billing[member.id].mode !== "member" ||
      !billing[member.id].isolated
    )
      throw Error("member configuration");
    await wait(
      () => usageButton().dataset.remaining === "88",
      "usage-prefetched-before-opening",
    );
    if (usageCard() || usageButton().getAttribute("aria-expanded") === "true")
      throw Error("background usage prefetch opened the card");
    const usageReadKey = "connectionUsage:" + member.id;
    const usageReads = (await api<Record<string, number>>("testReadCounts"))[
      usageReadKey
    ];
    usageButton().click();
    await wait(
      () =>
        usageIdle() && !!usageCard()?.querySelector('[aria-label="套餐额度"]'),
      "usage-member-quota",
    );
    if (
      !usageCard()!.textContent?.includes("剩余 98%") ||
      !usageCard()!.textContent?.includes("剩余 88%") ||
      !usageCard()!.textContent?.includes("ChatGPT") ||
      usageButton().dataset.kind !== "quota" ||
      usageCard()!.querySelector('[aria-label="API 限流"]')
    )
      throw Error("member usage source or windows incorrect");
    if (previewMode === "usage-overview") {
      await report("usage-overview-preview");
      previewReady = true;
      return;
    }
    await closeUsage();
    usageButton().click();
    await wait(usageIdle, "usage-reopened-from-cache");
    await closeUsage();
    if (
      (await api<Record<string, number>>("testReadCounts"))[usageReadKey] !==
      usageReads
    )
      throw Error("opening fresh usage cache repeated the remote read");
    button("模型连接")!.click();
    await wait(
      () =>
        !!centerButton("测试连接") &&
        !document.querySelector(".settings input[type=password]"),
      "member-profile-no-api",
    );
    centerButton("测试连接")!.click();
    await wait(
      () =>
        !!document
          .querySelector(".memberConnection [role=status]")
          ?.textContent?.includes("会员连接正常"),
      "model-center-member-test",
    );
    if (
      document.querySelectorAll(".memberConnection select option").length !== 2
    )
      throw Error("unexpected member models");
    centerButton("使用此连接")!.click();
    await wait(() => !document.querySelector(".settings"), "member-use");
    button("模型连接")!.click();
    await wait(
      () => !!centerButton("使用 ChatGPT 登录"),
      "member-reconnect-entry",
    );
    centerButton("使用 ChatGPT 登录")!.click();
    await wait(connectedChat, "chatgpt-reconnect");
    if (
      (await api<Meta>("overview")).profiles.length !== 1 ||
      draftBox.value !== "登录草稿"
    )
      throw Error("reconnect duplicated profile");
    const generationButton = () =>
      document.querySelector<HTMLButtonElement>(
        'button[aria-label="模型与生成设置"]',
      )!;
    const quickPopover = () =>
      document.querySelector<HTMLElement>(".modelQuickPopover");
    const effortField = () =>
      document.querySelector<HTMLInputElement>(
        '.modelQuickPopover input[type="range"][aria-label="思考强度"]',
      );
    const speedField = () =>
      document.querySelector<HTMLButtonElement>(
        '.modelQuickPopover button[aria-label="生成速度"]',
      );
    const modelSwitch = () =>
      document.querySelector<HTMLButtonElement>(
        '.modelQuickPopover button[aria-label="切换模型"]',
      );
    const modelItems = () =>
      Array.from(
        document.querySelectorAll<HTMLButtonElement>(
          '.modelQuickPopover button[data-model]:not([aria-label="切换模型"])',
        ),
      );
    const currentQuickModel = () =>
      modelSwitch()?.dataset.model ??
      modelItems().find((item) => item.getAttribute("aria-pressed") === "true")
        ?.dataset.model;
    const quickIdle = () =>
      !!quickPopover() &&
      quickPopover()!.dataset.saving !== "true" &&
      quickPopover()!.getAttribute("aria-busy") !== "true";
    const openModelList = async () => {
      modelSwitch()?.click();
      await wait(
        () => quickIdle() && modelItems().length > 0,
        "quick-model-list",
      );
    };
    const selectOption = async (label: string, value: string) => {
      if (label === "模型") {
        await openModelList();
        const item = modelItems().find(
          (button) => button.dataset.model === value,
        );
        if (!item) throw Error("model option missing: " + value);
        item.click();
      } else if (label === "思考强度") {
        const field = effortField()!;
        const values: string[] = JSON.parse(field.dataset.values || "[]");
        const index = values.indexOf(value);
        if (index < 0) throw Error("reasoning option missing: " + value);
        set(field, String(index));
        field.dispatchEvent(new Event("change", { bubbles: true }));
      } else {
        const field = speedField()!;
        if (field.dataset.value !== value) {
          const values: string[] = JSON.parse(field.dataset.values || "[]");
          field.click();
          if (values.length > 2) {
            await wait(
              () =>
                !!document.querySelector(
                  ".modelQuickPopover button[data-tier]",
                ),
              "quick-speed-list",
            );
            const item = [
              ...document.querySelectorAll<HTMLButtonElement>(
                ".modelQuickPopover button[data-tier]",
              ),
            ].find((button) => button.dataset.tier === value);
            if (!item) throw Error("speed option missing: " + value);
            item.click();
          }
        }
      }
      await sleep(60);
      await wait(
        () =>
          quickIdle() &&
          (label === "模型"
            ? currentQuickModel() === value &&
              generationButton().dataset.model === value
            : label === "思考强度"
              ? effortField()?.getAttribute("aria-valuetext") === value
              : speedField()?.dataset.value === value),
        "quick-option-applied-" + label,
      );
    };
    const openOptions = async () => {
      generationButton().click();
      await wait(
        () => quickIdle() && (!!modelSwitch() || modelItems().length > 0),
        "chat-model-options-loaded",
      );
    };
    const closeOptions = async () => {
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
      await wait(() => !quickPopover(), "quick-options-dismissed");
    };
    await wait(
      () => generationButton().dataset.catalogReady === "true",
      "model-prefetched-before-opening",
    );
    if (quickPopover())
      throw Error("background model prefetch opened the menu");
    const modelReadKey = "modelChoices:" + member.id;
    const modelReads = (await api<Record<string, number>>("testReadCounts"))[
      modelReadKey
    ];
    await openOptions();
    await closeOptions();
    await openOptions();
    if (
      (await api<Record<string, number>>("testReadCounts"))[modelReadKey] !==
      modelReads
    )
      throw Error("opening fresh model cache repeated the remote read");
    await selectOption("模型", "model-a");
    const effortOptions: string[] = JSON.parse(
      effortField()!.dataset.values || "[]",
    );
    const speedOptions: string[] = JSON.parse(
      speedField()!.dataset.values || "[]",
    );
    if (
      speedOptions.length !== 2 ||
      speedOptions[0] !== "" ||
      speedOptions[1] !== "fast" ||
      new Set(speedOptions.map((value) => value.toLowerCase())).size !==
        speedOptions.length
    )
      throw Error("duplicate or inconsistent speed labels");
    await selectOption("思考强度", "ultra");
    const popoverBox = quickPopover()!.getBoundingClientRect();
    const triggerBox = generationButton().getBoundingClientRect();
    if (
      document.querySelector("[role=dialog]") ||
      button("保存设置") ||
      popoverBox.width > 360 ||
      popoverBox.height > 260 ||
      popoverBox.left < 0 ||
      popoverBox.right > innerWidth ||
      popoverBox.top < 0 ||
      popoverBox.bottom > innerHeight ||
      Math.min(
        Math.abs(popoverBox.bottom - triggerBox.top),
        Math.abs(popoverBox.top - triggerBox.bottom),
      ) > 20
    )
      throw Error("quick options must be compact and anchored without a modal");
    if (previewModelOptions) {
      document.documentElement.dataset.mode = "dark";
      await api("appearance", { dark: true });
      await report("model-options-preview");
      previewReady = true;
      return;
    }
    milestones.push("model-options-english-compact-no-save-dialog");
    if (
      !effortOptions.includes("ultra") ||
      effortField()!.getAttribute("aria-valuetext") !== "ultra"
    )
      throw Error("catalog reasoning effort lost");
    await selectOption("思考强度", "high");
    await selectOption("生成速度", "fast");
    await closeOptions();
    set(draftBox, "登录草稿 模型参数验证");
    await sleep(80);
    document.getElementById("send")!.click();
    await wait(
      () => document.body.innerText.includes("会员通道验证成功"),
      "chatgpt-member-reply",
    );
    await wait(() => !generationButton().disabled, "chat-options-ready");
    const [memberChat] = (await api<Chat[]>("chats")).filter(
      (c) => c.profile === member.id,
    );
    if (
      memberChat.fixedModel !== "model-a" ||
      memberChat.reasoningEffort !== "high" ||
      memberChat.serviceTier !== "fast" ||
      (await api<Meta>("overview")).profiles[0].model !== "default-model"
    )
      throw Error("chat options were not isolated from connection");
    document.querySelector<HTMLButtonElement>("button.new")!.click();
    await wait(connectedChat, "clean-new-chat");
    if (generationButton().dataset.model !== "default-model")
      throw Error("new chat inherited previous options");
    document
      .querySelector<HTMLButtonElement>(
        '.entry button[title="' + memberChat.title + '"]',
      )!
      .click();
    await wait(
      () => generationButton().dataset.model === "model-a",
      "chat-options-restored",
    );
    await openOptions();
    if (
      effortField()?.getAttribute("aria-valuetext") !== "high" ||
      speedField()?.dataset.value !== "fast"
    )
      throw Error("reopened chat lost options");
    const savedSlider = effortField()!;
    const savedLevels: string[] = JSON.parse(
      savedSlider.dataset.values || "[]",
    );
    for (const level of ["ultra", "low", "high"]) {
      set(savedSlider, String(savedLevels.indexOf(level)));
      savedSlider.dispatchEvent(new Event("change", { bubbles: true }));
    }
    await sleep(60);
    await wait(
      () =>
        quickIdle() && effortField()?.getAttribute("aria-valuetext") === "high",
      "quick-slider-latest-value",
    );
    const [immediateChat] = await api<Chat[]>("chat", { id: memberChat.id });
    if (
      immediateChat.reasoningEffort !== "high" ||
      immediateChat.serviceTier !== "fast"
    )
      throw Error("quick settings not persisted immediately");
    document
      .querySelector<HTMLTextAreaElement>("#prompt")!
      .dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    await wait(() => !quickPopover(), "quick-options-outside-dismiss");
    await openOptions();
    if (
      modelSwitch()?.dataset.model !== "model-a" ||
      effortField()?.getAttribute("aria-valuetext") !== "high" ||
      speedField()?.dataset.value !== "fast"
    )
      throw Error("dismissing quick options reverted applied values");
    if (
      quickPopover()!.querySelector('button[aria-label="恢复默认思考强度"]') ||
      !quickPopover()!.querySelector('button[aria-label="刷新可用模型"]')
    )
      throw Error("quick options must retain refresh without a reset arrow");
    const resetSlider = effortField()!;
    const resetLevels: string[] = JSON.parse(
      resetSlider.dataset.values || "[]",
    );
    const defaultIndex = resetLevels.indexOf("");
    if (defaultIndex < 0) throw Error("slider has no default effort option");
    set(resetSlider, String(defaultIndex));
    resetSlider.dispatchEvent(new Event("change", { bubbles: true }));
    await sleep(60);
    await wait(
      () => quickIdle() && effortField()?.value === String(defaultIndex),
      "quick-effort-reset",
    );
    const [defaultEffortChat] = await api<Chat[]>("chat", {
      id: memberChat.id,
    });
    if (
      defaultEffortChat.reasoningEffort ||
      defaultEffortChat.serviceTier !== "fast"
    )
      throw Error("resetting thought level changed unrelated settings");
    await selectOption("思考强度", "high");
    await selectOption("模型", "default-model");
    await closeOptions();
    const [resetChat] = await api<Chat[]>("chat", { id: memberChat.id });
    if (
      resetChat.fixedModel !== "default-model" ||
      resetChat.reasoningEffort ||
      resetChat.serviceTier
    )
      throw Error("default chat options not persisted");
    const defaultsReply = await api<{ mid: number }>("send", {
      id: memberChat.id,
      profile: member.id,
      body: "登录草稿 默认参数验证",
    });
    let defaultsDone = false;
    for (let i = 0; i < 80; i++) {
      const result = (await api<Msg[]>("messages", { id: memberChat.id })).find(
        (m) => m.id === defaultsReply.mid,
      );
      if (result?.state === "done") {
        defaultsDone = true;
        break;
      }
      if (result?.state === "error")
        throw Error("default options reply failed: " + result.body);
      await sleep(50);
    }
    if (!defaultsDone) throw Error("default options reply timed out");
    milestones.push("chat-model-effort-speed-end-to-end");
    document.querySelector<HTMLButtonElement>("button.new")!.click();
    await wait(connectedChat, "clean-new-chat-after-options");
    button("模型连接")!.click();
    await wait(() => !!centerButton("添加连接"), "add-saved");
    centerButton("添加连接")!.click();
    await wait(() => !!centerButton("API 密钥"), "api-alternative");
    centerButton("API 密钥")!.click();
    await wait(() => !!document.querySelector("[role=dialog] form"), "dialog");
    const pick = (field: string, value: string) => {
      const input = document.querySelector<HTMLSelectElement>(
        '.settings [aria-label="' + field + '"]',
      )!;
      input.value = value;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    };
    const selectProvider = (value: string) => pick("模型服务商", value);
    const accountModels = () =>
      document.querySelector<HTMLSelectElement>(
        '.settings select[aria-label="账号模型"]',
      );
    set(
      document.querySelector<HTMLInputElement>("form input[type=password]")!,
      "fixture-secret",
    );
    selectProvider("deepseek");
    await wait(
      () =>
        !!centerButton("使用 OpenRouter 登录") &&
        !centerButton("使用 ChatGPT 登录"),
      "deepseek-explicit-gateway",
    );
    centerButton("API 密钥")!.click();
    await wait(
      () =>
        document.querySelector<HTMLInputElement>("form input[type=password]")
          ?.value === "",
      "provider-clears-secret",
    );
    for (const [provider, action] of [
      ["qwen", "连接 Qwen Code"],
      ["gemini", "连接 Google · Antigravity"],
      ["mistral", "连接 Mistral Vibe"],
      ["kimi", "连接 Kimi Code"],
    ]) {
      selectProvider(provider);
      await wait(
        () => !!centerButton(action) && !centerButton("使用 ChatGPT 登录"),
        provider + "-login-entry",
      );
      centerButton(action)!.click();
      await wait(
        () => accountModels()?.value === provider + "-default",
        provider + "-model-list",
      );
    }
    pick("账号模型", "kimi-alt");
    await sleep(100);
    centerButton("保存并使用")!.click();
    // Closing the account dialog and refreshing the active profile can
    // render separately. Wait for the saved ACP model and its own catalog,
    // not just an enabled trigger from the previous connection.
    await wait(
      () =>
        connectedChat() &&
        generationButton().dataset.model === "kimi-alt" &&
        generationButton().dataset.catalogReady === "true",
      "acp-connection-saved",
    );
    const kimi = (await api<Meta>("overview")).profiles.find(
      (p) => p.access === "kimi",
    )!;
    if (kimi.model !== "kimi-alt" || kimi.protocol !== "acp")
      throw Error("ACP selection");
    if (
      document.querySelector<HTMLSelectElement>(".model select")?.value !==
      kimi.id
    )
      throw Error("ACP connection not active in composer");
    await openOptions();
    await selectOption("思考强度", "high");
    await selectOption("生成速度", "priority");
    await selectOption("模型", "kimi-default");
    if (effortField() || speedField())
      throw Error("ACP model inherited unsupported options");
    await selectOption("模型", "kimi-alt");
    await wait(() => !!effortField(), "acp-model-capabilities-restored");
    if (
      effortField()?.getAttribute("aria-valuetext") !== "low" ||
      speedField()?.dataset.value
    )
      throw Error("ACP switch retained old overrides");
    await selectOption("思考强度", "high");
    await selectOption("生成速度", "priority");
    await closeOptions();
    set(
      document.querySelector<HTMLTextAreaElement>("#prompt")!,
      "客户端测试 客户端参数验证",
    );
    await sleep(80);
    document.getElementById("send")!.click();
    await wait(
      () => document.body.innerText.includes("ACP 模拟回复"),
      "acp-options-reply",
    );
    await wait(() => !generationButton().disabled, "acp-options-ready");
    // switchTo schedules focus after opening the new conversation. Wait for
    // the actual focus transfer before opening a menu that closes on focusout.
    await wait(
      () =>
        document.activeElement === document.getElementById("prompt") &&
        usageButton().getAttribute("aria-busy") === "false",
      "usage-client-prefetch-ready",
    );
    usageButton().focus({ preventScroll: true });
    usageButton().click();
    try {
      await wait(
        () =>
          usageIdle() &&
          !!usageCard()?.querySelector('[aria-label="本机本月用量"]'),
        "usage-client-overview",
      );
    } catch (error) {
      throw Error(
        String(error) +
          " " +
          JSON.stringify({
            cardPresent: !!usageCard(),
            busy: usageCard()?.getAttribute("aria-busy"),
            cardText: usageCard()?.textContent,
          }),
      );
    }
    if (
      usageButton().dataset.remaining !== "unknown" ||
      usageCard()!.querySelector(
        '[aria-label="套餐额度"], [aria-label="API 限流"]',
      ) ||
      !usageCard()!.textContent?.includes("官方客户端")
    )
      throw Error(
        "client usage must report unavailable service quota honestly",
      );
    await closeUsage();
    const acpChat = (await api<Chat[]>("chats")).find(
      (c) => c.profile === kimi.id,
    )!;
    if (
      acpChat.fixedModel !== "kimi-alt" ||
      acpChat.reasoningEffort !== "high" ||
      acpChat.serviceTier !== "priority"
    )
      throw Error("ACP chat options were not saved");
    document.querySelector<HTMLButtonElement>("button.new")!.click();
    await wait(connectedChat, "acp-new-chat");
    milestones.push("acp-chat-model-options");
    button("模型连接")!.click();
    await wait(() => !!centerButton("添加连接"), "reopen-acp");
    centerButton("添加连接")!.click();
    await sleep(110);
    selectProvider("claude");
    await wait(
      () =>
        !!centerButton("使用 OpenRouter 登录") &&
        !!document
          .querySelector(".memberIntro")
          ?.textContent?.includes("OpenRouter"),
      "claude-explicit-gateway",
    );
    centerButton("使用 OpenRouter 登录")!.click();
    await wait(
      () => accountModels()?.options.length === 2,
      "router-model-filtered",
    );
    pick("账号模型", "anthropic/claude-test");
    document
      .querySelector<HTMLInputElement>(
        ".memberConnection input[type=checkbox]",
      )!
      .click();
    await sleep(100);
    centerButton("保存并使用")!.click();
    await wait(connectedChat, "router-connection-saved");
    const router = (await api<Meta>("overview")).profiles.find(
      (p) => p.access === "openrouter",
    )!;
    if (
      router.family !== "claude" ||
      router.url !== "https://openrouter.ai/api/v1" ||
      router.member ||
      router.remember
    )
      throw Error("router profile");
    await wait(
      () =>
        document.querySelector<HTMLSelectElement>(".model select")?.value ===
          router.id && generationButton()?.dataset.model === router.model,
      "router-profile-active",
    );
    await openOptions();
    if (!effortField() || speedField())
      throw Error("OpenRouter capability filtering");
    await openModelList();
    if (
      document.querySelector(
        '.modelQuickPopover input[aria-label="自定义模型 ID"]',
      )
    )
      throw Error("account connection must use account model catalog");
    await closeOptions();
    await openOptions();
    await selectOption("思考强度", "enabled");
    await closeOptions();
    milestones.push("openrouter-model-capabilities");
    button("模型连接")!.click();
    await wait(
      () =>
        !!centerButton("测试连接") &&
        !document.querySelector("form input[type=password]"),
      "reopen-router",
    );
    centerButton("测试连接")!.click();
    await wait(
      () => accountModels()?.value === "anthropic/claude-test",
      "router-account-test",
    );
    centerButton("添加连接")!.click();
    await sleep(110);
    selectProvider("ollama");
    await wait(
      () => !centerButton("账号登录") && !!centerButton("测试本地连接"),
      "local-service",
    );
    selectProvider("custom");
    await sleep(130);
    const inputs = document.querySelectorAll<HTMLInputElement>("form input");
    set(inputs[1], "http://127.0.0.1:42971/v1");
    await sleep(50);
    set(inputs[2], "offline-test");
    await sleep(70);
    const testResultVisible = () => {
      const result = document.querySelector<HTMLElement>(
        ".connectionTestResult",
      );
      const viewport = result?.closest(".appSettingsMain");
      if (!result || !viewport) return false;
      const box = result.getBoundingClientRect();
      const clip = viewport.getBoundingClientRect();
      return (
        box.top >= clip.top &&
        box.bottom <= clip.bottom &&
        document
          .elementFromPoint(box.left + 12, box.top + 12)
          ?.closest(".connectionTestResult") === result
      );
    };
    centerButton("测试 API 连接")!.click();
    await wait(() => !!confirmation(), "api-test-confirm");
    confirmButton("accept").click();
    await wait(
      () =>
        !!document.querySelector(
          '.settings .connectionTestResult[data-state="success"]',
        ),
      "api-test-inline-success",
    );
    if (
      !document
        .querySelector(".connectionTestResult")
        ?.textContent?.includes("模拟回复")
    )
      throw Error("API test reply missing from current form");
    await wait(testResultVisible, "api-test-success-visible-without-scroll");
    if (previewMode === "api-feedback") {
      await report("api-feedback-preview");
      previewReady = true;
      return;
    }
    set(inputs[2], "case-401");
    await wait(
      () => !document.querySelector(".connectionTestResult"),
      "api-test-edit-clears-result",
    );
    centerButton("测试 API 连接")!.click();
    await wait(() => !!confirmation(), "api-error-confirm");
    confirmButton("accept").click();
    await wait(
      () =>
        !!document.querySelector(
          '.settings .connectionTestResult[data-state="error"]',
        ),
      "api-test-inline-error",
    );
    await wait(testResultVisible, "api-test-error-visible-without-scroll");
    set(inputs[2], "offline-test");
    await wait(
      () => !document.querySelector(".connectionTestResult"),
      "api-error-cleared-on-edit",
    );
    centerButton("测试 API 连接")!.click();
    await wait(() => !!confirmation(), "api-late-result-confirm");
    confirmButton("accept").click();
    await wait(
      () =>
        !!document.querySelector('.connectionTestResult[data-state="loading"]'),
      "api-test-inline-loading",
    );
    set(inputs[2], "custom-chat-test");
    await sleep(350);
    if (document.querySelector(".connectionTestResult"))
      throw Error("old API result appeared after connection settings changed");
    set(inputs[2], "offline-test");
    await sleep(60);
    button("保存并使用")!.click();
    await wait(() => !document.querySelector("[role=dialog]"), "saved");
    const p = (await api<Meta>("overview")).profiles.find(
      (x) => x.url === "http://127.0.0.1:42971/v1",
    );
    if (!p || p.url !== "http://127.0.0.1:42971/v1") throw Error("bad profile");
    const manualModelField = () =>
      quickPopover()?.querySelector<HTMLInputElement>(
        'input[aria-label="自定义模型 ID"]',
      );
    const checkDirectModelList = () => {
      if (
        modelSwitch() ||
        effortField() ||
        speedField() ||
        quickPopover()?.querySelector(
          '[aria-label="返回模型设置"], .modelQuickCompatibility',
        ) ||
        !manualModelField() ||
        !modelItems().length ||
        currentQuickModel() !== generationButton().dataset.model
      )
        throw Error(
          "unknown API must open directly to the editable model list",
        );
    };
    const useManualModel = async (model: string) => {
      const field = manualModelField()!;
      set(field, model);
      await sleep(80);
      field
        .form!.querySelector<HTMLButtonElement>('button[type="submit"]')!
        .click();
      await wait(
        () =>
          quickIdle() &&
          generationButton().dataset.model === model &&
          currentQuickModel() === model,
        "manual-api-model-ready-" + model,
      );
    };
    await openOptions();
    checkDirectModelList();
    await useManualModel("custom-chat-test");
    checkDirectModelList();
    await closeOptions();
    await send("通用选模验证");
    await wait(
      () =>
        !!document.querySelector(".bot .md")?.textContent?.includes("模拟回复"),
      "manual-api-model-reply",
    );
    await wait(() => !generationButton().disabled, "api-options-ready");
    const customChat = (await api<Chat[]>("chats")).find(
      (c) => c.profile === p.id,
    )!;
    if (
      customChat.fixedModel !== "custom-chat-test" ||
      customChat.reasoningEffort ||
      customChat.serviceTier ||
      (await api<Meta>("overview")).profiles.find((x) => x.id === p.id)!
        .model !== "offline-test"
    )
      throw Error("API chat options leaked into connection defaults");
    const gatewayModel = "gpt-6.3-astra";
    const gatewayDefault = () =>
      effortField()?.value === "0" &&
      effortField()?.getAttribute("aria-valuetext") === "Default" &&
      speedField()?.dataset.value === "";
    const gatewayReply = async (prompt: string) => {
      await send(prompt);
      // Older replies leave the virtualized viewport as the chat grows.
      await wait(async () => {
        const rows = await api<Msg[]>("messages", { id: customChat.id });
        const reply = rows.at(-1);
        if (rows.at(-2)?.body !== prompt || !reply) return false;
        if (reply.state === "error") throw Error(prompt + " " + reply.body);
        const replies = document.querySelectorAll(".bot .md");
        return (
          reply.state === "done" &&
          reply.model === gatewayModel &&
          reply.body.includes("模拟回复") &&
          !!replies[replies.length - 1]?.textContent?.includes("模拟回复") &&
          !generationButton().disabled
        );
      }, prompt);
    };
    await openOptions();
    checkDirectModelList();
    await selectOption("模型", gatewayModel);
    if (
      effortField()?.dataset.values !==
      JSON.stringify(["", "high", "max", "ultra"])
    )
      throw Error("gateway slider did not use the advertised effort list");
    const gatewayBounds = quickPopover()!.getBoundingClientRect();
    const gatewayAnchor = generationButton().getBoundingClientRect();
    if (
      !gatewayDefault() ||
      gatewayBounds.width > 320 ||
      gatewayBounds.height > 155 ||
      gatewayBounds.left < 0 ||
      gatewayBounds.right > innerWidth ||
      gatewayBounds.top < 0 ||
      gatewayBounds.bottom > innerHeight ||
      (gatewayBounds.bottom > gatewayAnchor.top &&
        gatewayBounds.top < gatewayAnchor.bottom) ||
      quickPopover()!.scrollWidth > quickPopover()!.clientWidth ||
      !quickPopover()
        ?.querySelector(".modelQuickCompatibility")
        ?.textContent?.trim()
    )
      throw Error(
        "custom gateway must explain compatibility and start with no overrides",
      );
    await closeOptions();
    await gatewayReply("网关默认参数验证");
    await openOptions();
    await selectOption("思考强度", "ultra");
    await selectOption("生成速度", "fast");
    if (!generationButton().textContent?.includes("Fast · ultra"))
      throw Error("gateway speed or effort missing from the model summary");
    await closeOptions();
    await gatewayReply("网关自选参数验证");
    const [gatewayChat] = await api<Chat[]>("chat", { id: customChat.id });
    if (
      gatewayChat.fixedModel !== gatewayModel ||
      gatewayChat.reasoningEffort !== "ultra" ||
      gatewayChat.serviceTier !== "fast" ||
      gatewayChat.gatewayOptions !== 1
    )
      throw Error("explicit gateway options were not persisted");
    await openOptions();
    quickPopover()!
      .querySelector<HTMLButtonElement>('[aria-label="恢复默认设置"]')!
      .click();
    await wait(() => quickIdle() && gatewayDefault(), "gateway-reset-defaults");
    const [resetGateway] = await api<Chat[]>("chat", { id: customChat.id });
    if (
      resetGateway.fixedModel !== gatewayModel ||
      resetGateway.reasoningEffort ||
      resetGateway.serviceTier ||
      resetGateway.gatewayOptions
    )
      throw Error("resetting gateway options left overrides in the chat");
    await closeOptions();
    const sparseGateway = await api<string>("saveProfile", {
      name: "LLM",
      url: "http://127.0.0.1:42971/id-only/v1",
      protocol: "responses",
      model: gatewayModel,
    });
    await gatewayReply("网关恢复默认验证");
    await openOptions();
    await selectOption("模型", "offline-test");
    checkDirectModelList();
    await closeOptions();
    milestones.push("gateway-model-options-opt-in");
    document.querySelector<HTMLButtonElement>("button.new")!.click();
    await wait(
      () =>
        generationButton().dataset.model === "offline-test" &&
        !document.querySelector(".bot .md"),
      "api-new-chat-default",
    );
    milestones.push("api-manual-model-isolated");
    const connectionSelect = () =>
      document.querySelector<HTMLSelectElement>(
        'select[aria-label="选择连接"]',
      )!;
    changeSelect(connectionSelect(), sparseGateway);
    await wait(
      () => generationButton().dataset.model === gatewayModel,
      "id-only-responses-connection",
    );
    await openOptions();
    await selectOption("生成速度", "fast");
    await selectOption("思考强度", "max");
    if (
      effortField()?.dataset.values !==
        JSON.stringify(["", "low", "medium", "high", "xhigh", "max"]) ||
      !generationButton().textContent?.includes("Fast · max") ||
      quickPopover()!.textContent?.toLowerCase().includes("ultra") ||
      quickPopover()!.scrollWidth > quickPopover()!.clientWidth ||
      quickPopover()!.getBoundingClientRect().height > 155
    ) {
      throw Error("ID-only Responses gateway must keep max and omit ultra");
    }
    await closeOptions();
    await send("验证兼容档位");
    await wait(
      () =>
        !!document
          .querySelector(".bot .md")
          ?.textContent?.includes("收到兼容档位 max") &&
        !generationButton().disabled,
      "id-only-responses-fast-max",
    );
    const sparseChat = (await api<Chat[]>("chats")).find(
      (row) => row.profile === sparseGateway,
    );
    if (
      sparseChat?.reasoningEffort !== "max" ||
      sparseChat.serviceTier !== "fast" ||
      sparseChat.gatewayOptions !== 1
    )
      throw Error("ID-only gateway selection was not saved");
    document.querySelector<HTMLButtonElement>("button.new")!.click();
    await wait(() => !document.querySelector(".bot .md"), "id-only-closed");
    changeSelect(connectionSelect(), p.id);
    await wait(
      () => generationButton().dataset.model === "offline-test",
      "id-only-returned",
    );
    await send("本地验证");
    await wait(
      () =>
        !!document.querySelector(".bot .md")?.textContent?.includes("模拟回复"),
      "chat-stream",
    );
    const c = (await api<Chat[]>("chats"))[0];
    if (!c) throw Error("chat not saved");
    if (document.querySelector(".bot .byline .meter, .bot .byline span"))
      throw Error("reply statistics visible by default");
    button("设置")!.click();
    await wait(
      () =>
        !!document.querySelector('[role=switch][aria-label="显示回复统计"]'),
      "reply-statistics-setting",
    );
    document
      .querySelector<HTMLButtonElement>(
        '[role=switch][aria-label="显示回复统计"]',
      )!
      .click();
    await wait(
      () => !!document.querySelector(".bot .byline .meter"),
      "reply-statistics-visible",
    );
    document
      .querySelector<HTMLButtonElement>(
        '[role=switch][aria-label="显示回复统计"]',
      )!
      .click();
    await wait(
      () => !document.querySelector(".bot .byline .meter, .bot .byline span"),
      "reply-statistics-hidden",
    );
    await closeSettings();
    await send("第二轮");
    await wait(
      () => document.querySelectorAll(".bot .md").length === 2,
      "context",
    );
    await send("暂停测试");
    await wait(
      () => !!document.querySelector('#send[title="停止生成"]'),
      "running",
    );
    await wait(
      () =>
        document.querySelector(".bot .plain")?.textContent === "模拟" &&
        !!document.querySelector(".bot .plain .cursor"),
      "stream-first-delta-visible",
    );
    document.getElementById("pause")!.click();
    await wait(
      () =>
        !!document.querySelector('#pause[title="继续接收"]') &&
        !!document
          .querySelector(".bot .plain")
          ?.textContent?.includes("已暂停接收"),
      "paused",
    );
    {
      const prompt = () =>
        document.querySelector<HTMLTextAreaElement>("#prompt")!;
      const draftMarker = "暂停期间尚未发送的草稿";
      set(prompt(), draftMarker);
      await sleep(60);
      document.querySelector<HTMLButtonElement>("button.new")!.click();
      await wait(
        () =>
          !document.querySelector(".messages") &&
          !document.querySelector("#pause") &&
          prompt().value === "",
        "stream-new-chat-isolated",
      );
      const original = [
        ...document.querySelectorAll<HTMLButtonElement>(
          ".sidelist button[title]",
        ),
      ].find((item) => item.title === c.title);
      if (!original) throw Error("running chat missing from sidebar");
      await wait(
        () =>
          !!original.querySelector('[data-activity="paused"]') &&
          !!original.getAttribute("aria-label")?.includes("已暂停"),
        "sidebar-chat-paused",
      );
      original.click();
      await wait(
        () =>
          !!document.querySelector('#pause[title="继续接收"]') &&
          document.querySelector(".bot .plain")?.firstChild?.textContent ===
            "模拟" &&
          prompt().value === draftMarker,
        "stream-remount-restores-text-and-draft",
      );
      set(prompt(), "");
      await sleep(60);
    }
    document.getElementById("pause")!.click();
    await wait(
      () =>
        !!document.querySelector('#pause[title="暂停接收"]') &&
        document.querySelector(".bot .plain")?.textContent === "模拟",
      "resumed",
    );
    document.getElementById("send")!.click();
    await wait(
      () =>
        document.body.innerText.includes("已停止生成") &&
        document.querySelector(".bot .plain")?.textContent === "模拟" &&
        !document.querySelector(".bot .plain .cursor"),
      "cancelled",
    );
    const rows = await api<Msg[]>("messages", { id: c.id });
    if (rows.length !== 6 || rows[5].state !== "stopped")
      throw Error("bad history");
    if (rows[5].body !== "模拟")
      throw Error("stopped reply lost or duplicated streamed text");
    milestones.push("stream-stopped-body-persisted");
    const { encode } = await import("./export");
    const sample =
      "# 测试标题\n## 小节一\n- 模拟回复\n\n| 编号 | 数量 |\n|---|---|\n|001|12|";
    for (const ext of ["docx", "xlsx", "pptx", "csv", "pdf"]) {
      const bytes = await encode(sample, ext);
      if (ext === "xlsx" || ext === "pptx" || ext === "pdf") {
        const file = new File([Uint8Array.from(bytes)], "offline." + ext);
        const text = (await readFile(file)).text;
        if (!text.includes(ext === "xlsx" ? "001" : "模拟回复"))
          throw Error(ext + " readback");
      }
      if (
        ext !== "pdf" &&
        ext !== "csv" &&
        (bytes[0] !== 80 || bytes[1] !== 75)
      )
        throw Error("bad " + ext);
      if (ext === "docx") {
        const file = new File([Uint8Array.from(bytes)], "test.docx");
        const doc = await readFile(file);
        if (!doc.text.includes("模拟回复")) throw Error("docx roundtrip");
        await api("addDoc", doc);
      }
      milestones.push(ext);
    }
    if (button("成果库")) throw Error("obsolete artifact navigation");
    for (const label of ["任务中心", "资料库", "定时任务", "工作台"]) {
      button(label)!.click();
      await wait(
        () =>
          label === "工作台"
            ? !!document.querySelector(".composeTools")
            : document.querySelector("main > .top > strong")?.textContent ===
              label,
        "navigation-" + label,
      );
      if (label === "资料库") {
        await wait(
          () => !!document.querySelector('.docgrid [data-source="document"]'),
          "library-imported-document",
        );
        button("导入资料")!.click();
        await wait(
          () =>
            button("导入资料")?.getAttribute("aria-pressed") === "true" &&
            !!document.querySelector('.docgrid [data-source="document"]') &&
            !document.querySelector('.docgrid [data-source="artifact"]'),
          "library-documents-only",
        );
      }
    }

    async function finished(mid: number) {
      for (let i = 0; i < 60; i++) {
        const [m] = await api<Msg[]>("result", { mid });
        if (!m) throw Error("result missing");
        if (m.state === "done") return m;
        if (m.state !== "running") throw Error("run " + mid + " " + m.state);
        await sleep(75);
      }
      throw Error("completion timeout");
    }
    const { parsePublic } = await import("./control");
    const directory = parsePublic({
      document: "\nmodel-x\nmodel-y\nmodel-old",
      source: {
        vendor: "sample",
        pattern: "^(?<id>model-[a-z]+)$",
        lower: false,
        exclude: ["-x"],
        stop: "",
        ends: { "model-old": "2020-12-01" },
      },
    });
    if (directory.join(",") !== "model-y")
      throw Error("public catalog filtering");
    milestones.push("public-models");
    const catalog = await api<string[]>("catalog", { id: p.id });
    if (!catalog.includes("offline-image")) throw Error("model catalog");
    const balance = await api<number>("balance", {
      id: p.id,
      path: "/api/balance",
      field: "data.balance",
    });
    if (balance !== 21.5) throw Error("balance field");
    const toast = document.querySelector<HTMLElement>(".appFeedbackToast");
    if (toast?.innerText.includes("已保存并选用 offline-test"))
      toast
        .querySelector<HTMLButtonElement>('[aria-label="关闭提示"]')
        ?.click();
    milestones.push("catalog-balance");
    const profile = await api<string>("saveProfile", {
      name: "模拟工具",
      url: p.url,
      protocol: "responses",
      model: "offline-responses",
    });
    const input = { profile, body: "接口测试" };
    for (const tool of ["search", "compute", "image", "auto"]) {
      const { mid } = await api<{ mid: number }>("send", { ...input, tool });
      const m = await finished(mid);
      if (tool === "image") {
        const [v] = await api<{ media: string }[]>("media", { mid });
        if (JSON.parse(v.media)[0].mediaType !== "image/png")
          throw Error("no generated picture");
      } else if (!m.body.includes("https://example.org/docs"))
        throw Error("citation missing");
      milestones.push(tool);
    }
    await api("savePref", {
      id: "prices",
      value: { [p.id + "/" + p.model]: { input: 1, cached: 0.1, output: 3 } },
    });
    const r = await api<{ mid: number }>("send", {
      profile: p.id,
      body: "跨模型查询",
      tool: "search",
      service: profile,
    });
    if (!(await finished(r.mid)).body.includes("模拟回复"))
      throw Error("routing");
    const ledger = await api<{ priced: number; cost: number }[]>("ledger");
    if (!ledger.some((x) => x.priced > 0 && x.cost > 0))
      throw Error("ledger estimate");
    milestones.push("routing-cost");
    const combo = await api<{ mid: number }>("send", {
      profile: p.id,
      tool: "search",
      service: profile,
      body: "核对组合分析",
      secondary: { id: profile, model: "offline-responses" },
    });
    await finished(combo.mid);
    const { bundle } = await import("./organize");
    const zipped = await bundle(
      [combo.mid],
      [],
      () => false,
      async () => true,
    );
    if (!zipped) throw Error("bundle cancelled");
    const zip = await (
      await import("jszip")
    ).default.loadAsync(zipped, { base64: true });
    const csv = zip.file(/results\.csv$/)[0];
    if (!csv || (await csv.async("string")) !== "item,quantity\nA,18")
      throw Error("missing analysis bytes");
    milestones.push("combined-analysis-zip");
    const office = await api<{ mid: number }>("send", {
      body: "自动存档",
      profile: p.id,
      workflow: 5,
    });
    await finished(office.mid);
    for (let n = 0; n < 40; n++) {
      if ((await api<Msg[]>("result", { mid: office.mid }))[0]?.original) break;
      await sleep(80);
    }
    if (!(await api<string>("original", { mid: office.mid })).startsWith("UEs"))
      throw Error("missing DOCX original");
    milestones.push("generated-original");
    const [doc] = await api<{ id: string }[]>("docChoices");
    await api("job", {
      name: "例行记录",
      profile: p.id,
      prompt: "基于资料起草周报",
      repeat: "interval",
      minutes: 5,
      at: Date.now() + 3600000,
      delivery: c.id,
      docs: [doc.id],
      workflow: 3,
    });
    const job = (await api<Meta>("overview")).jobs[0];
    const beforeRun = (await api<Chat[]>("chats")).length;
    const beforeDelivery = (await api<Msg[]>("messages", { id: c.id })).length;
    await api("setSelection", {
      id: c.id,
      profile: p.id,
      model: "receiver-only",
    });
    const run = await api<{ id: string; mid: number }>("runJob", {
      id: job.id,
    });
    const deliverySignal = async (op: "ready" | "finish") =>
      (
        await api<{ status: number }>("testProxy", {
          mode: "direct",
          endpoint: "http://127.0.0.1:42971/delivery/" + op,
        })
      ).status === 200;
    await wait(() => deliverySignal("ready"), "scheduled-request-started");
    const temporary = await api<string>("bindPlans", { ids: [job.id] });
    let concurrent = false;
    try {
      await api("runJob", { id: job.id });
      concurrent = true;
    } catch {}
    if (concurrent) throw Error("duplicate scheduled run");
    if (!(await deliverySignal("finish"))) throw Error("delivery ended early");
    await finished(run.mid);
    if ((await api<Msg[]>("messages", { id: temporary })).length)
      throw Error("delivery rebound during execution");
    if ((await api<Msg[]>("tasks", { kind: "scheduled" })).length !== 1)
      throw Error("duplicated scheduled task");
    milestones.push("delivery-snapshot");
    const delivered = await api<Msg[]>("messages", { id: c.id });
    if (!delivered.at(-1)?.notice.includes("定时投递")) throw Error("delivery");
    const [receiver] = await api<Chat[]>("chat", { id: c.id });
    if (
      run.id !== c.id ||
      receiver.fixedModel !== "receiver-only" ||
      delivered.length !== beforeDelivery + 1 ||
      delivered.at(-1)?.id !== run.mid ||
      (await api<Chat[]>("chats")).length !== beforeRun + 1
    )
      throw Error("receiver changed or duplicated");
    await api("clearSelection", { id: c.id });
    milestones.push("recipient-model-and-history");
    const logs = await api<{ state: string }[]>("runs", { id: job.id });
    if (logs[0].state !== "done") throw Error("job runs");
    await api("jobBatch", { mode: "pause", ids: [job.id] });
    if ((await api<Meta>("overview")).jobs[0].enabled) throw Error("job batch");
    milestones.push("interval-delivery");
    await api("addDoc", { name: "临时资料", text: "不可外发" });
    const transientDoc = (
      await api<{ id: string; name: string }[]>("docChoices")
    ).find((d) => d.name === "临时资料")!;
    await api("job", {
      name: "资料丢失",
      prompt: "不应执行",
      profile: p.id,
      repeat: "once",
      at: Date.now() + 600000,
      delivery: temporary,
      docs: [transientDoc.id],
    });
    const missing = (await api<Meta>("overview")).jobs.find(
      (j) => j.name === "资料丢失",
    )!;
    await api("deleteDoc", { id: transientDoc.id });
    let prevented = false;
    try {
      await api("runJob", { id: missing.id });
    } catch (e) {
      prevented = String(e).includes("资料已删除");
    }
    const failures = await api<Msg[]>("messages", { id: temporary });
    if (
      !prevented ||
      failures.length !== 1 ||
      failures[0].state !== "failed" ||
      !failures[0].notice.includes("资料丢失")
    )
      throw Error("missing-document delivery");
    await api("deleteJob", { id: missing.id });
    milestones.push("missing-document-delivery");
    await api("organize", {
      ids: [run.mid],
      category: "旧版",
      title: "改名测试",
      trashed: true,
    });
    let trash = await api<Msg[]>("artifacts", {
      trash: true,
      category: "旧版",
    });
    if (!trash.some((x) => x.id === run.mid)) throw Error("trash");
    await api("organize", { ids: [run.mid], trashed: false });
    const source = (
      await api<{ chat: string }[]>("result", { mid: run.mid })
    )[0];
    const revision = await api<{ mid: number }>("send", {
      id: source.chat,
      profile: p.id,
      revision: run.mid,
      body: "修改正文",
    });
    await finished(revision.mid);
    if ((await api<unknown[]>("versions", { mid: run.mid })).length !== 2)
      throw Error("AI revision");
    milestones.push("archive-revision");
    const sampleRun = await api<{ mid: number }>("send", {
      profile: p.id,
      body: "片段归档测试",
    });
    await finished(sampleRun.mid);
    const snippets = await api<{ id: number; title: string }[]>("artifacts", {
      kind: "snippet",
    });
    if (snippets.length !== 1 || snippets[0].title !== "代码片段 1.py")
      throw Error("snippet catalog");
    const code = snippets[0].id;
    await api("bookmark", { mid: code });
    await api("organize", { ids: [code], category: "脚本" });
    const favorites = await api<{ id: number }[]>("artifacts", {
      kind: "favorites",
      category: "脚本",
    });
    if (favorites[0]?.id !== code) throw Error("snippet metadata");
    milestones.push("snippet-catalog");

    button("资料库")!.click();
    await wait(
      () =>
        !!document.querySelector('.docgrid [data-source="document"]') &&
        !!document.querySelector('.docgrid [data-source="artifact"]'),
      "library-mixed-feed",
    );
    const librarySearch = document.querySelector<HTMLInputElement>(
      '.libraryToolbar input[type="search"]',
    )!;
    set(librarySearch, snippets[0].title);
    await wait(
      () =>
        document.querySelectorAll(".docgrid button").length === 1 &&
        document.querySelector('.docgrid [data-source="artifact"] b')
          ?.textContent === snippets[0].title,
      "library-search-snippet",
    );
    button("我的收藏")!.click();
    await wait(
      () =>
        librarySearch.value === snippets[0].title &&
        document.querySelector(".libraryResults .taskbody b")?.textContent ===
          snippets[0].title,
      "library-favorite-snippet",
    );
    set(librarySearch, "");
    button("生成成果")!.click();
    await wait(
      () =>
        !!document.querySelector('select[aria-label="成果类型"]') &&
        !!button("管理文件夹"),
      "artifact-folder-entry",
    );
    button("管理文件夹")!.click();
    await wait(() => !!button("创建文件夹"), "artifact-folder-create-editor");
    const folderName = "空文件夹冒烟";
    const renamedFolder = "空文件夹冒烟已改名";
    const folderInput = () =>
      document.querySelector<HTMLInputElement>(
        '[role="dialog"][aria-label="管理成果文件夹"] input',
      )!;
    set(folderInput(), folderName);
    await sleep(70);
    button("创建文件夹")!.click();
    await wait(
      () => !document.querySelector("[role=dialog]"),
      "artifact-folder-create-saved",
    );
    const categories = () => api<{ category: string }[]>("categories");
    if (
      !(await categories()).some((item) => item.category === folderName) ||
      (await api<unknown[]>("artifacts", { category: folderName })).length
    )
      throw Error("empty artifact folder was not persisted");
    button("工作台")!.click();
    await wait(
      () => !!document.querySelector(".composeTools"),
      "leave-library",
    );
    button("资料库")!.click();
    await wait(() => !!button("生成成果"), "library-reopen");
    button("生成成果")!.click();
    await wait(
      () =>
        [...document.querySelectorAll(".filters option")].some(
          (item) => item.textContent === folderName,
        ),
      "artifact-empty-folder-survives-navigation",
    );
    button("管理文件夹")!.click();
    await wait(() => !!button("创建文件夹"), "artifact-folder-reopen-editor");
    const folderSelect = document.querySelector<HTMLSelectElement>(
      'select[aria-label="管理成果文件夹"]',
    )!;
    folderSelect.value = folderName;
    folderSelect.dispatchEvent(new Event("change", { bubbles: true }));
    await wait(
      () => !!button("保存名称") && folderInput().value === folderName,
      "artifact-folder-rename-editor",
    );
    set(folderInput(), renamedFolder);
    await sleep(70);
    button("保存名称")!.click();
    await wait(
      () => !document.querySelector("[role=dialog]"),
      "artifact-folder-rename-saved",
    );
    const renamedCategories = await categories();
    if (
      renamedCategories.some((item) => item.category === folderName) ||
      !renamedCategories.some((item) => item.category === renamedFolder)
    )
      throw Error("artifact folder rename did not persist");
    await api("artifactFolder", { action: "delete", previous: renamedFolder });
    if ((await categories()).some((item) => item.category === renamedFolder))
      throw Error("artifact folder cleanup failed");
    document
      .querySelector<HTMLButtonElement>(
        '.appFeedbackToast [aria-label="关闭提示"]',
      )
      ?.click();
    milestones.push("artifact-empty-folder-lifecycle");

    usageButton().click();
    await wait(
      () =>
        usageIdle() &&
        !!usageCard()?.querySelector('[aria-label="API 限流"]') &&
        !!usageCard()?.querySelector('[aria-label="本机本月用量"]'),
      "usage-api-overview",
    );
    if (
      usageButton().dataset.kind !== "rate" ||
      usageButton().dataset.remaining !== "92.5" ||
      usageCard()!.querySelector('[aria-label="套餐额度"]') ||
      !usageCard()!.textContent?.includes("API 预估费用")
    )
      throw Error("API usage confused rate limits with subscription quota");
    button("管理用量")!.click();
    await wait(
      () =>
        !!document.querySelector(".usageChart") &&
        document.querySelectorAll(".usagePoint").length ===
          new Date().getDate(),
      "usage-sidebar-daily-trend",
    );
    if (document.body.scrollWidth > innerWidth)
      throw Error("usage trend layout overflow");
    document
      .querySelector<HTMLButtonElement>('[role="dialog"] [title="关闭"]')!
      .click();
    await wait(
      () => !document.querySelector("[role=dialog]"),
      "usage-trend-close",
    );

    button("设置")!.click();
    await wait(() => !!button("模型计价"), "settings-hub");
    for (const label of [
      "用量与预算",
      "模型计价",
      "网络代理",
      "余额与会员",
      "工具与权限",
    ]) {
      button(label)!.click();
      await sleep(150);
      const panel = document.querySelector(".dialog")!;
      if (label === "网络代理") {
        const chooseProbe = async (value: string) => {
          const selector = document.querySelector<HTMLSelectElement>(
            '.panel > select:not([aria-label="代理方式"])',
          )!;
          selector.value = value;
          selector.dispatchEvent(new Event("change", { bubbles: true }));
          await sleep(80);
        };
        await chooseProbe(member.id);
        if (
          !document.querySelector('[data-proxy-route="codex"]') ||
          button("测试网络可达性")
        )
          throw Error("member connection treated as API network");
        button("检查 ChatGPT 授权")!.click();
        await wait(
          () =>
            document
              .querySelector("[role=status]")
              ?.textContent?.includes("授权账号与模型目录可读取") === true,
          "proxy-member-authorization-only",
        );
        if (
          !document
            .querySelector("[role=status]")
            ?.textContent?.includes("尚未验证生成服务")
        )
          throw Error("member check overclaimed network status");
        const clientProfile = (await api<Meta>("overview")).profiles.find(
          (profile) => profile.protocol === "acp",
        )!;
        await chooseProbe(clientProfile.id);
        if (
          !document.querySelector('[data-proxy-route="client"]') ||
          button("测试网络可达性") ||
          button("检查 ChatGPT 授权")
        )
          throw Error("client connection treated as API network");
        await chooseProbe(router.id);
        if (!button("测试网络可达性") || button("检查 ChatGPT 授权"))
          throw Error("gateway account lost API network check");
        await chooseProbe(p.id);
        if (document.querySelector("[role=status]"))
          throw Error("old connection result remained");
        button("测试网络可达性")!.click();
        await wait(
          () =>
            document
              .querySelector("[role=status]")
              ?.textContent?.includes("HTTP 421") === true,
          "proxy-421-explained",
        );
        const probeResult =
          document.querySelector("[role=status]")?.textContent || "";
        if (
          !probeResult.includes(p.url) ||
          !probeResult.includes("未验证模型授权或生成")
        )
          throw Error("proxy diagnostic missing actual target or limitations");
        const mode = document.querySelector<HTMLSelectElement>(
          '[aria-label="代理方式"]',
        )!;
        mode.value = "direct";
        mode.dispatchEvent(new Event("change", { bubbles: true }));
        const carryProvider = document.querySelector<HTMLSelectElement>(
          '.controlEmbedded .panel > select:not([aria-label="代理方式"])',
        )!;
        carryProvider.value = router.id;
        carryProvider.dispatchEvent(new Event("change", { bubbles: true }));
        await sleep(70);
        if (document.querySelector("[role=status]"))
          throw Error("old proxy configuration result remained");
        milestones.push("proxy-routes-and-stale-result-clear");
      }
      if (label === "余额与会员") {
        const quotas = await api<{ windows: { used: number }[] }>("limits", {
          id: p.id,
        });
        if (quotas?.windows[0]?.used !== 7.5)
          throw Error("missing API headers");
        milestones.push("limits");
        if (
          button("粘贴额度") ||
          document
            .querySelector(".controlEmbedded")
            ?.textContent?.includes("ChatGPT 官网用量")
        )
          throw Error("gateway API should not show ChatGPT account controls");
        const accountSelector = document.querySelector<HTMLSelectElement>(
          ".controlEmbedded .panel > select",
        )!;
        if (accountSelector.value !== router.id)
          throw Error("settings navigation reset the selected connection");
        accountSelector.value = member.id;
        accountSelector.dispatchEvent(new Event("change", { bubbles: true }));
        await wait(() => !!button("粘贴额度"), "account-provider-scoped");
        if (document.querySelector('[aria-label="余额路径"]'))
          throw Error("membership should not show API balance fields");
        // The smoke-only account page is about:blank. No external login or
        // account access, and no second top-level window.
        const usageDock = async (count: number) => {
          const native = await api<{ windows: number; usage: number }>(
            "testNativeBrowserDock",
          );
          if (native.windows !== 1)
            throw Error("Account reader opened a separate window");
          return native.usage === count;
        };
        button("打开官网")!.click();
        await wait(
          async () =>
            !!document.querySelector(".usageDialog .usageViewport") &&
            !!document.querySelector(".usageDialog .primary:enabled") &&
            (await usageDock(1)),
          "usage-docked",
        );
        document
          .querySelector<HTMLButtonElement>(".usageDialog .primary")!
          .click();
        await wait(
          () =>
            !!document
              .querySelector(".usageDialog [role=status]")
              ?.textContent?.includes("请先登录"),
          "usage-blocks-wrong-url",
        );
        document
          .querySelector<HTMLButtonElement>('.usageDialog [aria-label="关闭"]')!
          .click();
        await wait(
          async () =>
            !document.querySelector(".usageDialog") && (await usageDock(0)),
          "usage-site-release",
        );
        button("粘贴额度")!.click();
        await wait(
          () => !!document.querySelector('[aria-label="官网额度文字"]'),
          "usage-paste",
        );
        set(
          document.querySelector<HTMLTextAreaElement>(
            '[aria-label="官网额度文字"]',
          )!,
          "test@example.invalid\n当前套餐\nChatGPT Plus\n每月 $20\n每周限额 剩余 92%\n可重置次数 0 次",
        );
        await sleep(70);
        button("识别额度")!.click();
        await wait(
          () =>
            !!document
              .querySelector(".websiteReading")
              ?.textContent?.includes("剩余 92%"),
          "usage-card",
        );
        const box = document.createElement("div");
        box.id = "fixture-usage";
        box.style.cssText = "position:fixed;top:0;left:-1000px;width:480px";
        const main = document.createElement("main");
        main.innerText =
          "reader@example.test\n每周限额\n剩余 92%\n应用限额\n每周限额 10% 已用";
        box.append(main);
        document.body.append(box);
        const read = (email: string) =>
          api<string>("website", { mode: "fixture", email });
        const visible = await read("reader@example.test");
        if (
          !visible.includes("92%") ||
          visible.includes("10%") ||
          visible.includes("@")
        )
          throw Error("visible reading: " + visible);
        if (
          !(await read("other@example.test").then(
            () => false,
            (e) => String(e).includes("不符"),
          ))
        )
          throw Error("account mismatch");
        const secret = document.createElement("input");
        secret.type = "password";
        main.append(secret);
        if (
          !(await read("").then(
            () => false,
            () => true,
          ))
        )
          throw Error("password guard");
        box.remove();
        milestones.push("usage-webview");
        await settingsPage("network");
        await wait(
          () =>
            document.querySelector<HTMLSelectElement>(
              '.controlEmbedded .panel > select:not([aria-label="代理方式"])',
            )?.value === member.id,
          "settings-connection-retained",
        );
        if (
          document.querySelector<HTMLSelectElement>('[aria-label="代理方式"]')
            ?.value !== "direct"
        )
          throw Error(
            "settings navigation discarded the unsaved network preference",
          );
      }
      if (!panel || panel.scrollWidth > panel.clientWidth + 4)
        throw Error(
          "dialog overflow " +
            label +
            " " +
            panel.clientWidth +
            "/" +
            panel.scrollWidth,
        );
    }
    await settingsPage("models");
    const memberEntry = [
      ...document.querySelectorAll<HTMLButtonElement>(".settings aside button"),
    ].find(
      (entry) =>
        entry.textContent?.includes(member.name) &&
        entry.textContent?.includes(member.model),
    );
    if (!memberEntry) throw Error("member connection entry missing");
    memberEntry.click();
    await wait(
      () =>
        document
          .querySelector(".settings aside button.active")
          ?.textContent?.includes(member.name) === true,
      "settings-select-managed-account",
    );
    centerButton("余额与会员")!.click();
    await wait(
      () =>
        document.querySelector<HTMLSelectElement>(
          ".controlEmbedded .panel > select",
        )?.value === member.id && !!button("粘贴额度"),
      "settings-manage-target-account",
    );
    (document.querySelector('[title="关闭"]') as HTMLButtonElement).click();
    await sleep(150);
    if (document.querySelector("[role=alert]"))
      throw Error(
        "UI alert " + document.querySelector("[role=alert]")?.textContent,
      );
    milestones.push("settings-layout");

    const { scheduleDraft } = await import("./schedule");
    const { empty } = await import("./core");
    const draft = scheduleDraft(
      { ...empty(), body: "每隔五分钟生成一次库存简报" },
      p.id,
      c.id,
    );
    if (draft.minutes !== 5 || draft.repeat !== "interval")
      throw Error("schedule routing");
    await api("folder", {
      name: "项目一",
      kind: "project",
      instructions: "这是项目指令",
      id: "test-project",
      docs: [doc.id],
      recent: true,
    });
    await api("folder", { name: "组一", kind: "group", id: "test-group" });
    await api("move", {
      id: c.id,
      folder: "test-project",
      secondary: "test-group",
    });
    const byGroup = await api<Chat[]>("chats", { id: "test-group" });
    if (byGroup[0]?.folder !== "test-project") throw Error("project grouping");
    const project = await api<{ id: string; mid: number }>("send", {
      folder: "test-project",
      profile: p.id,
      body: "核对项目上下文",
    });
    await finished(project.mid);
    milestones.push("project-context");
    const isolated = await api<{ mid: number }>("send", {
      id: c.id,
      profile: p.id,
      body: "校验隔离修改",
      revision: rows[1].id,
      files: [{ name: "待修改正文", text: "单独修改文档" }],
    });
    await finished(isolated.mid);
    const codeReview = await api<{ mid: number }>("send", {
      id: c.id,
      profile: p.id,
      body: "检查源码",
      tool: "code",
      codeMode: "inspect",
      transient: [{ name: "demo.rs", text: "临时文件标记" }],
    });
    await finished(codeReview.mid);
    const next = await api<{ mid: number }>("send", {
      id: c.id,
      profile: p.id,
      body: "校验普通历史",
    });
    await finished(next.mid);
    if (
      JSON.stringify(
        await api("attachments", { mid: codeReview.mid - 1 }),
      ).includes("临时文件标记")
    )
      throw Error("transient source saved");
    milestones.push("isolated-context");
    const codeRoot = await api<string>("seedCode");
    const req = { id: "test-project", paths: ["demo.rs"] };
    type Snapshot = {
      files: { name: string; text: string }[];
      ticket: string;
      reviewId: string;
    };
    const readOnly = () => api<Snapshot>("source", { ...req, readOnly: true });
    if ((await readOnly()).ticket) throw Error("read-only ticket");
    const snapshot = await api<Snapshot>("source", req);
    const { registerReview, prepare } = await import("./tools");
    const bindingQuestion = "把之前的定时任务绑定到这个会话里";
    const planRequest = await prepare(
      { ...empty(), body: bindingQuestion },
      p,
      [p],
    );
    if (
      !planRequest?.payload.autoProject ||
      planRequest.payload.body !== bindingQuestion ||
      planRequest.payload.tool ||
      planRequest.payload.workflow != null
    )
      throw Error("schedule binding bypassed the model decision");
    await api("savePref", { id: "approval", value: "full" });
    const auto = await api<{ mid: number }>("send", {
      id: c.id,
      profile: p.id,
      tool: "code",
      body: "校验写回确认",
      codeMode: "apply",
      reviewId: snapshot.reviewId,
      transient: snapshot.files,
    });
    registerReview(
      auto.mid,
      { ...snapshot, id: req.id, intent: "apply", mode: "full", applied: {} },
      () => {},
    );
    await finished(auto.mid);
    for (let i = 0; i < 20 && (await readOnly()).files[0].text !== "after"; i++)
      await sleep(50);
    if ((await readOnly()).files[0].text !== "after")
      throw Error("automatic write failed");
    const action = { id: req.id, ticket: snapshot.ticket, path: "demo.rs" };
    let denied = false;
    try {
      await api("undoFile", { ...action, mid: codeReview.mid });
    } catch {
      denied = true;
    }
    if (!denied) throw Error("wrong receipt accepted");
    await api("undoFile", { ...action, mid: auto.mid });
    if ((await readOnly()).files[0].text !== "before")
      throw Error("undo failed");
    await api("savePref", { id: "approval", value: "ask" });
    milestones.push("write-receipt-and-undo");
    type AgentStep = {
      id: number;
      canUndo: boolean;
      seq: number;
      tool: string;
      state: string;
      input: { tool: string; command?: string };
      output: {
        exit_code?: number;
        output?: string;
        error?: string;
        denied?: boolean;
      } | null;
      changes: { path: string }[];
    };
    type AgentStatus = { active: boolean; steps: AgentStep[] };
    const rejectedAgentAction = async (op: string, args: object) => {
      let rejected = false;
      try {
        await api(op, args);
      } catch {
        rejected = true;
      }
      if (!rejected) throw Error("invalid " + op + " accepted");
    };
    const completeAgent = async (
      mid: number,
      decision: (step: AgentStep) => Promise<void>,
    ) => {
      const decided = new Set<number>();
      for (let i = 0; i < 400; i++) {
        const status = await api<AgentStatus>("agentStatus", { mid });
        if (!status) throw Error("agent status missing");
        for (const step of status.steps) {
          if (step.state === "waiting" && !decided.has(step.id)) {
            await decision(step);
            decided.add(step.id);
          }
        }
        const [message] = await api<Msg[]>("result", { mid });
        if (!message) throw Error("agent result missing");
        if (!status.active && message.state === "done") return status;
        if (message.state !== "running" && message.state !== "done")
          throw Error("agent run " + message.state + " " + message.notice);
        await sleep(40);
      }
      throw Error("agent completion timeout");
    };
    const agentRequest = (body: string, codeMode = "apply") => ({
      folder: "test-project",
      profile: p.id,
      body,
      tool: "code",
      agent: true,
      agentProject: "test-project",
      agentRoot: codeRoot,
      codeMode,
      agentApproval: "full",
    });
    const startAgent = (body: string, codeMode = "apply") =>
      api<{ id: string; mid: number }>("send", agentRequest(body, codeMode));
    button("工作台")!.click();
    const projectFolder = (await api<Meta>("overview")).folders.find(
      (item) => item.id === req.id,
    )!;
    const prepareProject = async (
      mode: ApprovalMode,
      body: string,
      route: "explicit" | "auto" | "browser" = "explicit",
    ) => {
      const draft = { ...empty(), body };
      if (route === "browser") {
        draft.tool = "browser";
      } else if (route === "explicit") {
        draft.tool = "code";
        draft.codeAgent = true;
      }
      // Run through the same asynchronous preparation as the Send button.
      // An obsolete start dialog would leave this promise waiting for a click.
      const result = await Promise.race([
        prepare(draft, p, [p], projectFolder),
        sleep(2500).then(() => null),
      ]);
      if (
        !result ||
        confirmation() ||
        result.review ||
        result.payload.tool !== (route === "browser" ? "code" : "") ||
        result.payload.agent !== (route === "browser") ||
        !!result.payload.autoProject !== (route !== "browser") ||
        result.payload.workflow !== null ||
        result.payload.body !== body ||
        result.payload.agentProject !== req.id ||
        result.payload.agentApproval !== mode ||
        result.payload.agentRoot !== codeRoot ||
        result.payload.codeMode !== (route === "browser" ? "browser" : "") ||
        result.payload.agentCommandTask ||
        result.payload.previousRequest ||
        result.payload.previousMode
      )
        throw Error(
          `project preparation: ${route} / ${mode} / ${body} got ${result?.payload.codeMode ?? "blocked"}`,
        );
      return result.payload;
    };
    const explicitEdit = "项目代理完整验证 · 修复 demo.rs 并运行测试";
    const bugReport = "这个明显有bug";
    await prepareProject("ask", "项目代理只读验证");
    await prepareProject("ask", bugReport);
    await prepareProject("ask", bugReport, "auto");
    await chooseApproval("ask", "assist");
    await prepareProject("assist", explicitEdit);
    await prepareProject("assist", bugReport);
    await prepareProject("assist", explicitEdit, "auto");
    await chooseApproval("assist", "fullAccess");
    // Re-selecting the active policy should never ask to authorize it again.
    await chooseApproval("fullAccess", "fullAccess");
    for (const body of [
      bugReport,
      "帮我解决这些问题",
      "我觉得可以直接改",
      "只检查，不要修改",
      "为什么会报错？",
      "先看差异",
    ])
      await prepareProject("fullAccess", body);
    milestones.push("agent-no-inferred-mode-before-model-decision");
    const directTask = "你直接帮我干完，代码这些你直接操作";
    await prepareProject("fullAccess", "帮我解决这些问题", "auto");
    const plainChat = await prepare(
      { ...empty(), body: directTask, tool: "", codeAgent: false },
      p,
      [p],
      projectFolder,
    );
    if (
      !plainChat ||
      plainChat.review ||
      plainChat.payload.tool ||
      plainChat.payload.agent ||
      plainChat.payload.autoProject ||
      plainChat.payload.codeMode ||
      plainChat.payload.transient.length ||
      confirmation()
    )
      throw Error("explicit chat opt-out started a project task");
    milestones.push("agent-auto-route-and-chat-opt-out");
    const startingFiles = await prepare(
      {
        ...empty(),
        tool: "code",
        codeAgent: true,
        body: "先围绕这个文件看一看",
        paths: req.paths,
      },
      p,
      [p],
      projectFolder,
    );
    if (
      !startingFiles?.payload.autoProject ||
      startingFiles.payload.startPaths?.join() !== req.paths.join() ||
      startingFiles.payload.paths ||
      startingFiles.payload.agent ||
      startingFiles.payload.codeMode ||
      startingFiles.payload.transient.length ||
      startingFiles.review ||
      confirmation()
    )
      throw Error(
        "starting paths authorized an operation before model selection",
      );
    milestones.push("agent-starting-paths-no-source-or-action");
    const directFiles = await prepare(
      {
        ...empty(),
        tool: "code",
        codeAgent: false,
        body: "我觉得可以直接改",
        previousRequest: "校验写回确认",
        previousMode: "preview",
        paths: req.paths,
      },
      p,
      [p],
      projectFolder,
    );
    if (
      !directFiles?.review?.ticket ||
      directFiles.review.intent !== "preview" ||
      directFiles.review.ready ||
      directFiles.payload.tool !== "code" ||
      directFiles.payload.codeMode !== "selected" ||
      directFiles.payload.paths?.join() !== req.paths.join() ||
      directFiles.payload.startPaths ||
      directFiles.payload.previousMode ||
      directFiles.payload.previousRequest ||
      directFiles.payload.agentProject !== req.id ||
      directFiles.payload.agentRoot !== codeRoot ||
      directFiles.payload.agentApproval !== "fullAccess" ||
      directFiles.payload.agent ||
      directFiles.payload.autoProject ||
      confirmation()
    )
      throw Error(
        "selected files did not wait for the model before permitting edits",
      );
    const fileRun = await api<{ mid: number }>("send", {
      ...directFiles.payload,
      reviewId: directFiles.review.reviewId,
      folder: req.id,
      profile: p.id,
    });
    registerReview(fileRun.mid, directFiles.review, () => {});
    const fileResult = await finished(fileRun.mid);
    if (
      fileResult.fileMode !== "apply" ||
      (await api<AgentStatus | null>("agentStatus", { mid: fileRun.mid })) !=
        null
    )
      throw Error("selected file decision did not retain its file-only scope");
    for (let i = 0; i < 40 && (await readOnly()).files[0].text !== "after"; i++)
      await sleep(50);
    if ((await readOnly()).files[0].text !== "after")
      throw Error("selected file was not written after explicit follow-up");
    await api("undoFile", {
      ...action,
      mid: fileRun.mid,
      ticket: directFiles.review.ticket,
    });
    if ((await readOnly()).files[0].text !== "before")
      throw Error("selected file follow-up could not be undone");
    milestones.push("selected-files-preview-to-direct-edit-and-undo");
    // Start from ordinary chat. Every natural request shows the same scope
    // until the model either answers or selects an operation.
    const packagingFolder = button("项目一")!;
    if (packagingFolder.getAttribute("aria-expanded") !== "true")
      packagingFolder.click();
    await wait(() => !!button("核对项目上下文"), "packaging-chat-ready");
    button("核对项目上下文")!.click();
    await wait(
      () =>
        connectionSelect()?.value === p.id &&
        !!document
          .querySelector(".messages")
          ?.textContent?.includes("核对项目上下文"),
      "packaging-chat-open",
    );
    const stageAuto = async (body: string, name: string) => {
      set(document.querySelector<HTMLTextAreaElement>("#prompt")!, body);
      await wait(
        () =>
          !!document
            .querySelector('.projectAudience[data-task-mode="auto"]')
            ?.textContent?.includes(projectFolder.name + " · 自动") &&
          !!document.querySelector('[aria-label="切换为普通对话"]') &&
          !!document.querySelector("#send:enabled"),
        name + "-composer-auto",
      );
      if (document.querySelector(".projectDestination"))
        throw Error(name + " unexpectedly asked to choose a project");
      document.querySelector<HTMLButtonElement>("#send")!.click();
    };
    const discussion = "打包和修改这两个词放在一起，怎样写标题更自然？";
    const discussionAnswer = "建议标题为「修改说明与打包流程」。";
    const beforeDiscussion = await api<Msg[]>("messages", { id: project.id });
    await stageAuto(discussion, "project-discussion");
    await wait(async () => {
      const rows = await api<Msg[]>("messages", { id: project.id });
      const reply = rows.at(-1)!;
      if (rows.length === beforeDiscussion.length || reply.state === "running")
        return false;
      if (
        rows.length !== beforeDiscussion.length + 2 ||
        rows.at(-2)?.body !== discussion ||
        reply.state !== "done" ||
        reply.body !== discussionAnswer ||
        reply.tool ||
        reply.projectMode ||
        (await api<AgentStatus | null>("agentStatus", { mid: reply.id })) !=
          null ||
        (await readOnly()).files[0].text !== "before"
      )
        throw Error(
          "project discussion started tools or lost its direct reply",
        );
      return !!document
        .querySelector(".messages")
        ?.textContent?.includes(discussionAnswer);
    }, "project-discussion-direct-chat");
    const releaseDir = displayProjectPath(codeRoot) + "\\release";
    for (const [name, body, answer] of [
      [
        "package",
        "你打包直接打这个目录下面，按照版本号打包\n" + releaseDir,
        "已核对打包目录",
      ],
      ["repackage", "你重新按照这个打包吧", "已沿用上一轮的打包目录"],
      ["bound-build", "帮我打包这些", "已在当前项目核对打包目录"],
      [
        "implicit-delivery",
        "这版送到同事手里吧，还是之前那个 Windows 产物",
        "已核对上文的 Windows 产物目录",
      ],
    ]) {
      await stageAuto(body, name);
      await wait(async () => {
        const rows = await api<Msg[]>("messages", { id: project.id });
        if (rows.at(-2)?.body !== body) return false;
        const reply = rows.at(-1)!;
        if (reply.state === "running") return false;
        if (reply.tool !== "agent" || reply.projectMode !== "apply")
          throw Error(name + " bypassed the project agent");
        if (reply.state !== "done" || !reply.body.includes(answer))
          throw Error(name + ": " + (reply.notice || reply.body).slice(0, 160));
        return !!document
          .querySelector(".messages")
          ?.textContent?.includes(answer);
      }, name + "-project-reply");
      const reply = (await api<Msg[]>("messages", { id: project.id })).at(-1)!;
      const { steps } = await api<AgentStatus>("agentStatus", {
        mid: reply.id,
      });
      if (
        steps.length !== 1 ||
        steps[0].tool !== "run_command" ||
        steps[0].state !== "done" ||
        steps[0].output?.exit_code !== 0 ||
        steps[0].output?.output?.trim() !== "release-fixture-verified"
      )
        throw Error(name + " failed to verify the fixture in the terminal");
      milestones.push(name + "-terminal-verified");
    }
    const unattended = await api<{ id: string; mid: number }>("send", {
      ...(await prepareProject("fullAccess", directTask, "auto")),
      folder: req.id,
      profile: p.id,
    });
    await wait(
      async () =>
        !!(await api<AgentStatus | null>("agentStatus", {
          mid: unattended.mid,
        })),
      "project-auto-selected-agent",
    );
    const unattendedResult = await completeAgent(
      unattended.mid,
      async (step) => {
        throw Error("full access asked to approve " + step.tool);
      },
    );
    const unattendedEdits = unattendedResult.steps.filter(
      (step) => step.changes.length,
    );
    const codes = unattendedResult.steps
      .filter((step) => step.tool === "run_command")
      .map((step) => step.output?.exit_code);
    if (
      codes.join(",") !== "1,0" ||
      unattendedEdits.length !== 6 ||
      unattendedResult.steps.length !== 29 ||
      !unattendedEdits.every((step) => step.canUndo) ||
      (await readOnly()).files[0].text !== "agent-fixed"
    )
      throw Error("unattended edit, test and repair loop incomplete");
    const collapsed = await api<
      AgentStatus & { overview?: { total: number; failures: number } }
    >("agentStatus", { mid: unattended.mid, summaryOnly: true });
    if (
      collapsed.overview?.total !== unattendedResult.steps.length ||
      collapsed.overview.failures !==
        unattendedResult.steps.filter(
          (s) => s.state === "error" || s.state === "interrupted",
        ).length ||
      collapsed.steps.some(
        (s) =>
          s.tool === "read_file" ||
          (s.tool === "run_command" && (s.input.command || s.output)),
      ) ||
      collapsed.steps.filter((s) => s.canUndo).length !== unattendedEdits.length
    )
      throw Error("collapsed run lost undo receipts or included tool logs");
    milestones.push("agent-compact-receipts");
    if (!projectFolder.root || projectFolder.root !== codeRoot)
      throw Error("summary fixture must use the temporary code project");
    const { checkSummary } = await import("./summary-smoke");
    await checkSummary(unattended, projectFolder, wait, set);
    if ((await readOnly()).files[0].text !== "agent-fixed")
      throw Error("viewing the summary changed the project");
    const [{ createElement }, { createRoot }, { ProjectRun }, { Message }] =
      await Promise.all([
        import("react"),
        import("react-dom/client"),
        import("./project-run"),
        import("./views"),
      ]);
    const host = document.createElement("article");
    host.className = "bot projectReply";
    host.style.cssText =
      "position:fixed;inset:8px 10px auto auto;width:min(650px,95vw);max-height:94vh;overflow:auto;z-index:60;background:var(--bg);padding:16px";
    document.body.append(host);
    const turn = createRoot(host);
    const control = (selector: string) =>
      host.querySelector<HTMLButtonElement>(selector);
    try {
      turn.render(
        createElement(
          "div",
          { className: "bubble" },
          createElement(
            ProjectRun,
            {
              key: unattended.mid,
              mid: unattended.mid,
              state: "done",
              elapsed: 1071788,
            },
            createElement(Message, {
              chat: true,
              body: [
                "**已修复测试文件，第二次验证通过。**",
                "",
                "> 执行结果",
                "",
                "```ts",
                'const value = "' + "a".repeat(260) + '";',
                "```",
                "",
                "|文件|状态|",
                "|---|---|",
                "|demo.rs|通过|",
              ].join("\n"),
            }),
          ),
        ),
      );
      await wait(() => !!control(".projectReview"), "project-change-summary");
      const codeBox = host.querySelector("pre")!;
      if (
        control(".chatCodeLanguage")?.textContent !== "ts" ||
        control(".chatCodeCopy")?.textContent !== "复制代码" ||
        !control(".chatTableScroll table") ||
        !control(".md blockquote") ||
        codeBox.scrollWidth <= codeBox.clientWidth ||
        host.scrollWidth > host.clientWidth + 1
      )
        throw Error("project chat markdown overflow or missing controls");
      milestones.push("agent-response-code-table-quote");
      const toggleSteps = control(".projectRunToggle")!;
      if (
        !toggleSteps.textContent?.includes("用时 17 分 51 秒") ||
        !toggleSteps.textContent.includes("29 步") ||
        control(".projectRunStep") ||
        host.querySelectorAll(".projectFileName").length !== 3 ||
        !host
          .querySelector(".projectFilesTitle")
          ?.textContent?.includes("已编辑 5 个文件") ||
        host.querySelector(".projectFilesTitle .projectCounts")?.textContent !==
          "+5-1"
      )
        throw Error(
          "wrong elapsed time, duplicate files or intermediate edits counted",
        );
      toggleSteps.click();
      await wait(
        () => host.querySelectorAll(".projectRunStep").length === 29,
        "agent-all-29-steps",
      );
      const scroller = host.querySelector<HTMLElement>(".projectRunSteps")!;
      if (
        scroller.scrollHeight <= scroller.clientHeight ||
        scroller.clientHeight > innerHeight * 0.45 ||
        toggleSteps.getAttribute("aria-expanded") !== "true"
      )
        throw Error("long project history displaced the reply");
      control(".projectDetailsToggle")!.click();
      await wait(
        () => host.querySelectorAll(".projectRunStepBody").length === 29,
        "agent-all-29-details",
      );
      control(".projectDetailsToggle")!.click();
      await wait(
        () => !control(".projectRunStepBody"),
        "agent-collapse-all-details",
      );
      control(".projectStepToggle")!.click();
      await wait(
        () => host.querySelectorAll(".projectRunStepBody").length === 1,
        "agent-toggle-single-detail",
      );
      toggleSteps.click();
      await wait(() => !control(".projectRunStep"), "agent-collapse-timeline");
      toggleSteps.click();
      await wait(
        () => host.querySelectorAll(".projectRunStepBody").length === 1,
        "agent-remember-single-detail",
      );
      toggleSteps.click();
      await wait(() => !control(".projectRunStep"), "agent-close-timeline");
      control(".projectMoreFiles")!.click();
      await wait(
        () => host.querySelectorAll(".projectFileName").length === 5,
        "agent-show-more-files",
      );
      control(".projectReview")!.click();
      await wait(
        () => host.querySelectorAll(".projectFile .projectPatch").length === 5,
        "agent-inline-changes",
      );
      const patch = host.querySelector(
        ".projectFile .projectPatch",
      )!.textContent!;
      if (
        !patch.includes("before") ||
        !patch.includes("agent-fixed") ||
        patch.includes("agent-broken")
      )
        throw Error("project summary did not display the net diff");
      const undoTurn = control('[data-action="undo-turn"]')!;
      undoTurn.click();
      await wait(() => !!confirmation(), "agent-undo-turn-confirm");
      confirmButton("cancel").click();
      await wait(() => !confirmation(), "agent-undo-turn-cancel");
      if ((await readOnly()).files[0].text !== "agent-fixed")
        throw Error("cancelled undo changed a file");
      undoTurn.click();
      await wait(() => !!confirmation(), "agent-undo-turn-reconfirm");
      confirmButton("accept").click();
      await wait(
        () => !!control(".projectReverted") && !control(".projectFiles"),
        "agent-undo-turn-complete",
      );
      if (
        (await api<string[]>("scan", { id: req.id })).some((path) =>
          path.startsWith("agent-ui-"),
        )
      )
        throw Error("undo left files added by the project turn");
      if ((await readOnly()).files[0].text !== "before")
        throw Error("full access edit history could not be restored");

      // Exercise the isolated WebView and actual approval controls against
      // the local fixture, even while project full access is enabled.
      const browserOrigin = "http://127.0.0.1:42971";
      const browserUrl = browserOrigin + "/browser-check?case=review-only";
      const browserPayload = await prepareProject(
        "fullAccess",
        "独立浏览器交互验证",
        "browser",
      );
      const browserRun = await api<{ mid: number }>("send", {
        ...browserPayload,
        folder: req.id,
        profile: p.id,
      });
      turn.render(
        createElement(ProjectRun, {
          key: browserRun.mid,
          mid: browserRun.mid,
          state: "running",
        }),
      );
      const operations = [
        "open",
        "snapshot",
        "fill",
        "snapshot",
        "click",
        "reload",
        "snapshot",
        "scroll",
        "snapshot",
        "close",
      ];
      let reviewed = 0;
      const browserStatus = await completeAgent(
        browserRun.mid,
        async (step) => {
          const op = operations[reviewed];
          if (
            !op ||
            step.tool !== "browser" ||
            step.seq !== reviewed + 1 ||
            !("op" in step.input) ||
            step.input.op !== op
          )
            throw Error("unexpected browser approval at step " + step.seq);
          const selector = `[data-agent-step="${step.id}"][data-state="waiting"]`;
          const panel = () =>
            host.querySelector<HTMLElement>(
              `${selector} .projectBrowserPanel[data-browser-op="${op}"]`,
            );
          const decision = () =>
            control(
              `${selector} .projectRunActions button${
                op === "reload" ? ":not(.primary)" : ".primary"
              }:enabled`,
            );
          await wait(
            () => !!panel() && !!decision(),
            `browser-approval-${step.seq}-${op}`,
          );
          const card = panel()!;
          const detail = card.textContent || "";
          const displayedValue = card.querySelector("pre")?.textContent;
          if (
            !detail.includes("内置浏览器") ||
            (op !== "close" &&
              card.querySelector(".projectBrowserField bdi")?.textContent !==
                browserOrigin) ||
            (op === "open" && displayedValue !== browserUrl) ||
            (op === "snapshot" && !detail.includes("发送给本轮模型")) ||
            (op === "fill" &&
              (!detail.includes("测试关键词") ||
                !detail.includes("#1") ||
                displayedValue !== "Leysena 浏览验证")) ||
            (op === "click" &&
              (!detail.includes("验证输入") || !detail.includes("#2"))) ||
            (op === "scroll" && !detail.includes("向下"))
          )
            throw Error("browser review details mismatch: " + op);
          const choice = decision()!;
          if (
            op === "reload"
              ? choice.textContent?.trim() !== "拒绝"
              : !choice.textContent?.trim().startsWith("允许本次")
          )
            throw Error("browser approval button mismatch: " + op);
          reviewed++;
          choice.click();
        },
      );
      const [browserMessage] = await api<Msg[]>("result", {
        mid: browserRun.mid,
      });
      const browserFailure = browserStatus.steps.find(
        (step) => step.state === "error",
      );
      if (browserFailure)
        throw Error(
          `browser operation ${browserFailure.seq} failed: ${browserFailure.output?.error}`,
        );
      if (
        reviewed !== operations.length ||
        browserStatus.steps.length !== operations.length ||
        browserStatus.steps.some(
          (step, index) =>
            step.tool !== "browser" ||
            step.state !==
              (operations[index] === "reload" ? "denied" : "done") ||
            step.canUndo ||
            step.changes.length !== 0,
        ) ||
        browserMessage?.body !== "独立浏览器交互验证通过"
      )
        throw Error(
          `browser interaction incomplete: ${reviewed}/${operations.length}, ${browserMessage?.body}`,
        );
      // Live approval details and page content must disappear from history.
      if (
        /browserReview|case=review-only|Leysena 浏览验证|测试关键词|已收到输入事件|真实浏览器点击验证成功|fixture-/.test(
          JSON.stringify(browserStatus.steps),
        )
      )
        throw Error("browser history retained private review or snapshot data");
      for (const [index, step] of browserStatus.steps.entries()) {
        if (operations[index] !== "snapshot") continue;
        const receipt = step.output;
        if (
          !receipt ||
          !("elementCount" in receipt) ||
          typeof receipt.elementCount !== "number" ||
          !("textChars" in receipt) ||
          typeof receipt.textChars !== "number" ||
          receipt.textChars < 1 ||
          "text" in receipt ||
          "elements" in receipt
        )
          throw Error(
            "browser snapshot receipt is missing or contains raw content",
          );
      }
      milestones.push("browser-real-webview-approval-and-interaction");
      milestones.push("browser-rejection-and-redacted-history");
    } finally {
      turn.unmount();
      host.remove();
    }
    if ((await readOnly()).files[0].text !== "before")
      throw Error("browser-only task changed the project fixture");
    milestones.push("agent-full-access-no-repeat-approval");
    milestones.push("agent-recovers-from-false-readonly-and-runs-tests");
    await chooseApproval("fullAccess", "ask");
    // Retain the legacy automatic-file mode and the manual command cases below.
    await api("savePref", { id: "approval", value: "full" });
    await prepareProject("full", explicitEdit);
    await prepareProject("full", bugReport);
    await openApproval("full");
    escape();
    await wait(() => !approvalPopup(), "approval-legacy-not-upgraded");
    await rejectedAgentAction("send", {
      ...agentRequest("项目代理只读验证", "inspect"),
      agentApproval: "fullAccess",
    });
    await rejectedAgentAction("send", {
      ...agentRequest("项目代理只读验证", "inspect"),
      agentRoot: codeRoot + "-outdated",
    });
    let checkedWrongApproval = false;
    let approvedCommands = 0;
    const agentHost = document.createElement("div");
    agentHost.style.cssText =
      "position:fixed;inset:16px 16px auto auto;width:600px;max-height:90vh;overflow:auto;z-index:9999;background:var(--surface,#242432);padding:16px";
    document.body.append(agentHost);
    const agentRoot = createRoot(agentHost);
    let fullAgent: { id: string; mid: number };
    let completedAgent: AgentStatus;
    try {
      const reportRun = await startAgent("项目代理长报告验证", "inspect");
      agentRoot.render(
        createElement(ProjectRun, {
          key: reportRun.mid,
          mid: reportRun.mid,
          state: "running",
        }),
      );
      await wait(
        () => !!agentHost.querySelector('[data-agent-phase="retry"]'),
        "agent-model-retry",
      );
      agentHost.querySelector<HTMLButtonElement>(".projectRunToggle")!.click();
      await wait(
        () => !!agentHost.querySelector(".projectRunRoot"),
        "agent-running-timeline",
      );
      const rootLabel = agentHost.querySelector<HTMLElement>(".projectRunRoot");
      if (
        !rootLabel?.textContent ||
        rootLabel.textContent.startsWith("\\\\?\\") ||
        rootLabel.title !== rootLabel.textContent ||
        !codeRoot.endsWith(rootLabel.textContent)
      ) {
        throw Error("project path display mismatch");
      }
      await wait(
        () =>
          !!agentHost.querySelector('[data-agent-phase="receiving"]') &&
          !!agentHost
            .querySelector(".projectRunProgress")
            ?.textContent?.includes("已接收"),
        "agent-model-streaming",
      );
      const polling = await api<{
        unchanged?: boolean;
        steps?: unknown;
        progress?: { receivedChars: number; retry: boolean };
      }>("agentStatus", { mid: reportRun.mid, knownCall: 3 });
      if (
        !polling.unchanged ||
        polling.steps !== undefined ||
        !polling.progress?.retry ||
        polling.progress.receivedChars < 1000 ||
        agentHost.textContent?.includes("测试长报告")
      ) {
        throw Error(
          "model progress included unverified output or repeated file snapshots",
        );
      }
      const reportStatus = await completeAgent(reportRun.mid, async () => {
        throw Error("unexpected report approval");
      });
      const [reportMessage] = await api<Msg[]>("result", {
        mid: reportRun.mid,
      });
      if (
        reportStatus.steps.length !== 1 ||
        reportStatus.steps[0].state !== "done" ||
        reportMessage?.body !== "测试长报告。".repeat(3000) + "核对完毕。"
      ) {
        throw Error("settings component or long report failed");
      }
      milestones.push("agent-long-chinese-report");
      fullAgent = await startAgent("项目代理完整验证");
      agentRoot.render(
        createElement(ProjectRun, {
          key: fullAgent.mid,
          mid: fullAgent.mid,
          state: "running",
        }),
      );
      completedAgent = await completeAgent(fullAgent.mid, async (step) => {
        if (
          step.tool !== "run_command" ||
          !step.input.command?.startsWith('node -e "const fs=')
        )
          throw Error("unexpected agent approval request");
        if (!checkedWrongApproval) {
          const recent = await api<AgentStatus & { fromSeq?: number }>(
            "agentStatus",
            { mid: fullAgent.mid, fromSeq: step.seq },
          );
          if (
            recent.fromSeq !== step.seq ||
            recent.steps.length !== 1 ||
            recent.steps[0].id !== step.id ||
            recent.steps[0].state !== "waiting"
          )
            throw Error("incremental project status lost the pending step");
          milestones.push("agent-refresh-only-latest-step");
          await rejectedAgentAction(
            "send",
            agentRequest("项目代理只读验证", "inspect"),
          );
          await rejectedAgentAction("bind", { id: req.id, clear: true });
          await rejectedAgentAction("removeProfile", { id: p.id });
          await rejectedAgentAction("applyFile", {
            ...action,
            mid: auto.mid,
            content: "conflicting-edit",
          });
          await rejectedAgentAction("agentApprove", {
            mid: fullAgent.mid,
            step: step.id + 999999,
            allow: true,
          });
          await rejectedAgentAction("agentApprove", {
            mid: auto.mid,
            step: step.id,
            allow: true,
          });
          checkedWrongApproval = true;
        }
        const approveButton = () =>
          [
            ...agentHost.querySelectorAll<HTMLButtonElement>(
              `[data-agent-step="${step.id}"] button`,
            ),
          ].find(
            (element) =>
              element.textContent?.trim() === "允许本次命令" &&
              !element.disabled,
          );
        await wait(
          () => !!approveButton(),
          "agent-command-approval-visible-" + step.id,
        );
        if (approvedCommands === 0) {
          await wait(
            () => !!document.querySelector('.entry [data-activity="waiting"]'),
            "sidebar-chat-waiting",
          );
          agentHost
            .querySelector<HTMLButtonElement>(".projectRunToggle")!
            .click();
          await wait(
            () => !!agentHost.querySelector(".projectDetailsToggle"),
            "agent-approval-expand",
          );
          agentHost
            .querySelector<HTMLButtonElement>(".projectDetailsToggle")!
            .click();
          await wait(
            () =>
              !!agentHost.querySelector(".projectRunSteps .projectRunOutput"),
            "agent-history-details",
          );
          const content = [
            ...agentHost.querySelectorAll(".projectRunOutput"),
          ].map((node) => node.textContent);
          if (
            !content.some(
              (s) =>
                s?.split("\n").includes("demo.rs") &&
                s.split("\n").includes("src/AppSettings.tsx"),
            ) ||
            !content.includes("before") ||
            !agentHost.textContent?.includes("输出会发送给模型")
          )
            throw Error("missing file preview or command disclosure");
        }
        approveButton()!.click();
        await wait(
          () =>
            ["approved", "running", "done", "error"].includes(
              agentHost.querySelector<HTMLElement>(
                `[data-agent-step="${step.id}"]`,
              )?.dataset.state || "",
            ),
          "agent-command-ui-approved-" + step.id,
        );
        if (agentHost.querySelector('[role="alert"]'))
          throw Error("agent approval component error");
        approvedCommands++;
      });
      const uiCommands = completedAgent.steps.filter(
        (step) => step.tool === "run_command",
      );
      if (uiCommands.length !== 2) throw Error("agent command steps missing");
      await wait(
        () =>
          agentHost.querySelector<HTMLElement>(
            `[data-agent-step="${uiCommands[0].id}"]`,
          )?.dataset.state === "error" &&
          agentHost.querySelector<HTMLElement>(
            `[data-agent-step="${uiCommands[1].id}"]`,
          )?.dataset.state === "done",
        "agent-command-result-ui",
      );
      for (const [index, code] of [1, 0].entries()) {
        const commandToggle = agentHost.querySelector<HTMLButtonElement>(
          `[data-agent-step="${uiCommands[index].id}"] .projectStepToggle`,
        )!;
        if (commandToggle.getAttribute("aria-expanded") !== "true")
          commandToggle.click();
        await wait(
          () => commandToggle.getAttribute("aria-expanded") === "true",
          "agent-command-expanded-" + index,
        );
        if (
          !agentHost
            .querySelector(
              `[data-agent-step="${uiCommands[index].id}"] .projectRunCommandStatus`,
            )
            ?.textContent?.includes("退出码 " + code)
        )
          throw Error("missing readable command exit status");
      }
      await wait(
        () =>
          [...agentHost.querySelectorAll("button")].some((element) =>
            element.textContent?.includes("撤销此步文件改动"),
          ),
        "agent-undo-visible",
      );
    } finally {
      agentRoot.unmount();
      agentHost.remove();
    }
    const commandSteps = completedAgent.steps.filter(
      (step) => step.tool === "run_command",
    );
    const agentMessage = (
      await api<Msg[]>("messages", { id: fullAgent.id })
    ).find((message) => message.id === fullAgent.mid);
    if (!agentMessage) throw Error("agent usage message missing");
    if (
      approvedCommands !== 2 ||
      commandSteps.length !== 2 ||
      commandSteps[0].output?.exit_code !== 1 ||
      commandSteps[0].state !== "error" ||
      commandSteps[1].output?.exit_code !== 0 ||
      commandSteps[1].state !== "done" ||
      agentMessage.input !== 15 * 7 ||
      agentMessage.output !== 9 * 7 ||
      completedAgent.steps.filter((step) => step.tool === "write_file")
        .length !== 1 ||
      completedAgent.steps.filter((step) => step.tool === "replace_text")
        .length !== 1 ||
      completedAgent.steps.some(
        (step) => step.id !== commandSteps[0].id && step.state !== "done",
      ) ||
      (await readOnly()).files[0].text !== "agent-fixed"
    )
      throw Error("agent read-write-test-repair loop failed");
    const edits = completedAgent.steps.filter((step) => step.changes.length);
    if (edits.length !== 2 || !edits.every((step) => step.canUndo))
      throw Error("agent missing change receipts");
    await rejectedAgentAction("agentUndo", {
      mid: fullAgent.mid,
      step: edits[0].id,
    });
    for (const step of [...edits].reverse())
      await api("agentUndo", { mid: fullAgent.mid, step: step.id });
    await rejectedAgentAction("agentUndo", {
      mid: fullAgent.mid,
      step: edits[0].id,
    });
    if ((await readOnly()).files[0].text !== "before")
      throw Error("agent reverse undo failed");
    milestones.push("agent-loop-approval-repair-and-undo");

    // One read, 49 writes and a final answer must all fit in one turn.
    const longAgent = await startAgent("项目代理连续写入验证");
    const longRun = await completeAgent(longAgent.mid, async () => {
      throw Error("unexpected approval during long project task");
    });
    const longMessage = (
      await api<Msg[]>("messages", { id: longAgent.id })
    ).find((message) => message.id === longAgent.mid);
    const longEdits = longRun.steps.filter(
      (step) => step.tool === "write_file",
    );
    if (
      longRun.steps.length !== 50 ||
      longRun.steps[0].tool !== "read_file" ||
      longRun.steps.some((step) => step.state !== "done") ||
      longEdits.length !== 49 ||
      !longEdits.every((step) => step.canUndo) ||
      longMessage?.body !== "本轮已写入 49 个版本。" ||
      longMessage.input !== 15 * 51 ||
      longMessage.output !== 9 * 51 ||
      (await readOnly()).files[0].text !== "49"
    )
      throw Error("long project task lost steps, usage or final result");
    milestones.push("agent-51-calls-single-turn");
    const finalStatus = await api<AgentStatus>("agentStatus", {
      mid: longAgent.mid,
      fromSeq: longEdits.at(-1)!.seq,
    });
    if (
      finalStatus.steps.length !== longRun.steps.length ||
      !finalStatus.steps.at(1)?.canUndo
    )
      throw Error("final project status did not refresh all undo receipts");
    milestones.push("agent-refresh-all-on-finish");
    await api("agentUndoAll", {
      mid: longAgent.mid,
      steps: longEdits.map((step) => step.id),
    });
    if ((await readOnly()).files[0].text !== "before")
      throw Error("long project task undo failed");
    milestones.push("agent-undo-49-writes");

    const inspectAgent = await startAgent("项目代理只读验证", "inspect");
    const inspected = await completeAgent(inspectAgent.mid, async () => {
      throw Error("inspect must never request mutation approval");
    });
    if (
      !inspected.steps.some(
        (step) => step.tool === "write_file" && step.state === "error",
      ) ||
      (await readOnly()).files[0].text !== "before"
    )
      throw Error("agent inspect changed source");
    milestones.push("agent-inspect-enforced");

    const deniedAgent = await startAgent("项目代理拒绝验证");
    let deniedCommands = 0;
    const refused = await completeAgent(deniedAgent.mid, async (step) => {
      if (
        step.tool !== "run_command" ||
        !step.input.command?.includes("agent-denied.rs")
      )
        throw Error("unexpected refusal command");
      await api("agentApprove", {
        mid: deniedAgent.mid,
        step: step.id,
        allow: false,
      });
      deniedCommands++;
    });
    if (
      deniedCommands !== 1 ||
      refused.steps.length !== 1 ||
      refused.steps[0].state !== "denied" ||
      (await api<string[]>("scan", { id: "test-project" })).includes(
        "agent-denied.rs",
      ) ||
      (await readOnly()).files[0].text !== "before"
    )
      throw Error("denied agent command was executed");
    await rejectedAgentAction("agentApprove", {
      mid: deniedAgent.mid,
      step: refused.steps[0].id,
      allow: true,
    });
    const pausedAgent = await startAgent("项目代理拒绝验证");
    const pollAgent = async (matches: (status: AgentStatus) => boolean) => {
      for (let i = 0; i < 140; i++) {
        const status = await api<AgentStatus>("agentStatus", {
          mid: pausedAgent.mid,
        });
        if (matches(status)) return status;
        await sleep(40);
      }
      throw Error("agent pause/stop timeout");
    };
    const pending = await pollAgent(
      (status) => status.steps[0]?.state === "waiting",
    );
    const decision = {
      mid: pausedAgent.mid,
      step: pending.steps[0].id,
      allow: true,
    };
    await api("pause", pausedAgent);
    await api("agentApprove", decision);
    await pollAgent((status) => status.steps[0]?.state === "approved");
    await rejectedAgentAction("agentApprove", decision);
    await api("stop", pausedAgent);
    const stoppedAgent = await pollAgent((status) => !status.active);
    if (
      stoppedAgent.steps[0]?.state !== "interrupted" ||
      stoppedAgent.steps[0].canUndo ||
      (await api<string[]>("scan", { id: req.id })).includes("agent-denied.rs")
    )
      throw Error("stopped approval was executed");
    milestones.push("agent-pause-approve-stop");
    await api("savePref", { id: "approval", value: "ask" });
    milestones.push("agent-command-denial-enforced");
    const { matchingSources } = await import("./tools");
    if (
      matchingSources(["src/lib.rs", "src/main.rs"], "修改 lib.rs").join() !==
      "src/lib.rs"
    )
      throw Error("manual source name matching");
    for (const body of ["帮我做个6页PPT", "将结果保存为 Excel"]) {
      const turn = await prepare({ ...empty(), body }, p, [p]);
      if (
        !turn?.payload.autoProject ||
        turn.payload.workflow != null ||
        turn.payload.body !== body
      )
        throw Error("office request was classified locally");
    }
    const [{ default: Zip }, mod] = await Promise.all([
      import("jszip"),
      import("./export"),
    ]);
    const docx = await Zip.loadAsync(await mod.encode(sample, "docx"));
    if (!docx.file("word/document.xml")) throw Error("invalid archive");
    milestones.push("intent-office");
    button("定时任务")!.click();
    await sleep(180);
    button("新建计划")!.click();
    await wait(() => !!button("保存并启用"), "schedule-editor");
    const planField = (label: string) =>
      [...document.querySelectorAll("[role=dialog] form label")]
        .find(
          (node) =>
            [...node.childNodes]
              .filter((child) => child.nodeType === Node.TEXT_NODE)
              .map((child) => child.textContent?.trim())
              .join("") === label,
        )!
        .querySelector<
          HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
        >("input, textarea, select")!;
    const planToggle = () => planField("启用定时运行") as HTMLInputElement;
    const pausedPlanName = "暂停保存冒烟";
    const planCard = () =>
      [...document.querySelectorAll<HTMLButtonElement>(".page .taskbody")].find(
        (node) => node.querySelector("b")?.textContent === pausedPlanName,
      );
    if (!planToggle().checked)
      throw Error("new plan should initially be enabled");
    set(planField("任务名称") as HTMLInputElement, pausedPlanName);
    await sleep(70);
    set(planField("任务要求") as HTMLTextAreaElement, "暂停期间不要执行");
    await sleep(70);
    const planProfile = planField("模型连接") as HTMLSelectElement;
    planProfile.value = p.id;
    planProfile.dispatchEvent(new Event("change", { bubbles: true }));
    await sleep(70);
    const earlier = new Date(Date.now() - 3600000);
    const earlierLocal = new Date(
      +earlier - earlier.getTimezoneOffset() * 60000,
    )
      .toISOString()
      .slice(0, 16);
    const earlierAt = +new Date(earlierLocal);
    set(planField("首次执行") as HTMLInputElement, earlierLocal);
    await sleep(70);
    planToggle().click();
    await wait(
      () => !planToggle().checked && !!button("保存为暂停"),
      "schedule-disable-in-editor",
    );
    button("保存为暂停")!.click();
    await wait(
      () => !document.querySelector("[role=dialog]") && !!planCard(),
      "schedule-create-paused",
    );
    const pausedPlan = (await api<Meta>("overview")).jobs.find(
      (j) => j.name === pausedPlanName,
    )!;
    if (!pausedPlan || pausedPlan.enabled || pausedPlan.at !== earlierAt)
      throw Error("paused plan did not preserve its time and state");
    planCard()!.click();
    await wait(
      () => !!button("保存为暂停") && !planToggle().checked,
      "schedule-paused-editor-restores-state",
    );
    set(planField("任务要求") as HTMLTextAreaElement, "编辑后仍保持暂停");
    await sleep(70);
    button("保存为暂停")!.click();
    await wait(
      () =>
        !document.querySelector("[role=dialog]") &&
        !!planCard()?.textContent?.includes("编辑后仍保持暂停"),
      "schedule-edit-keeps-paused",
    );
    const savedPlan = (await api<Meta>("overview")).jobs.find(
      (j) => j.id === pausedPlan.id,
    )!;
    if (
      savedPlan.enabled ||
      savedPlan.at !== earlierAt ||
      savedPlan.prompt !== "编辑后仍保持暂停"
    )
      throw Error("editing a paused plan changed its execution state");
    planCard()!.click();
    await wait(() => !!button("保存为暂停"), "schedule-reopen-for-enable");
    planToggle().click();
    await wait(
      () => planToggle().checked && !!button("保存并启用"),
      "schedule-enable-in-editor",
    );
    button("保存并启用")!.click();
    await wait(
      () =>
        !document.querySelector("[role=dialog]") &&
        !!planCard()?.textContent?.includes("已启用"),
      "schedule-save-enabled",
    );
    const enabledPlan = (await api<Meta>("overview")).jobs.find(
      (j) => j.id === pausedPlan.id,
    )!;
    if (
      !enabledPlan.enabled ||
      enabledPlan.at <= Date.now() ||
      (await api<unknown[]>("runs", { id: pausedPlan.id })).length
    )
      throw Error("enabled recurring plan replayed an elapsed occurrence");
    await api("deleteJob", { id: pausedPlan.id });
    button("工作台")!.click();
    await sleep(180);
    const sidebar = (name: string) =>
      [
        ...document.querySelectorAll<HTMLButtonElement>(".sidelist button"),
      ].find((b) => b.textContent?.trim() === name);
    const projectButton = sidebar("项目一");
    if (!projectButton) throw Error("project hidden");
    const projectEntry = (name: string) =>
      [
        ...document.querySelectorAll<HTMLButtonElement>(
          '[data-folder-chats="test-project"] button',
        ),
      ].find((b) => b.textContent?.trim() === name);
    if (projectButton.getAttribute("aria-expanded") !== "true")
      projectButton.click();
    await wait(
      () =>
        !!projectEntry("项目代理完整验证") && !!projectEntry("查看全部会话"),
      "sidebar-group",
    );
    projectEntry("查看全部会话")!.click();
    await wait(
      () => !!projectEntry("核对项目上下文") && !!projectEntry("收起会话"),
      "sidebar-all-chats",
    );
    const search = document.querySelector<HTMLInputElement>(".finder input")!;
    set(search, "组一");
    await wait(
      () =>
        !!sidebar(c.title) && !sidebar("项目一") && !sidebar("核对项目上下文"),
      "sidebar-search",
    );
    set(search, "");
    await wait(
      () =>
        !!sidebar("项目一") &&
        !!projectEntry("项目代理完整验证") &&
        !!projectEntry("查看全部会话"),
      "sidebar-restore",
    );
    await sleep(220);
    button("任务中心")!.click();
    await wait(() => !!button("启用计划"), "latest-run-control");
    const tasksSearch = document.querySelector<HTMLInputElement>(
      'input[placeholder="搜索任务、模型或文件名"]',
    )!;
    set(tasksSearch, "test.docx");
    await wait(
      () =>
        !!button("重置筛选") &&
        document.querySelectorAll(".page > .task").length === 1 &&
        !!button("启用计划"),
      "task-file-search",
    );
    button("重置筛选")!.click();
    await wait(
      () => document.querySelectorAll(".page > .task").length > 2,
      "task-filter-reset",
    );
    button("工作台")!.click();
    await sleep(180);
    if (document.body.scrollWidth > innerWidth) throw Error("layout overflow");

    const { checkModelDecisions } = await import("./smoke-decisions");
    await checkModelDecisions(p.id, { wait, button, send, escape });
    const cancel = await api<{ id: string; mid: number }>("runJob", {
      id: job.id,
    });
    await wait(() => deliverySignal("ready"), "scheduled-cancel-ready");
    let stale = false;
    try {
      await api("stop", { id: cancel.id, mid: run.mid });
    } catch {
      stale = true;
    }
    if (!stale) throw Error("accepted stop from old run");
    await api("stop", { id: cancel.id, mid: cancel.mid });
    for (let i = 0; i < 60; i++) {
      const [current] = await api<Msg[]>("result", { mid: cancel.mid });
      if (current.state === "stopped") break;
      if (current.state !== "running" || i === 59)
        throw Error("scheduled stop " + current.state);
      await sleep(50);
    }
    if (
      (await api<Meta>("overview")).jobs.find((j) => j.id === job.id)
        ?.enabled !== 0
    )
      throw Error("paused job reactivated");
    milestones.push("run-specific-cancel");
    await checkLongChat(p.id);
  } catch (e) {
    await report("error " + String(e));
    await sleep(750);
  } finally {
    if (!previewReady) await api("testExit");
  }
  async function checkLongChat(profile: string) {
    await api("seedLong", { profile });
    await wait(() => !!button("性能测试长会话"), "seed-400");
    const t = performance.now();
    button("性能测试长会话")!.click();
    await wait(() => document.body.innerText.includes("第400条"), "long-last");
    milestones.push("open-ms-" + Math.round(performance.now() - t));
    await sleep(540);
    if (document.querySelectorAll("article").length > 14)
      throw Error("virtualization disabled");
    const messagePanel = () =>
      document.querySelector<HTMLElement>(
        ".messages [data-virtuoso-scroller]",
      )!;
    const bottomDistance = () => {
      const view = messagePanel();
      return view.scrollHeight - view.clientHeight - view.scrollTop;
    };
    const checkBottom = (name: string) => {
      const articles = messagePanel().querySelectorAll("article");
      const last = articles[articles.length - 1];
      const distance = bottomDistance();
      const gap =
        document.querySelector(".composeWrap")!.getBoundingClientRect().top -
        last.getBoundingClientRect().bottom;
      if (
        Math.abs(distance) > 2 ||
        gap < 15 ||
        document.querySelector(".messages .latest")
      )
        throw Error(
          name +
            " distance=" +
            distance +
            " gap=" +
            gap +
            " latest=" +
            !!document.querySelector(".messages .latest"),
        );
      milestones.push(name);
    };
    checkBottom("long-chat-initial-bottom");
    const latestButton = () =>
      document.querySelector<HTMLButtonElement>(".messages .latest");
    for (let i = 1; i <= 2; i++) {
      document.querySelector<HTMLButtonElement>(".chatSummaryTrigger")!.click();
      await sleep(320);
      checkBottom("long-chat-sidebar-" + i);
    }
    const prompt = document.querySelector<HTMLTextAreaElement>("#prompt")!;
    set(prompt, "多行输入\n".repeat(10));
    await sleep(240);
    checkBottom("long-chat-composer-resized");
    const scrollUp = (distance: number) => {
      const view = messagePanel();
      // An untrusted wheel event reports intent but does not scroll WebKit.
      view.dispatchEvent(new WheelEvent("wheel", { deltaY: -distance }));
      view.scrollTop -= distance;
    };
    // Queue a bottom alignment, then scroll before WebKit delivers the
    // corresponding scroll event. The next frame must respect the new top.
    const panel = messagePanel();
    const defer = (event: Event) => event.stopImmediatePropagation();
    panel.addEventListener("scroll", defer, true);
    try {
      set(prompt, prompt.value + "继续输入");
      scrollUp(180);
      await new Promise(requestAnimationFrame);
    } finally {
      panel.removeEventListener("scroll", defer, true);
      panel.dispatchEvent(new Event("scroll"));
    }
    await wait(
      () => !!latestButton() && bottomDistance() >= 175,
      "long-chat-browse-earlier",
    );
    await send("长会话滚动验证");
    await wait(
      () =>
        messagePanel().querySelector(".bot .plain")?.textContent ===
        "正在思考…",
      "long-chat-pending",
    );
    await sleep(200);
    checkBottom("long-chat-thinking-visible");
    const streaming = () =>
      messagePanel().querySelector(".bot .plain")?.textContent || "";
    await wait(
      () => streaming().includes("滚动测试第2段"),
      "long-chat-growing",
    );
    await sleep(180);
    checkBottom("long-chat-follows-stream");
    scrollUp(160);
    await wait(() => !!latestButton(), "long-chat-stream-detached");
    await wait(
      () => streaming().includes("滚动测试第4段"),
      "long-chat-stream-continues",
    );
    if (!latestButton() || bottomDistance() < 150)
      throw Error("stream pulled the reader away from older content");
    latestButton()!.click();
    await sleep(170);
    checkBottom("long-chat-return-to-latest");
    await wait(
      () =>
        !!messagePanel()
          .querySelector(".md strong")
          ?.textContent?.includes("滚动验证完成"),
      "long-chat-finished",
    );
    await sleep(260);
    checkBottom("long-chat-final-markdown");
    // Late virtual-list spacer measurements can arrive after both Markdown
    // and the scroller dimensions have settled. No synthetic scroll event.
    const list = messagePanel().querySelector<HTMLElement>(
      '[data-testid="virtuoso-item-list"]',
    )!;
    const lateLayout = (side: "paddingTop" | "paddingBottom") => {
      const previous = list.style[side];
      const adjusted = parseFloat(getComputedStyle(list)[side]) + 28 + "px";
      list.style[side] = adjusted;
      return () => {
        if (list.style[side] === adjusted) list.style[side] = previous;
      };
    };
    for (const side of ["paddingTop", "paddingBottom"] as const) {
      const restore = lateLayout(side);
      await sleep(240);
      checkBottom("long-chat-late-measurement-" + side);
      restore();
      await sleep(160);
    }
    scrollUp(160);
    await wait(() => !!latestButton(), "long-chat-late-detach");
    const readingTop = messagePanel().scrollTop;
    const restore = lateLayout("paddingBottom");
    await sleep(240);
    if (!latestButton() || Math.abs(messagePanel().scrollTop - readingTop) > 2)
      throw Error("late list resize moved a detached reader");
    restore();
    latestButton()!.click();
    await sleep(200);
    checkBottom("long-chat-late-reader-back");
    await checkFind();
    await sleep(260);
    checkBottom("long-chat-search-return");
    await report("long");
    await sleep(3000);
    const more = button("加载更早的消息");
    if (!more) throw Error("no previous page");
    more.click();
    await sleep(350);
    await report("ok");
    await sleep(2500);
  }
}
