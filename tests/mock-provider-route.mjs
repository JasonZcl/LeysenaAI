// Synthetic service contracts for the isolated desktop regression.
export async function mockProviderRoute(req, res) {
  const fail = () => {
    res.writeHead(422);
    res.end();
  };
  const reply = (data) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(data));
  };
  if (req.method !== "POST") return fail();
  const chunks = [];
  for await (const piece of req) chunks.push(piece);
  const raw = Buffer.concat(chunks).toString();
  const data = JSON.parse(raw);
  if (req.url === "/kimi/v1/tools/search_pro") {
    if (
      Object.keys(data).sort().join() !== "limit,text_query,timeout_seconds" ||
      !["检索关键词", "定时检索"].includes(data.text_query)
    )
      return fail();
    return reply({
      search_results: [
        {
          title: "示例标题",
          url: "https://example.org/hit",
          chunks: [{ text: "检索到的片段" }],
        },
      ],
      usage: { input_tokens: 5, output_tokens: 2 },
    });
  }
  if (!req.url.endsWith("/chat/completions")) return fail();
  const chat = (content, input = 15, output = 9) =>
    reply({
      choices: [
        { message: { role: "assistant", content }, finish_reason: "stop" },
      ],
      usage: { prompt_tokens: input, completion_tokens: output },
    });
  const messages = data.messages;
  const current = JSON.stringify(messages.at(-1));
  if (data.model === "test-kimi") {
    if (
      current.includes("完整计划".repeat(70) + "定时检索") &&
      current.includes("检索到的片段")
    )
      return chat("定时检索已总结");
    if (current.includes("历史标记")) return chat("已记住");
    if (
      !raw.includes("历史标记") ||
      !current.includes("长问题结尾") ||
      !current.includes("原始文件") ||
      !current.includes("检索到的片段") ||
      current.includes("检索关键词")
    )
      return fail();
    return chat("完整上下文已总结");
  }
  if (data.model !== "router-test") return fail();
  if (messages[0].content.includes("判断完成用户任务需要哪些工具")) {
    if (raw.includes("原始文件") || raw.includes("历史标记")) return fail();
    return chat(
      current.includes("不要工具")
        ? "[]"
        : current.includes("只计算")
          ? '["compute"]'
          : '["search","compute"]',
      11,
      3,
    );
  }
  if (current.includes("不应总结")) return fail();
  if (
    current.includes("组合核对") &&
    (!current.includes("检索完成") || !current.includes("计算完成"))
  )
    return fail();
  return chat("完成主模型总结");
}
