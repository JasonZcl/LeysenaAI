import { api, type Meta, type Msg, type Chat, readFile } from "./core";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export async function run() {
  const milestones: string[] = [];
  const report = (point: string) =>
    api("testReport", {
      point,
      milestones,
      frontendMs: Math.round(performance.now()),
      rendered: document.querySelectorAll("article").length,
      overflow: document.body.scrollWidth > innerWidth,
    });
  const wait = async (check: () => boolean, msg: string) => {
    for (let i = 0; i < 160; i++) {
      if (check()) {
        milestones.push(msg);
        return;
      }
      await sleep(50);
    }
    throw Error(
      msg + " timeout " + document.querySelector("[role=alert]")?.textContent,
    );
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
    await wait(() => cleanChat() && !!button("模型中心"), "home");
    await report("home");
    await sleep(3500);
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
    await sleep(130);
    button("取消登录")!.click();
    await wait(
      () => !button("取消登录") && !!centerButton("使用 ChatGPT 登录"),
      "chatgpt-cancel",
    );
    document
      .querySelector<HTMLButtonElement>(
        '[aria-label="模型中心"] [title="关闭"]',
      )!
      .click();
    await wait(cleanChat, "clean-chat-after-cancel");
    if (
      (await api<Meta>("overview")).profiles.length ||
      draftBox.value !== "登录草稿"
    )
      throw Error("cancel changed workspace");
    button("模型中心")!.click();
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
          .querySelector(".toast")
          ?.textContent?.includes("尚未填写 API 密钥"),
      "no-key-no-request",
    );
    document.querySelector<HTMLButtonElement>(".toast")!.click();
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
        '.model select option[value]:not([value="manage"])',
      );
    await wait(connectedChat, "chatgpt-connected");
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
    button("模型中心")!.click();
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
    button("模型中心")!.click();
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
    document.getElementById("send")!.click();
    await wait(
      () => document.body.innerText.includes("会员通道验证成功"),
      "chatgpt-member-reply",
    );
    document.querySelector<HTMLButtonElement>("button.new")!.click();
    await wait(connectedChat, "clean-new-chat");
    button("模型中心")!.click();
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
    await wait(connectedChat, "acp-connection-saved");
    const kimi = (await api<Meta>("overview")).profiles.find(
      (p) => p.access === "kimi",
    )!;
    if (kimi.model !== "kimi-alt" || kimi.protocol !== "acp")
      throw Error("ACP selection");
    const response = await api<{ mid: number }>("send", {
      profile: kimi.id,
      body: "客户端测试",
    });
    if ((await finished(response.mid)).body !== "ACP 模拟回复")
      throw Error("ACP message");
    milestones.push("acp-chat");
    button("模型中心")!.click();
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
    button("模型中心")!.click();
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
    button("保存并使用")!.click();
    await wait(() => !document.querySelector("[role=dialog]"), "saved");
    const p = (await api<Meta>("overview")).profiles.find(
      (x) => x.url === "http://127.0.0.1:42971/v1",
    );
    if (!p || p.url !== "http://127.0.0.1:42971/v1") throw Error("bad profile");
    async function send(prompt: string) {
      set(document.querySelector<HTMLTextAreaElement>("#prompt")!, prompt);
      await sleep(80);
      document.getElementById("send")!.click();
    }
    await send("本地验证");
    await wait(
      () =>
        !!document.querySelector(".bot .md")?.textContent?.includes("模拟回复"),
      "chat-stream",
    );
    const c = (await api<Chat[]>("chats"))[0];
    if (!c) throw Error("chat not saved");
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
    document.getElementById("pause")!.click();
    await wait(
      () => !!document.querySelector('#pause[title="继续接收"]'),
      "paused",
    );
    document.getElementById("pause")!.click();
    await wait(
      () => !!document.querySelector('#pause[title="暂停接收"]'),
      "resumed",
    );
    document.getElementById("send")!.click();
    await wait(
      () => document.body.innerText.includes("已停止生成"),
      "cancelled",
    );
    const rows = await api<Msg[]>("messages", { id: c.id });
    if (rows.length !== 6 || rows[5].state !== "stopped")
      throw Error("bad history");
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
    for (const label of [
      "任务中心",
      "成果库",
      "资料库",
      "定时任务",
      "工作台",
    ]) {
      button(label)!.click();
      await sleep(160);
      if (!document.querySelector("main")) throw Error("page " + label);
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
    const toast = document.querySelector<HTMLElement>('[role="alert"]');
    if (toast?.innerText.includes("已保存并选用 offline-test")) toast.click();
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
    const temporary = await api<string>("bindPlans", { ids: [job.id] });
    let concurrent = false;
    try {
      await api("runJob", { id: job.id });
      concurrent = true;
    } catch {}
    if (concurrent) throw Error("duplicate scheduled run");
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

    button("工具与计价")!.click();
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
      if (label === "余额与会员") {
        const quotas = await api<{ windows: { used: number }[] }>("limits", {
          id: p.id,
        });
        if (quotas?.windows[0]?.used !== 7.5)
          throw Error("missing API headers");
        milestones.push("limits");
        button("粘贴额度")!.click();
        await wait(
          () => !!document.querySelector('[aria-label="官网额度文字"]'),
          "usage-paste",
        );
        set(
          document.querySelector<HTMLTextAreaElement>(
            '[aria-label="官网额度文字"]',
          )!,
          "当前套餐\nChatGPT Plus\n每月 $20\n每周限额 剩余 92%\n可重置次数 0 次",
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
    (document.querySelector('[title="关闭"]') as HTMLButtonElement).click();
    await sleep(150);
    if (document.querySelector("[role=alert]"))
      throw Error(
        "UI alert " + document.querySelector("[role=alert]")?.textContent,
      );
    milestones.push("settings-layout");

    const { scheduleIntent, scheduleDraft } = await import("./schedule");
    const { empty } = await import("./core");
    const draft = scheduleDraft(
      { ...empty(), body: "每隔五分钟生成一次库存简报" },
      p.id,
      c.id,
    );
    if (
      draft.minutes !== 5 ||
      draft.repeat !== "interval" ||
      scheduleIntent("把之前的定时任务绑定到这个会话里") !== "bind"
    )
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
    const project = await api<{ mid: number }>("send", {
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
    await api("seedCode");
    const req = { id: "test-project", paths: ["demo.rs"] };
    type Snapshot = {
      files: { name: string; text: string }[];
      ticket: string;
      reviewId: string;
    };
    const readOnly = () => api<Snapshot>("source", { ...req, readOnly: true });
    if ((await readOnly()).ticket) throw Error("read-only ticket");
    const snapshot = await api<Snapshot>("source", req);
    const { registerReview } = await import("./tools");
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
    const { detect, suggest } = await import("./tools");
    if (
      detect("帮我做个6页PPT", null) !== 4 ||
      detect("将结果保存为 Excel", null) !== 6 ||
      suggest(["src/lib.rs", "src/main.rs"], "修改 lib.rs")[0] !== "src/lib.rs"
    )
      throw Error("intent routing");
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
    (document.querySelector('[title="关闭"]') as HTMLButtonElement).click();
    await sleep(120);
    button("工作台")!.click();
    await sleep(180);
    const sidebar = (name: string) =>
      [
        ...document.querySelectorAll<HTMLButtonElement>(".sidelist button"),
      ].find((b) => b.textContent?.trim() === name);
    const projectButton = sidebar("项目一");
    if (!projectButton) throw Error("project hidden");
    if (!sidebar("核对项目上下文")) projectButton.click();
    await wait(() => !!sidebar("核对项目上下文"), "sidebar-group");
    const search = document.querySelector<HTMLInputElement>(".finder input")!;
    set(search, "组一");
    await wait(
      () =>
        !!sidebar(c.title) && !sidebar("项目一") && !sidebar("核对项目上下文"),
      "sidebar-search",
    );
    set(search, "");
    await wait(
      () => !!sidebar("项目一") && !!sidebar("核对项目上下文"),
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

    const picker = document.querySelector<HTMLInputElement>(
      '.composeTools input[type="file"]',
    )!;
    const data = new DataTransfer();
    data.items.add(new File(["临时内容"], "临时.txt", { type: "text/plain" }));
    picker.files = data.files;
    picker.dispatchEvent(new Event("change", { bubbles: true }));
    await wait(() => !!button("临时.txt"), "attach-local-doc");
    const command = "每隔20分钟生成文档";
    await send(command);
    await wait(
      () =>
        !!button("临时.txt") &&
        document.querySelector<HTMLTextAreaElement>("#prompt")?.value ===
          command &&
        !!document
          .querySelector('[role="alert"]')
          ?.textContent?.includes("草稿已保留"),
      "schedule-keeps-attachments",
    );
    button("临时.txt")!.click();
    const cancel = await api<{ id: string; mid: number }>("runJob", {
      id: job.id,
    });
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
    await api("seedLong");
    await wait(() => !!button("性能测试长会话"), "seed-400");
    const t = performance.now();
    button("性能测试长会话")!.click();
    await wait(() => document.body.innerText.includes("第400条"), "long-last");
    milestones.push("open-ms-" + Math.round(performance.now() - t));
    await sleep(540);
    if (document.querySelectorAll("article").length > 14)
      throw Error("virtualization disabled");
    await report("long");
    await sleep(3000);
    const more = button("加载更早的消息");
    if (!more) throw Error("no previous page");
    more.click();
    await sleep(350);
    await report("ok");
    await sleep(2500);
  } catch (e) {
    await report("error " + String(e));
    await sleep(750);
  } finally {
    await api("testExit");
  }
}
