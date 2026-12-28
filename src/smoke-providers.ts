import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { Control } from "./control";
import { api, empty, type Meta, type Msg, type Profile } from "./core";
import { prepare, type Tools } from "./tools";

export async function checkProviderRouting({
  wait,
  set,
  confirmButton,
}: {
  wait: (
    check: () => boolean | Promise<boolean>,
    point: string,
  ) => Promise<void>;
  set: (node: HTMLInputElement | HTMLTextAreaElement, value: string) => void;
  confirmButton: (action: "cancel" | "accept") => HTMLButtonElement;
}) {
  const root = "http://127.0.0.1:42971";
  const save = async (path: string, protocol: string, model: string) => {
    const id = await api<string>("saveProfile", {
      name: model,
      model,
      protocol,
      url: root + path,
    });
    return (await api<Meta>("overview")).profiles.find((p) => p.id === id)!;
  };
  const primary = await save("/routing/v1", "chat", "router-test");
  const service = await save("/v1", "responses", "offline-responses");
  const local = await save("/kimi/v1", "chat", "test-kimi");
  // Exercise the production picker against a fixture alias. Native dispatch
  // always loads a loopback URL from the temporary database.
  const kimi = { ...local, url: "https://api.moonshot.cn/v1" };
  const file = { name: "fixture.txt", text: "原始文件" };
  const draft = { ...empty(), body: "组合核对", files: [file], tool: "auto" };
  const select = (p: Profile, body: string) =>
    prepare({ ...draft, body }, p, [p, service]);
  const expectReject = async (run: Promise<unknown>, pattern: RegExp) => {
    try {
      await run;
    } catch (e) {
      if (pattern.test(String(e))) return;
      throw e;
    }
    throw Error("unexpected acceptance " + pattern);
  };
  type Change = { mid: number; id: string };
  async function settle(change: Change, point: string, expected = "done") {
    let result: Msg | undefined;
    await wait(async () => {
      result = (await api<Msg[]>("messages", { id: change.id })).find(
        (m) => m.id === change.mid,
      );
      return !!result && !["running", "paused"].includes(result.state);
    }, point);
    if (!result || result.state !== expected)
      throw Error(point + " failed: " + result?.notice);
    return result;
  }
  const measure = (m: Msg, calls: number, input: number, output: number) => {
    if (m.input !== input || m.output !== output || m.usageCalls !== calls)
      throw Error(
        "incorrect per-turn ledger " +
          [m.usageCalls, m.input, m.output].join("/"),
      );
  };
  await api("savePref", { id: "approval", value: "fullAccess" });
  await expectReject(select(primary, "只计算"), /绑定数据分析 API/);
  const direct = await select(primary, "不要工具");
  if (!direct || direct.payload.tool) throw Error("direct answer decision");
  const answer = await settle(
    await api<Change>("send", { profile: primary.id, ...direct.payload }),
    "routing-direct-answer",
  );
  measure(answer, 2, 26, 12);
  const optional = await settle(
    await api<Change>("send", {
      profile: primary.id,
      body: "无需搜索或计算",
      tool: "auto",
      service: service.id,
      serviceModel: "optional-direct",
    }),
    "routing-direct-tool-summary",
  );
  measure(optional, 2, 22, 12);
  if (
    !optional.body.includes("完成主模型总结") ||
    optional.body.split("本轮未收到工具执行记录").length !== 2
  )
    throw Error("unverified assistant summary lost the direct answer notice");
  const route = { id: service.id, model: "" };
  await api("savePref", {
    id: "tools",
    value: { search: route, compute: route },
  });
  const combo = await select(primary, draft.body);
  if (!combo || combo.payload.tool !== "search") throw Error("combined route");
  const combined = await settle(
    await api<Change>("send", { profile: primary.id, ...combo.payload }),
    "routing-four-stages",
  );
  measure(combined, 4, 110, 62);
  if (
    !combined.body.includes("完成主模型总结") ||
    !combined.body.includes("https://example.org/docs")
  )
    throw Error("missing combined result or source");
  const [media] = await api<{ downloads: string }[]>("media", {
    mid: combined.id,
  });
  if (JSON.parse(media.downloads)[0]?.id !== service.id)
    throw Error("wrong file account");
  const failed = await settle(
    await api<Change>("send", {
      profile: primary.id,
      body: "不应总结",
      tool: "search",
      service: service.id,
      secondary: { id: service.id, model: "failed-tool" },
    }),
    "routing-partial-computation",
    "failed",
  );
  measure(failed, 2, 49, 28);
  if (
    !failed.body.includes("未验证的部分正文") ||
    !failed.notice.includes("代码执行")
  )
    throw Error("missing failure explanation");
  const failedFirst = await settle(
    await api<Change>("send", {
      profile: primary.id,
      body: "不应总结",
      tool: "search",
      service: service.id,
      serviceModel: "failed-tool",
      secondary: { id: service.id, model: service.model },
    }),
    "routing-skips-two-stages",
    "failed",
  );
  measure(failedFirst, 1, 7, 3);
  await api("savePref", { id: "tools", value: {} });
  const prior = await api<Change>("send", {
    profile: kimi.id,
    body: "历史标记",
  });
  await settle(prior, "retrieval-prior-turn");
  const form = () =>
    document.querySelector<HTMLTextAreaElement>(".appConfirmText textarea");
  const long = "字".repeat(241) + "长问题结尾";
  const edit = () =>
    prepare({ ...draft, tool: "search", body: long }, kimi, [kimi]);
  const cancelled = edit();
  await wait(
    () => !!form() && confirmButton("accept").disabled,
    "retrieval-blocks-long-query",
  );
  if (form()!.value !== long) throw Error("query was silently truncated");
  confirmButton("cancel").click();
  if (await cancelled) throw Error("cancel sent the draft");
  const next = edit();
  await wait(() => !!form(), "retrieval-editor-restored");
  set(form()!, "  检索关键词  ");
  await wait(() => !confirmButton("accept").disabled, "retrieval-edited-query");
  confirmButton("accept").click();
  const prepared = await next;
  if (!prepared || prepared.payload.body !== long)
    throw Error("original task was overwritten");
  const summary = await settle(
    await api<Change>("send", {
      id: prior.id,
      profile: kimi.id,
      ...prepared.payload,
    }),
    "retrieval-context-and-citations",
  );
  measure(summary, 2, 20, 11);
  if (
    !summary.body.includes("完整上下文已总结") ||
    !summary.body.includes("https://example.org/hit")
  )
    throw Error("retrieval summary is incomplete");
  await api("job", {
    name: "检索计划",
    profile: local.id,
    tool: "search",
    prompt: "完整计划".repeat(70) + "定时检索",
    searchQuery: "定时检索",
    repeat: "once",
    at: Date.now() + 3600000,
  });
  const job = (await api<Meta>("overview")).jobs[0];
  const run = await api<Change>("runJob", { id: job.id });
  await wait(async () => {
    const [m] = await api<Msg[]>("result", { mid: run.mid });
    if (m?.state === "failed") throw Error("scheduled search " + m.notice);
    return m?.state === "done" && m.body.includes("定时检索已总结");
  }, "scheduled-retrieval-summary");
  for (const source of ["kimi", "qwen", "gemini", "mistral"]) {
    const ticket = crypto.randomUUID();
    await api("connectAccount", { source, family: source, ticket });
    const profile = await api<string>("saveAccount", {
      ticket,
      name: source + " fixture",
      model: source + "-alt",
    });
    const assisted = await settle(
      await api<Change>("send", {
        body: "客户端测试外部搜索",
        profile,
        tool: "search",
        service: service.id,
      }),
      "routing-acp-" + source,
    );
    if (
      !assisted.body.includes("ACP 模拟回复") ||
      assisted.usageCalls !== 2 ||
      assisted.knownTokens !== 67 ||
      assisted.input != null
    )
      throw Error("client tool or missing count " + source);
    await expectReject(
      api("send", {
        profile: primary.id,
        body: "测试",
        tool: "search",
        service: profile,
      }),
      /客户端/,
    );
    if (source === "kimi") {
      const draw = await settle(
        await api<Change>("send", {
          body: "外部绘图",
          profile,
          tool: "image",
          service: service.id,
          files: [file],
        }),
        "routing-acp-drawing",
      );
      const [row] = await api<{ media: string }[]>("media", { mid: draw.id });
      if (JSON.parse(row.media)[0]?.mediaType !== "image/png")
        throw Error("client external image");
    }
  }
  // Mount the actual settings form against loopback profile IDs. These
  // provider URLs exist only in the component props, never in the database.
  const host = document.createElement("div");
  const panel = createRoot(host);
  const noop = () => {};
  try {
    const meta = await api<Meta>("overview");
    const qwen = {
      ...primary,
      url: "https://dashscope.aliyuncs.com/compatible-mode/v1",
      model: "qwen3.8-omni-flash",
    };
    const deepseek = { ...local, url: "https://api.deepseek.com" };
    panel.render(
      createElement(Control, {
        meta: { ...meta, profiles: [qwen, deepseek] },
        embedded: true,
        model: qwen.id,
        tick: 0,
        refresh: noop,
        close: noop,
        open: noop,
        info: noop,
      }),
    );
    const connection = () =>
      host.querySelector<HTMLSelectElement>(
        'select[aria-label="数据分析连接"]',
      );
    const model = () =>
      host.querySelector<HTMLInputElement>(
        'input[aria-label="数据分析模型 ID"]',
      );
    const saveButton = () =>
      host.querySelector<HTMLButtonElement>("button.primary")!;
    await wait(() => !!connection() && !!model(), "tool-settings-model-picker");
    const { options } = connection()!;
    if (
      options[1]?.value !== qwen.id ||
      options[1].disabled ||
      options[2]?.value !== deepseek.id ||
      !options[2].disabled
    )
      throw Error("model and provider restrictions were conflated");
    connection()!.value = qwen.id;
    connection()!.dispatchEvent(new Event("change", { bubbles: true }));
    await wait(
      () => model()?.getAttribute("aria-invalid") === "true",
      "tool-settings-model-warning",
    );
    saveButton().click();
    await wait(
      () =>
        !!host
          .querySelector('[role="status"]')
          ?.textContent?.includes("请填写支持云端计算"),
      "tool-settings-requires-model",
    );
    set(model()!, "  qwen3.6-plus  ");
    await wait(
      () =>
        connection()?.selectedOptions[0]?.textContent?.includes(
          "qwen3.6-plus",
        ) === true,
      "tool-settings-effective-model",
    );
    saveButton().click();
    await wait(
      () =>
        host.querySelector('[role="status"]')?.textContent === "已保存并应用",
      "tool-settings-saved",
    );
    const saved = await api<Tools>("pref", { id: "tools" });
    if (saved.compute?.id !== qwen.id || saved.compute.model !== "qwen3.6-plus")
      throw Error("tool model binding was not persisted");
  } finally {
    panel.unmount();
    await api("savePref", { id: "tools", value: {} });
  }
}
