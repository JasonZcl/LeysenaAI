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
    await wait(() => !!button("选择模型"), "home");
    await report("home");
    await sleep(3500);
    button("选择模型")!.click();
    await wait(() => !!document.querySelector("[role=dialog] form"), "dialog");
    const preset = document.querySelector<HTMLSelectElement>("form select")!;
    preset.value = "16";
    preset.dispatchEvent(new Event("change", { bubbles: true }));
    await sleep(130);
    const inputs = document.querySelectorAll<HTMLInputElement>("form input");
    set(inputs[1], "http://127.0.0.1:42971/v1");
    await sleep(50);
    set(inputs[2], "offline-test");
    await sleep(70);
    button("保存并使用")!.click();
    await wait(() => !document.querySelector("[role=dialog]"), "saved");
    const p = (await api<Meta>("overview")).profiles[0];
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
    const run = await api<{ mid: number }>("runJob", { id: job.id });
    await finished(run.mid);
    const delivered = await api<Msg[]>("messages", { id: c.id });
    if (!delivered.at(-1)?.notice.includes("定时投递")) throw Error("delivery");
    const logs = await api<{ state: string }[]>("runs", { id: job.id });
    if (logs[0].state !== "done") throw Error("job runs");
    await api("jobBatch", { mode: "pause", ids: [job.id] });
    if ((await api<Meta>("overview")).jobs[0].enabled) throw Error("job batch");
    milestones.push("interval-delivery");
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
        throw Error("dialog overflow " + label);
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
    if (document.body.scrollWidth > innerWidth) throw Error("layout overflow");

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
