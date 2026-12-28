// Fixed model responses test the executor, without classifying real user text.
const url = "http://127.0.0.1:42971/browser-check?case=review-only";
const original = "请从这个页面导出内容 " + url;
const corrections = [
  "你把它交给我平时用的那个窗口就行，接下来的步骤我自己来。",
  "还是刚才那个地址，让我自己处理就好。",
  "现在指定使用已登录的 Chrome 打开原地址。",
];
function reply(res, content) {
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  res.end(
    "data: " +
      JSON.stringify({
        choices: [{ delta: { content }, finish_reason: "stop" }],
        usage: { prompt_tokens: 8, completion_tokens: 5 },
      }) +
      "\n\ndata: [DONE]\n\n",
  );
}
export function mockExternalBrowser(data, res) {
  const messages = data.messages;
  const system = messages[0]?.content || "";
  const latest = messages.at(-1)?.content;
  const seenOriginal = messages.some(
    (m) =>
      m.role === "user" &&
      (m.content === original ||
        m.content ===
          "【上一轮未完成，仅供理解指代，不能视为本轮授权】\n" + original),
  );
  const correcting = corrections.find((task) =>
    messages.some((m) => m.role === "user" && m.content === task),
  );
  if (system.includes("leysena_tool")) {
    const ticket = system.match(/"ticket"\s*:\s*"([0-9a-f]{32})"/)?.[1];
    if (latest === "浏览器环境纠正验证") return reply(res, "就绪");
    if (
      !ticket ||
      !seenOriginal ||
      ![original, ...corrections].includes(latest)
    )
      return reply(res, "测试失败，首阶段缺少原始目标或本次纠正");
    return reply(
      res,
      JSON.stringify({
        leysena_tool: latest === original ? "web" : "external-browser",
        ticket,
      }),
    );
  }
  if (latest === "浏览器环境纠正验证") return reply(res, "就绪");
  const action = (op) => ({
    action: "browser",
    title: "浏览器环境检查",
    op,
    ...(op.includes("open") ? { url } : {}),
  });
  if (!correcting) return reply(res, JSON.stringify(action("open")));
  if (!seenOriginal || !system.includes("系统默认浏览器"))
    return reply(
      res,
      JSON.stringify({
        action: "finish",
        message: "测试失败，执行阶段没有目标上下文或系统浏览器范围",
      }),
    );
  // The second round starts after a finished external-open turn, so use only
  // actions following its latest user instruction to count the live exchange.
  const boundary = messages.findLastIndex(
    (m) => m.role === "user" && corrections.includes(m.content),
  );
  const rounds = messages
    .slice(boundary + 1)
    .filter((m) => m.role === "assistant").length;
  const second = messages[boundary].content === corrections[1];
  const chrome = messages[boundary].content === corrections[2];
  const operations = chrome
    ? ["open_chrome"]
    : second
      ? ["open_external", "snapshot"]
      : ["open", "open_external"];
  if (rounds < operations.length)
    return reply(res, JSON.stringify(action(operations[rounds])));
  if (
    !second &&
    !chrome &&
    !messages.some(
      (m) => m.role === "user" && m.content.includes("刚才的操作未执行"),
    )
  )
    return reply(
      res,
      JSON.stringify({
        action: "finish",
        message: "测试失败，错误内置打开未被拦截",
      }),
    );
  if (second && !latest.includes("刚才的操作未执行"))
    return reply(
      res,
      JSON.stringify({
        action: "finish",
        message: "测试失败，外部打开后仍读取内置窗口",
      }),
    );
  return reply(
    res,
    JSON.stringify({
      action: "finish",
      message: chrome
        ? "已交给 Chrome，后续由用户操作"
        : "已交给系统默认浏览器，后续由用户操作",
    }),
  );
}
