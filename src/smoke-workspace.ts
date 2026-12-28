import { api, picture, type Chat, type Msg } from "./core";

type Controls = {
  wait: (
    check: () => boolean | Promise<boolean>,
    point: string,
  ) => Promise<void>;
  button: (text: string) => HTMLButtonElement | undefined;
  set: (node: HTMLInputElement | HTMLTextAreaElement, text: string) => void;
  changeSelect: (node: HTMLSelectElement, value: string) => void;
  escape: () => void;
};

// Exercise real Tauri child views and chat persistence against the local mock.
export async function checkWorkspace(
  previewMode: "browser-links" | "browser-pane",
  { wait, button, set, changeSelect, escape }: Controls,
) {
  const home = location.href;
  const base = "http://127.0.0.1:42971";
  const first = base + "/browser-check?case=review-only";
  const target = base + "/browser-check?case=manual#below";
  const checkSession = async (shared: boolean, point: string) => {
    if (!navigator.userAgent.includes("Windows")) return;
    await wait(async () => {
      const { status } = await api<{ status: number }>("testProxy", {
        mode: "direct",
        endpoint: base + "/browser-session",
      });
      if (status === 409) return false;
      if (status !== (shared ? 200 : 204))
        throw Error(point + " session mismatch, probe returned " + status);
      return true;
    }, point);
  };
  const profile = await api<string>("saveProfile", {
    name: "本地网页测试",
    url: base + "/v1",
    protocol: "chat",
    model: "offline-test",
  });
  const alternate = await api<string>("saveProfile", {
    name: "草稿连接",
    url: base + "/alternate/v1",
    protocol: "chat",
    model: "draft-test",
  });
  const title = "聊天链接验证";
  await api("send", { profile, body: title + "\n" + first });
  await wait(() => !!button(title), "browser-chat");
  button(title)!.click();
  const link = (role: string) =>
    document.querySelector<HTMLElement>(`article.${role} .url.textlink`);
  const loaded = (url: string) =>
    !document.querySelector(".browserError") &&
    document.querySelector<HTMLInputElement>(
      '.browserPane[aria-busy="false"] input[aria-label="网页地址"]',
    )?.value === url;
  const click = (name: string) => {
    const control = document.querySelector<HTMLButtonElement>(
      `.browserPane button[aria-label="${name}"]`,
    );
    if (!control || control.disabled) throw Error("missing control " + name);
    control.click();
  };
  await wait(() => !!link("bot") && !!link("user"), "browser-links");
  const key = (key: string, flags: KeyboardEventInit = {}) =>
    (document.activeElement ?? document.body).dispatchEvent(
      new KeyboardEvent("keydown", {
        key,
        bubbles: true,
        cancelable: true,
        ...flags,
      }),
    );
  const shortcut = (name: string) => key(name, { metaKey: true });
  const prompt = () => document.querySelector<HTMLTextAreaElement>("#prompt")!;
  const menu = () =>
    document.querySelector<HTMLInputElement>(".commandMenu input");
  const address = () =>
    document.querySelector<HTMLInputElement>(".shell .browserToolbar input")!;
  const top = (name: string) =>
    document.querySelector<HTMLButtonElement>(`.top button[title="${name}"]`);
  prompt().focus();
  key("ArrowUp");
  await wait(() => prompt().value === title + "\n" + first, "prompt-recall");
  set(prompt(), "/");
  await wait(
    () => !!document.querySelector('#slash-0[aria-selected="true"]'),
    "slash-open",
  );
  key("ArrowDown");
  await wait(
    () => !!document.querySelector('#slash-1[aria-selected="true"]'),
    "slash-next",
  );
  key("Enter", { isComposing: true });
  key("Escape");
  await wait(
    () => !document.querySelector("#slash-list") && prompt().value === "/",
    "slash-dismiss",
  );
  set(prompt(), "/联网");
  await wait(() => !!document.querySelector("#slash-list"), "slash-filter");
  key("Tab");
  const cancelTool = () =>
    document.querySelector<HTMLButtonElement>(
      '.composerScope button[title="取消工具"]',
    );
  await wait(() => !!cancelTool() && !prompt().value, "slash-choose");
  cancelTool()!.click();
  await wait(() => !cancelTool(), "slash-reset");
  set(prompt(), "保留这份草稿");
  const paste = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(paste, "clipboardData", {
    value: {
      files: [new File(["hello"], "example.txt", { type: "text/plain" })],
    },
  });
  prompt().dispatchEvent(paste);
  key("Enter");
  await wait(
    () => !!button("example.txt") && !document.querySelector(".readingFiles"),
    "attachment-ready",
  );
  button("example.txt")!.click();
  await wait(() => !button("example.txt"), "attachment-removed");
  shortcut("n");
  await wait(() => !!document.querySelector(".newChat #prompt"), "new-chat");
  const connection = () =>
    document.querySelector<HTMLSelectElement>('select[aria-label="选择连接"]')!;
  changeSelect(connection(), alternate);
  set(prompt(), "尚未发送的内容");
  await wait(
    () =>
      connection()?.value === alternate && prompt().value === "尚未发送的内容",
    "draft-connection",
  );
  shortcut("k");
  await wait(
    () => !!menu() && document.activeElement === menu(),
    "command-menu",
  );
  set(menu()!, "review-only");
  const selected = () =>
    document.querySelector('.commandMenu [aria-selected="true"]')?.textContent;
  await wait(() => !!selected()?.includes(title), "command-search-content");
  set(menu()!, "此词应无结果");
  await wait(() => !selected(), "command-clear-stale");
  set(menu()!, title);
  await wait(() => !!selected()?.includes(title), "command-search-title");
  key("Enter");
  await wait(
    () =>
      !menu() &&
      !!link("user") &&
      prompt().value === "保留这份草稿" &&
      !button("example.txt"),
    "command-restore-draft",
  );
  if (connection().value !== profile)
    throw Error("chat adopted draft connection");
  shortcut("n");
  await wait(
    () =>
      connection()?.value === alternate && prompt().value === "尚未发送的内容",
    "restore-draft-connection",
  );
  button(title)!.click();
  await wait(
    () => !!link("bot") && connection().value === profile,
    "restore-chat-connection",
  );
  shortcut(",");
  await wait(
    () => !!document.querySelector(".appSettings"),
    "shortcut-settings",
  );
  shortcut("n");
  escape();
  await wait(
    () => !document.querySelector(".appSettings") && !!link("bot"),
    "modal-blocks-new-chat",
  );
  key("P", { ctrlKey: true, shiftKey: true });
  await wait(() => !!menu(), "command-menu-alias");
  set(menu()!, "browser");
  await wait(() => !!selected()?.includes("浏览器"), "command-filter");
  key("Enter");
  await wait(
    () =>
      !!document.querySelector(".browserEmpty") &&
      document.activeElement === address(),
    "command-browser",
  );
  if (document.querySelector('.browserToolbar [aria-label="关闭浏览器"]'))
    throw Error("browser toolbar should not have a close button");
  click("关闭标签页");
  await wait(
    () => !document.querySelector(".browserPane"),
    "empty-browser-close",
  );
  link("user")!.click();
  await wait(() => loaded(first), "browser-open-plain");
  await wait(
    () =>
      document
        .querySelector('.browserTab[data-active="true"] button')
        ?.textContent?.trim() === "浏览器本地交互验证",
    "browser-title",
  );
  if (previewMode === "browser-pane") {
    return;
  }
  const pane = document.querySelector<HTMLElement>(".browserPane")!;
  const toolbar = pane.querySelector<HTMLElement>(".browserToolbar")!;
  const aligned = async () => {
    const [x, y, width, height, hostHeight] =
      await api<number[]>("testBrowserBounds");
    const box = pane.querySelector(".browserViewport")!.getBoundingClientRect();
    // WKWebView's physical frame may include the native title bar.
    const actual = [x, hostHeight - y - height, width, height];
    return [box.left, innerHeight - box.bottom, box.width, box.height].every(
      (value, i) => Math.abs(value * devicePixelRatio - actual[i]) <= 2,
    );
  };
  await wait(aligned, "browser-native-alignment");
  shortcut("l");
  await wait(
    () =>
      document.activeElement === address() &&
      address().selectionEnd === first.length,
    "address-focus",
  );
  set(address(), "未提交");
  key("Escape");
  await wait(() => address().value === first, "address-escape");
  if (innerWidth <= 1079) {
    if (
      !top("展开侧栏") ||
      !top("搜索与命令") ||
      !top("设置") ||
      !top("新建对话")
    )
      throw Error("compact layout lost navigation");
    top("展开侧栏")!.click();
  } else click("收起浏览器");
  await wait(
    () =>
      !!top("恢复浏览器") && pane.hidden && !!document.querySelector(".side"),
    "browser-collapse",
  );
  top("恢复浏览器")!.click();
  await wait(() => !pane.hidden && loaded(first), "browser-resume");
  shortcut("k");
  await wait(
    () => !!menu() && document.activeElement === menu(),
    "command-with-browser",
  );
  escape();
  await wait(() => !menu() && loaded(first), "command-dismiss");
  await wait(aligned, "browser-resume-alignment");
  const mainHeader = document.querySelector<HTMLElement>("main .top")!;
  if (
    pane.getBoundingClientRect().left < 350 ||
    mainHeader.scrollWidth > mainHeader.clientWidth + 1 ||
    toolbar.scrollWidth > toolbar.clientWidth + 1
  )
    throw Error("browser obscures chat or clips controls");
  click("放大浏览器");
  await wait(() => pane.clientWidth >= innerWidth - 1, "browser-expand");
  await wait(aligned, "browser-native-expand");
  escape();
  await wait(() => pane.clientWidth < innerWidth - 350, "browser-restore");
  await wait(aligned, "browser-native-restore");
  link("bot")!.click();
  await wait(() => loaded(target), "browser-markdown-redirect");
  await checkSession(true, "browser-manual-session-shared");
  if (
    location.href !== home ||
    document.querySelector(".appConfirm") ||
    document.querySelectorAll(".browserPane").length !== 1 ||
    (await api<string>("testExternalUrl"))
  )
    throw Error("link click left the chat or opened an external browser");
  click("用系统浏览器打开");
  await wait(
    async () => (await api<string>("testExternalUrl")) === target,
    "browser-external-current-page",
  );
  const tabs = () =>
    document.querySelectorAll<HTMLButtonElement>(
      ".shell .browserTab button[aria-pressed]",
    );
  await wait(() => tabs().length === 2, "browser-two-tabs");
  await wait(
    () =>
      [...tabs()].every(
        (tab) => !/review-only|manual/.test(tab.textContent || ""),
      ),
    "browser-caption-no-query-values",
  );
  const external = toolbar.querySelector<HTMLButtonElement>(
    'button[aria-label="用系统浏览器打开"]',
  )!;
  if (external.textContent?.trim() || external.title !== "用系统浏览器打开")
    throw Error(
      "external action should keep its tooltip without taking up address space",
    );
  shortcut("t");
  await wait(
    () =>
      tabs().length === 3 &&
      !address().value &&
      document.activeElement === address(),
    "browser-new-tab",
  );
  if (!external.disabled) throw Error("blank tabs cannot open externally");
  if (navigator.platform.startsWith("Win")) {
    const chromeButton = toolbar.querySelector<HTMLButtonElement>(
      'button[aria-label="用已登录的 Chrome 打开"]',
    );
    if (!chromeButton?.disabled)
      throw Error("Chrome should be disabled on an empty tab");
    set(address(), "https://stitch.google.com/projects/123");
    await wait(
      () => !!pane.querySelector(".browserStitch") && !chromeButton.disabled,
      "browser-chrome-stitch-shortcut",
    );
    set(address(), first);
    await wait(
      () => !pane.querySelector(".browserStitch") && !chromeButton.disabled,
      "browser-chrome-plain-url",
    );
    chromeButton.click();
    await wait(
      async () =>
        (await api<string>("testChromeUrl")) === first &&
        !address().value &&
        tabs().length === 3,
      "browser-chrome-from-address",
    );
    if ((await api<string>("testExternalUrl")) !== target)
      throw Error("Chrome request replaced the default browser");
  }
  document
    .querySelector<HTMLButtonElement>(
      '.browserTab[data-active="true"] [aria-label="关闭标签页"]',
    )!
    .click();
  await wait(
    () => tabs().length === 2 && loaded(target),
    "browser-return-from-empty",
  );
  tabs()[0].click();
  await wait(() => loaded(first), "browser-switch-first");
  click("用系统浏览器打开");
  await wait(
    async () => (await api<string>("testExternalUrl")) === first,
    "browser-first-native-url",
  );
  tabs()[1].click();
  await wait(() => loaded(target), "browser-switch-second");
  click("关闭标签页");
  await wait(
    () => tabs().length === 1 && loaded(target),
    "browser-close-background-tab",
  );
  const navigate = async (url: string) => {
    address().focus();
    set(address(), url);
    await wait(
      () => address().hasAttribute("data-escape-editing"),
      "browser-address-edit",
    );
    address().form!.requestSubmit();
    await wait(
      () => loaded(url) && !address().hasAttribute("data-escape-editing"),
      "browser-address-navigation",
    );
  };
  await navigate(first);
  click("后退");
  await wait(() => loaded(target), "browser-back");
  click("前进");
  await wait(() => loaded(first) && tabs().length === 1, "browser-forward");
  click("关闭标签页");
  await wait(() => !document.querySelector(".browserPane"), "browser-close");
  await wait(async () => {
    const dock = await api<{ windows: number; manual: number }>(
      "testNativeBrowserDock",
    );
    return dock.windows === 1 && dock.manual === 0;
  }, "browser-close-native");
  link("bot")!.click();
  await wait(() => loaded(target), "browser-reopen");
  await checkSession(false, "browser-session-reset-on-close");
  link("user")!.click();
  await wait(
    () => loaded(first) && tabs().length === 2,
    "browser-before-document",
  );
  link("user")!.click();
  await wait(() => loaded(first) && tabs().length === 2, "browser-reuse-link");
  await navigate(target);
  await navigate(first);
  button("查看与导出")!.click();
  const previewLink = () =>
    document.querySelector<HTMLButtonElement>(".dialog .preview .url.textlink");
  await wait(() => !!previewLink(), "browser-document");
  previewLink()!.click();
  const previewAddress = () =>
    document.querySelector<HTMLInputElement>(
      '.browserDialog[aria-modal="true"] .browserPane[aria-busy="false"] input',
    );
  await wait(
    () => previewAddress()?.value === target && address().value === first,
    "browser-document-open",
  );
  await checkSession(false, "browser-document-session-isolated");
  previewAddress()!.focus();
  set(previewAddress()!, "编辑中");
  await wait(
    () => previewAddress()?.hasAttribute("data-escape-editing") === true,
    "document-edit",
  );
  key("Escape");
  await wait(() => previewAddress()?.value === target, "document-escape");
  escape();
  await wait(
    () => !!previewLink() && !previewLink()!.closest("[inert]"),
    "browser-document-return",
  );
  escape();
  await wait(() => !previewLink() && loaded(first), "main-browser-preserved");
  click("后退");
  await wait(() => loaded(target), "main-browser-history-preserved");
  const reopened = document.querySelector<HTMLElement>(".shell .browserPane")!;
  const source = Number(reopened.dataset.tabId);
  const pages = [first + "#one", first + "#two"];
  const popups = () =>
    api<number>("browserPane", {
      mode: "testNewTabs",
      tabId: source,
      modal: false,
      urls: pages,
    });
  const count = tabs().length;
  const height =
    reopened.querySelector<HTMLElement>(".browserToolbar")!.offsetHeight;
  if (height !== 42) throw Error("unexpected toolbar height: " + height);
  if ((await popups()) !== 2)
    throw Error("missing active popup source: " + source);
  await wait(
    () => tabs().length === count + 2 && loaded(pages[1]),
    "two-popups-from-active-page",
  );
  if ((await popups()) !== 0) throw Error("hidden webview opened a popup");
  tabs()[count].click();
  await wait(() => loaded(pages[0]), "first-popup-preserved");
  for (let remaining = tabs().length; remaining > 1; remaining--) {
    click("关闭标签页");
    await wait(
      () => tabs().length === remaining - 1,
      `browser-close-to-${remaining - 1}-tabs`,
    );
  }
  click("关闭标签页");
  await wait(() => !document.querySelector(".browserPane"), "browser-done");
}

