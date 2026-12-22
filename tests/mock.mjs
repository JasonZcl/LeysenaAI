import http from "node:http";
let n = 0;
const server = http.createServer((req, res) => {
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
    n++;
    if (
      (data.messages?.at(-1)?.content === "核对项目上下文" &&
        (!data.messages[0].content.includes("这是项目指令") ||
          !data.messages[0].content.includes("模拟回复"))) ||
      data.model !== "offline-test" ||
      (n === 2 && data.messages.length !== 4)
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
    res.write(delta("模拟"));
    setTimeout(
      () =>
        res.end(
          delta(
            data.messages?.at(-1)?.content === "片段归档测试"
              ? "回复\n~~~py\nprint(123)\n~~~"
              : "回复",
          ) +
            'data: {"choices":[],"usage":{"prompt_tokens":15,"completion_tokens":9,"prompt_tokens_details":{"cached_tokens":2}}}\n\ndata: [DONE]\n\n',
        ),
      n === 3 ? 3000 : 180,
    );
  });
});
server.listen(42971, "127.0.0.1", () => console.log("ready"));
setTimeout(() => server.close(), 50000).unref();
