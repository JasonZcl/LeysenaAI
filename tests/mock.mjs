import http from "node:http";
const server = http.createServer((req, res) => {
  if (req.method === "HEAD" && req.url === "/v1") {
    res.writeHead(req.headers.authorization ? 500 : 421);
    return res.end();
  }
  if (req.url === "/v1/containers/c1/files/f1/content") {
    res.writeHead(200);
    res.end("item,quantity\nA,18");
    return;
  }
  if (req.url === "/v1/models" || req.url === "/v1/api/balance") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        data: req.url.endsWith("models")
          ? [{ id: "offline-test" }, { id: "offline-image" }]
          : { balance: 21.5 },
      }),
    );
    return;
  }
  if (req.url === "/v1/images/generations" || req.url === "/v1/images/edits") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        data: [
          {
            b64_json:
              "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
          },
        ],
      }),
    );
    return;
  }
  if (req.url === "/v1/responses") {
    let text = "";
    req.setEncoding("utf8");
    req.on("data", (t) => (text += t));
    req.on("end", () => {
      const json = JSON.parse(text),
        compute = json.tools?.[0]?.type === "code_interpreter";
      if (!json.tools || json.stream) {
        res.writeHead(400);
        return res.end();
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          output: [
            {
              type: compute ? "code_interpreter_call" : "web_search_call",
              status: "completed",
            },
            {
              type: "message",
              content: [
                {
                  type: "output_text",
                  text: compute ? "计算完成" : "检索完成",
                  annotations: [
                    { type: "url_citation", url: "https://example.org/docs" },
                    ...(compute
                      ? [
                          {
                            type: "container_file_citation",
                            container_id: "c1",
                            file_id: "f1",
                            filename: "results.csv",
                          },
                        ]
                      : []),
                  ],
                },
              ],
            },
          ],
          usage: { input_tokens: 42, output_tokens: 25 },
        }),
      );
    });
    return;
  }
  if (req.url !== "/v1/chat/completions" || req.method !== "POST") {
    res.writeHead(404);
    return res.end();
  }
  let bytes = "";
  req.setEncoding("utf8");
  req.on("data", (t) => (bytes += t));
  req.on("end", () => {
    const data = JSON.parse(bytes);
    const current = data.messages?.at(-1)?.content || "";
    const all = JSON.stringify(data.messages);
    if (
      (current.includes("基于资料起草周报") &&
        (data.messages.length !== 2 || all.includes("本地验证"))) ||
      (current.includes("校验隔离修改") &&
        (data.messages.length !== 2 ||
          all.includes("这是项目指令") ||
          !all.includes("单独修改文档"))) ||
      (current === "校验普通历史" &&
        [
          "临时文件标记",
          "校验隔离修改",
          "单独修改文档",
          "定时投递",
          "基于资料起草周报",
          "计划结果标记",
        ].some((s) => all.includes(s))) ||
      (current.includes("核对组合分析") &&
        (!current.includes("计算完成") || !current.includes("检索完成"))) ||
      (data.messages?.at(-1)?.content === "核对项目上下文" &&
        (!data.messages[0].content.includes("这是项目指令") ||
          !data.messages[0].content.includes("模拟回复"))) ||
      data.model !==
        (current === "通用选模验证" ? "custom-chat-test" : "offline-test") ||
      (current === "通用选模验证" &&
        (data.reasoning_effort || data.reasoning || data.service_tier)) ||
      (current === "第二轮" && data.messages.length !== 4)
    ) {
      res.writeHead(400);
      res.end();
      return;
    }
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      "x-ratelimit-limit-requests": "120",
      "x-ratelimit-remaining-requests": "111",
      "x-ratelimit-reset-requests": "2m59.56s",
    });
    const delta = (content) =>
      "data: " + JSON.stringify({ choices: [{ delta: { content } }] }) + "\n\n";
    res.write(
      delta(
        current.includes("校验写回确认")
          ? ""
          : current.includes("基于资料起草周报")
            ? "计划结果标记"
            : "模拟",
      ),
    );
    setTimeout(
      () =>
        res.end(
          delta(
            current.includes("校验写回确认")
              ? JSON.stringify({
                  changes: [
                    {
                      path: "demo.rs",
                      content: "after",
                      id: "untrusted",
                      op: "invalid",
                    },
                  ],
                })
              : data.messages?.at(-1)?.content === "片段归档测试"
                ? "回复\n~~~py\nprint(123)\n~~~"
                : "回复",
          ) +
            'data: {"choices":[],"usage":{"prompt_tokens":15,"completion_tokens":9,"prompt_tokens_details":{"cached_tokens":2}}}\n\ndata: [DONE]\n\n',
        ),
      current === "暂停测试" ? 3000 : 180,
    );
  });
});
server.listen(42971, "127.0.0.1", () => console.log("ready"));
setTimeout(() => server.close(), 50000).unref();