// Each natural input has the same scope. The local model decides whether
// this turn needs inspection, edits or only a direct answer.
export async function checkProjectImages({
  wait,
  button,
  set,
}: Pick<Controls, "wait" | "button" | "set">) {
  const folder = "test-project";
  const profile = await api<string>("saveProfile", {
    name: "项目图片测试",
    url: "http://127.0.0.1:42971/v1",
    protocol: "chat",
    model: "project-screens",
  });
  await api("savePref", { id: "approval", value: "fullAccess" });
  await api("folder", {
    id: folder,
    kind: "project",
    name: "截图测试项目",
    docs: [],
  });
  await api("seedCode");
  const title = "本地截图测试";
  const { id } = await api<{ id: string }>("send", {
    profile,
    folder,
    body: title,
  });
  const messages = () => api<Msg[]>("messages", { id });
  const prompt = () => document.querySelector<HTMLTextAreaElement>("#prompt")!;
  const mode = () =>
    document.querySelector<HTMLElement>(".projectAudience")?.dataset.taskMode;
  const send = () =>
    document.querySelector<HTMLButtonElement>("#send")!.click();
  const panel = () =>
    document.querySelector<HTMLElement>(".messages [data-virtuoso-scroller]")!;
  const latest = () =>
    document.querySelector<HTMLButtonElement>(".messages .latest");
  const atBottom = () => {
    const view = panel();
    return (
      Math.abs(view.scrollHeight - view.clientHeight - view.scrollTop) <= 3 &&
      !latest()
    );
  };
  async function completed(point: string, length: number, answer: string) {
    let checks = 0;
    await wait(async () => {
      const rows = await messages();
      const last = rows.at(-1)!;
      if (rows.length < length || last.state === "running") return false;
      if (last.state !== "done" || !last.body.includes(answer))
        throw Error(
          point +
            ": unexpected result: " +
            (last.notice || last.body).slice(0, 140),
        );
      if (++checks === 40) {
        const view = panel();
        throw Error(
          point +
            ": saved reply not rendered " +
            JSON.stringify({
              top: view.scrollTop,
              height: view.clientHeight,
              content: view.scrollHeight,
              detached: !!latest(),
            }),
        );
      }
      return (
        document.querySelector("main")?.textContent?.includes(answer) ?? false
      );
    }, point);
    return (await messages()).at(-1)!;
  }
  await wait(() => !!button("截图测试项目"), "project-created");
  const buildRequest = "帮我重新打包";
  set(prompt(), buildRequest);
  const destination = () =>
    document.querySelector<HTMLButtonElement>(
      '[data-suggest-action="project"]',
    );
  await wait(
    () =>
      prompt().value === buildRequest &&
      !!document.querySelector("#send:enabled"),
    "project-unbound-input",
  );
  if (mode() || destination() || document.querySelector(".projectDestination"))
    throw Error("project offered before a model response");
  send();
  await wait(
    () => !!destination()?.textContent?.includes("截图测试项目"),
    "project-offer-in-ordinary-chat",
  );
  const source = (await api<Chat[]>("chats", { q: buildRequest })).find(
    (c) => c.title === buildRequest && !c.folder,
  );
  if (!source) throw Error("missing ordinary source chat");
  const sourceMessages = () => api<Msg[]>("messages", { id: source.id });
  const suggestion = (await sourceMessages()).at(-1)!;
  if (
    suggestion.tool !== "suggest:project" ||
    suggestion.projectMode ||
    (await api<unknown>("agentStatus", { mid: suggestion.id })) != null
  )
    throw Error("unbound request started local project work");
  destination()!.click();
  await wait(
    () =>
      mode() === "auto" && prompt().value === buildRequest && !destination(),
    "project-draft-transferred",
  );
  await wait(() => !!button(buildRequest), "project-source-chat-visible");
  button(buildRequest)!.click();
  await wait(
    () => !!destination() && !prompt().value && !mode(),
    "project-source-suggestion-preserved",
  );
  if ((await sourceMessages()).length !== 2 || (await messages()).length !== 2)
    throw Error(
      "bringing a request into a project sent it without confirmation",
    );
  const parent = button("截图测试项目")!;
  if (parent.getAttribute("aria-expanded") !== "true") parent.click();
  await wait(() => !!button(title), "project-chat-ready");
  button(title)!.click();
  await completed("project-open", 2, "准备就绪");
  set(prompt(), "理论上为什么两个地址只打开了浏览器一个tab");
  await wait(() => mode() === "auto", "question-auto");
  send();
  const inspected = await completed("project-inspected", 4, "已核对标签页问题");
  if (inspected.tool !== "agent" || inspected.projectMode !== "inspect")
    throw Error("model did not select read-only project inspection");

  // Two large local PNG fixtures exceed the normal text budget.
  const png = await (await fetch("/logo.png")).blob();
  if (png.size < 120000) throw Error("fixture image too small");
  async function pasteImages() {
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    const files = ["图一.png", "图二.png"].map(
      (name) => new File([png], name, { type: "image/png" }),
    );
    Object.defineProperty(paste, "clipboardData", { value: { files } });
    prompt().dispatchEvent(paste);
    await wait(
      () => document.querySelectorAll(".attached img").length === 2,
      "two-images-loaded",
    );
  }
  await pasteImages();
  if (
    !prompt().dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "ArrowUp",
        bubbles: true,
        cancelable: true,
      }),
    )
  )
    throw Error("history replaced an attachment draft");
  set(
    prompt(),
    "这个问题你解决一下，还有就是图片二的这个太占位置了，你优化一下",
  );
  await wait(() => mode() === "auto", "followup-project-auto");
  send();
  const result = await completed(
    "image-project-finished",
    6,
    "两图项目修复完成",
  );
  const run = await api<{ steps: { tool: string; state: string }[] }>(
    "agentStatus",
    { mid: result.id },
  );
  if (
    result.tool !== "agent" ||
    result.projectMode !== "apply" ||
    run.steps.map((s) => s.tool).join() !==
      "read_file,replace_text,read_file" ||
    run.steps.some((s) => s.state !== "done")
  )
    throw Error("missing project operations");
  await wait(
    async () => (await messages())[4].pictures === 2,
    "project-change-verified",
  );
  await wait(atBottom, "project-change-at-bottom");

  await pasteImages();
  set(prompt(), "只描述这两张截图");
  await wait(() => mode() === "auto", "image-only-auto");
  send();
  const plain = await completed("ordinary-images", 8, "已收到图片");
  if (
    plain.tool ||
    plain.projectMode ||
    (await api<unknown>("agentStatus", { mid: plain.id })) != null
  )
    throw Error("ordinary image task used project tools");
  await wait(atBottom, "image-attachments-cleared-at-bottom");
  const imageMessage = () =>
    [...document.querySelectorAll<HTMLElement>("article.user .bubble")].find(
      (bubble) =>
        bubble.querySelector(".plain")?.textContent === "只描述这两张截图",
    );
  await wait(() => {
    const bubble = imageMessage();
    if (!bubble) return false;
    const images = [
      ...bubble.querySelectorAll<HTMLImageElement>(
        ".messagePictures .messageThumb img",
      ),
    ];
    return (
      images.length === 2 &&
      images.every((img) => img.complete && img.naturalWidth > 0) &&
      images.map((img) => img.alt).join(",") === "图一.png,图二.png" &&
      !bubble.querySelector(".chip")
    );
  }, "sent-images-inline-and-ordered");
  const bubble = imageMessage()!;
  const thumbs = bubble.querySelectorAll<HTMLButtonElement>(
    ".messagePictures button.messageThumb",
  );
  const textBox = bubble.querySelector(".plain")!.getBoundingClientRect();
  const thumbBox = thumbs[1].getBoundingClientRect();
  if (
    thumbBox.width <= 0 ||
    thumbBox.height <= 0 ||
    thumbBox.bottom > textBox.top + 1 ||
    Math.abs(thumbBox.right - textBox.right) > 2
  )
    throw Error("sent image thumbnails must align above the user bubble");
  const selectedImage = thumbs[1].querySelector("img")!.src;
  thumbs[1].click();
  await wait(() => {
    const previews = document.querySelectorAll<HTMLImageElement>(
      ".preview .previewImg",
    );
    return (
      previews.length === 1 &&
      previews[0].src === selectedImage &&
      previews[0].complete &&
      previews[0].naturalWidth > 0
    );
  }, "sent-image-click-preview");
  document.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    }),
  );
  await wait(
    () => !document.querySelector(".preview .previewImg"),
    "sent-image-preview-closed",
  );
  await wait(atBottom, "sent-image-preview-scroll-preserved");
  // Removing an attachment tray and wrapping the composer can resize the
  // viewport twice before WebKit delivers the first clamped scroll event.
  await new Promise((resolve) => setTimeout(resolve, 160));
  const view = panel();
  const height = view.clientHeight;
  const before = view.scrollTop;
  const original = view.style.height;
  view.style.height = height + 80 + "px";
  const clamped = view.scrollTop;
  view.style.height = height - 30 + "px";
  if (clamped >= before || view.scrollTop >= before)
    throw Error("the viewport resize did not clamp the scroll position");
  await wait(atBottom, "image-viewport-resize-follows-bottom");
  view.style.height = original;
  await wait(atBottom, "image-viewport-height-restored");
  // Synthetic wheel events don't move the native scroll position.
  panel().dispatchEvent(new WheelEvent("wheel", { deltaY: -120 }));
  panel().scrollTop -= 120;
  await wait(() => !!latest(), "image-scroll-up");
  latest()!.click();
  await wait(atBottom, "image-scroll-return");
  await wait(
    () =>
      [...document.querySelectorAll("article.bot strong")].some(
        (node) => node.textContent === "当前执行状态：",
      ),
    "image-reply-markdown",
  );

  // Walk the real conversation in both directions, including image turns.
  // Recalling a question must not send it or attach the original screenshots.
  const history = await messages();
  const questions = history.filter((m) => m.user === 1).map((m) => m.body);
  const unsent = "这条草稿还没有发送";
  const arrow = (key: string) =>
    prompt().dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
    );
  prompt().focus();
  set(prompt(), unsent);
  await wait(() => prompt().value === unsent, "history-draft-ready");
  prompt().setSelectionRange(unsent.length, unsent.length);
  const recall = async (key: string, expected: string, point: string) => {
    if (arrow(key)) throw Error("history key not handled: " + point);
    await wait(() => prompt().value === expected, point);
    if (document.querySelector(".attached img"))
      throw Error("recalled historical images");
  };
  for (let i = questions.length - 1; i >= 0; i--)
    await recall("ArrowUp", questions[i], "history-older-" + i);
  for (let i = 1; i < questions.length; i++)
    await recall("ArrowDown", questions[i], "history-newer-" + i);
  await recall("ArrowDown", unsent, "history-draft-restored");
  if ((await messages()).length !== history.length)
    throw Error("history navigation sent a request");
  set(prompt(), "");
  await wait(() => !prompt().value, "history-draft-cleared");

  if (button("转为项目任务") || destination())
    throw Error("ordinary image response gained a project action");

  // Even with command access, the model can finish without using any tools.
  // The quoted permission text must not trigger retries or a replacement reply.
  const draft = "只起草一条只读环境下的提示，包含手动打包命令";
  const expected =
    "示例「当前会话只有只读分析能力。请运行 npm run build 完成打包。」";
  set(prompt(), draft);
  await wait(
    () => prompt().value === draft && !!document.querySelector("#send:enabled"),
    "project-command-draft-ready",
  );
  send();
  const reply = await completed("project-command-draft", 10, expected);
  const status = await api<{ steps: unknown[] }>("agentStatus", {
    mid: reply.id,
  });
  if (
    reply.tool !== "agent" ||
    reply.projectMode !== "apply" ||
    reply.body !== expected ||
    status.steps.length !== 0
  )
    throw Error("a valid finish was rewritten or caused an unsolicited action");

  // A second project exists without a local folder. Its conversation must
  // never point at the bound fixture, even when both projects are visible.
  const other = "unbound-project";
  const otherTitle = "未绑定目录的已有会话";
  await api("folder", {
    id: other,
    kind: "project",
    name: "未绑定目录项目",
    docs: [],
  });
  const otherChat = await api<{ id: string }>("send", {
    profile,
    folder: other,
    body: otherTitle,
  });
  await wait(() => !!button("未绑定目录项目"), "unbound-project-ready");
  // Expansion can be restored before the asynchronous chat list arrives.
  const otherFolder = button("未绑定目录项目")!;
  if (otherFolder.getAttribute("aria-expanded") !== "true") otherFolder.click();
  await wait(() => {
    const chat = button(otherTitle);
    if (!chat) return false;
    chat.click();
    return true;
  }, "unbound-project-chat");
  await wait(
    () =>
      !!document.querySelector(".messages")?.textContent?.includes("准备就绪"),
    "unbound-project-open",
  );
  set(prompt(), "帮我打包这些");
  await wait(
    () =>
      prompt().value === "帮我打包这些" &&
      !!document.querySelector("#send:enabled"),
    "unbound-project-no-guess",
  );
  if (destination() || document.querySelector(".projectDestination"))
    throw Error("binding suggested before sending");
  send();
  await wait(
    () => destination()?.textContent === "绑定代码目录",
    "unbound-project-bind-only",
  );
  if (
    document.querySelector(".messages select") ||
    document
      .querySelector(".messages")
      ?.textContent?.includes("截图测试项目") ||
    (await api<Msg[]>("messages", { id: otherChat.id })).at(-1)?.tool !==
      "suggest:project" ||
    prompt().value
  )
    throw Error("project identity lost while preparing to bind a directory");
}

// Recreate an old conversation with two plain continuations followed by an
// orphaned read-only run. Only the final continuation goes through today's UI.
export async function checkInterruptedTask(
  { wait, button, set }: Pick<Controls, "wait" | "button" | "set">,
  manual: boolean,
) {
  const folder = "test-project";
  const profile = await api<string>("saveProfile", {
    name: "本地模拟",
    url: "http://127.0.0.1:42971/v1",
    protocol: "chat",
    model: "project-screens",
  });
  await api("savePref", { id: "approval", value: "fullAccess" });
  await api("folder", {
    id: folder,
    kind: "project",
    name: "继续任务测试",
    docs: [],
  });
  const project = {
    tool: "code",
    agent: true,
    agentProject: folder,
    agentRoot: await api<string>("seedCode"),
    agentApproval: "fullAccess",
  };
  const title = "中断恢复测试";
  const request = "这个问题你解决一下，图片二这里太占位置了，请优化一下";
  const png = await (await fetch("/logo.png")).blob();
  const image = await picture(
    new File([png], "截图.png", { type: "image/png" }),
  );
  let id = "";
  const messages = () => api<Msg[]>("messages", { id });
  const history = [
    { body: title, ...project, codeMode: "apply" },
    { body: request, images: [image, image] },
    { body: "继续" },
    { body: "继续" },
    { body: "继续", ...project, codeMode: "inspect" },
  ];
  for (const [index, turn] of history.entries()) {
    const sent = await api<{ id: string; mid: number }>("send", {
      id,
      profile,
      folder,
      ...turn,
    });
    id = sent.id;
    await wait(async () => {
      const last = (await messages()).at(-1);
      if (last?.state === "running") return false;
      if (last?.state !== "done" || last.id !== sent.mid)
        throw Error("legacy task fixture " + last?.notice);
      return true;
    }, "legacy-turn-" + index);
  }
  await wait(() => !!button("继续任务测试"), "resume-folder");
  const parent = button("继续任务测试")!;
  if (parent.getAttribute("aria-expanded") !== "true") parent.click();
  await wait(() => !!button(title), "resume-chat");
  button(title)!.click();
  await wait(() => !!button("继续修改"), "resume-action");
  const prompt = document.querySelector<HTMLTextAreaElement>("#prompt")!;
  const scope = () => document.querySelector<HTMLElement>(".projectAudience");
  const automatic = () =>
    scope()?.dataset.taskMode === "auto" &&
    !!scope()?.textContent?.includes("自动");
  set(prompt, "继续");
  await wait(automatic, "resume-automatic");
  if (manual) {
    set(prompt, "");
    await wait(() => !prompt.value && automatic(), "resume-clear");
    button("继续修改")!.click();
    await wait(
      () => prompt.value === "继续修改" && automatic(),
      "resume-explicit-project",
    );
    if ((await messages()).length !== history.length * 2)
      throw Error("unsolicited send");
  }
  document.querySelector<HTMLButtonElement>("#send")!.click();
  await wait(async () => {
    const rows = await messages();
    const last = rows.at(-1)!;
    if (rows.length < 12 || last.state === "running") return false;
    if (
      last.tool !== "agent" ||
      last.projectMode !== "apply" ||
      last.body !== "已完成中断的修改并回读验证" ||
      rows.at(-2)?.pictures !== 0
    )
      throw Error("bad continuation " + (last.notice || last.body));
    const status = await api<{ steps: { tool: string; state: string }[] }>(
      "agentStatus",
      { mid: last.id },
    );
    if (
      status.steps.map((s) => s.tool).join() !==
        "read_file,replace_text,read_file" ||
      status.steps.some((s) => s.state !== "done")
    )
      throw Error("missing real file operations");
    const [context] = await api<{ body: string }[]>("codeContext", {
      id,
      mid: last.id,
    });
    if (context.body !== (manual ? "继续修改" : "继续"))
      throw Error("continuation replaced the original user input");
    return true;
  }, "resume-verified-real-edit");
  await wait(
    () =>
      document
        .querySelector("main")!
        .textContent!.includes("已完成中断的修改并回读验证"),
    "resume-visible",
  );
  set(prompt, request);
  const cancel = () =>
    document.querySelector<HTMLButtonElement>('[aria-label="切换为普通对话"]');
  await wait(() => automatic() && !!cancel(), "resume-can-opt-out");
  cancel()!.click();
  await wait(() => !scope(), "resume-opted-out");
  document.querySelector<HTMLButtonElement>("#send")!.click();
  await wait(async () => {
    const rows = await messages();
    const last = rows.at(-1)!;
    if (rows.length < 14 || last.state === "running") return false;
    if (last.state !== "done" || last.tool || last.resumeKind)
      throw Error("explicit ordinary chat was resumable");
    return true;
  }, "resume-opt-out-saved");
}
