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
    const directTask = "你直接帮我干完，代码这些你直接操作";
    const agentMarkers = [
      directTask,
      "项目代理完整验证",
      "项目代理只读验证",
      "项目代理拒绝验证",
      "项目代理长报告验证",
      "项目代理连续写入验证",
    ];
    const matchedTask = agentMarkers.find((marker) =>
      data.messages?.some(
        (message) =>
          message.role === "user" &&
          typeof message.content === "string" &&
          message.content.startsWith(marker),
      ),
    );
    const agentMarker =
      matchedTask === directTask ? "项目代理完整验证" : matchedTask;
    if (agentMarker) {
      if (
        data.model !== "offline-test" ||
        !data.messages[0]?.content.includes("项目操作协议") ||
        (matchedTask === directTask &&
          (!data.messages[0].content.includes("write_file") ||
            !data.messages[0].content.includes("run_command")))
      ) {
        res.writeHead(400);
        return res.end();
      }
      const actions = data.messages
        .filter((message) => message.role === "assistant")
        .flatMap((message) => {
          try {
            const value = JSON.parse(message.content);
            return typeof value.action === "string" ? [value] : [];
          } catch {
            return [];
          }
        });
      if (
        (agentMarker === "项目代理长报告验证" &&
          ((actions.length === 1 &&
            !current.includes("export const AppSettings")) ||
            (actions.length === 2 &&
              !current.includes("操作格式未通过校验")))) ||
        (agentMarker === "项目代理完整验证" &&
          ((actions.length === 4 && !current.includes('"exit_code":1')) ||
            (actions.length === 6 && !current.includes('"exit_code":0')))) ||
        (agentMarker === "项目代理只读验证" &&
          actions.length === 2 &&
          !current.includes('"error"')) ||
        (agentMarker === "项目代理拒绝验证" &&
          actions.length === 1 &&
          !current.includes('"denied":true'))
      ) {
        res.writeHead(400);
        return res.end();
      }
      const verify = {
        action: "run_command",
        title: "验证测试文件内容",
        command:
          "node -e \"const fs=require('node:fs');process.exit(fs.readFileSync('demo.rs','utf8')==='agent-fixed'?0:1)\"",
        timeout_secs: 10,
      };
      const scenarios = {
        项目代理长报告验证: [
          {
            action: "read_file",
            title: "读取设置组件",
            path: "src/AppSettings.tsx",
          },
          { action: "finish", message: " " },
          {
            action: "finish",
            message: "测试长报告。".repeat(3000) + "核对完毕。",
          },
        ],
        项目代理完整验证: [
          { action: "list_files", title: "查看项目文件" },
          { action: "read_file", title: "读取测试文件", path: "demo.rs" },
          {
            action: "write_file",
            title: "写入待验证内容",
            path: "demo.rs",
            content: "agent-broken",
          },
          verify,
          {
            action: "replace_text",
            title: "根据测试失败修复文件",
            path: "demo.rs",
            old: "agent-broken",
            new: "agent-fixed",
          },
          verify,
          { action: "finish", message: "已修复测试文件，第二次验证通过。" },
        ],
        项目代理只读验证: [
          { action: "read_file", title: "读取测试文件", path: "demo.rs" },
          {
            action: "write_file",
            title: "尝试修改只读文件",
            path: "demo.rs",
            content: "must-not-write",
          },
          { action: "finish", message: "本轮只读，文件保持不变。" },
        ],
        项目代理拒绝验证: [
          {
            action: "run_command",
            title: "创建审批验证标记",
            command:
              "node -e \"require('node:fs').writeFileSync('agent-denied.rs','must-not-run')\"",
            timeout_secs: 10,
          },
          { action: "finish", message: "命令未获批准，未执行。" },
        ],
      };
      // Reproduce a model carrying a previous read-only assumption into the
      // first fully authorized turn. It must receive the application reminder.
      const direct = matchedTask === directTask;
      if (
        direct &&
        actions.length === 1 &&
        !current.includes("尚未请求修改或运行命令")
      ) {
        res.writeHead(400);
        return res.end();
      }
      let action = scenarios[agentMarker]?.[actions.length];
      if (agentMarker === "项目代理连续写入验证") {
        // Use the latest write as a cursor even if older context was trimmed.
        const previous = actions.at(-1);
        const count = Number(previous?.content ?? 0);
        if (!previous)
          action = {
            action: "read_file",
            title: "读取测试文件",
            path: "demo.rs",
          };
        else if (count < 49)
          action = {
            action: "write_file",
            title: "写入测试版本 " + (count + 1),
            path: "demo.rs",
            content: String(count + 1),
          };
        else if (count === 49)
          action = { action: "finish", message: "本轮已写入 49 个版本。" };
      } else if (direct) {
        const index = actions.length;
        if (!index)
          action = { action: "finish", message: "当前会话只有只读分析能力。" };
        // Five distinct files and 29 real steps in the isolated project.
        // A model retry is a call, not an executed step.
        else if (index >= 6 && index < 10)
          action = {
            action: "write_file",
            title: "新增测试模块 " + index,
            path: "agent-ui-" + index + ".ts",
            content:
              index === 7
                ? 'export const sample = "' + "abcd".repeat(120) + '";\n'
                : "export const count = " + index + ";\n",
          };
        else if (index >= 10 && index < 30)
          action = {
            action: "read_file",
            title: "核对测试结果 " + index,
            path: "demo.rs",
          };
        else if (index === 30)
          action = {
            action: "finish",
            message: "已修复测试文件，第二次验证通过。",
          };
      }
      if (!action) {
        res.writeHead(400);
        return res.end();
      }
      const content = JSON.stringify(action);
      const split = Math.floor(content.length / 2);
      const chunk = (text) =>
        "data: " +
        JSON.stringify({ choices: [{ delta: { content: text } }] }) +
        "\n\n";
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      if (agentMarker === "项目代理长报告验证" && actions.length === 2) {
        // Leave enough time to observe the waiting and streaming phases.
        return setTimeout(() => {
          res.write(chunk(content.slice(0, split)));
          setTimeout(
            () =>
              res.end(
                chunk(content.slice(split)) +
                  'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":15,"completion_tokens":9}}\n\ndata: [DONE]\n\n',
              ),
            1100,
          );
        }, 1100);
      }
      res.write(chunk(content.slice(0, split)));
      return setTimeout(
        () =>
          res.end(
            chunk(content.slice(split)) +
              'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":15,"completion_tokens":9}}\n\ndata: [DONE]\n\n',
          ),
        15,
      );
    }
    const gatewayDefaults = current === "网关默认参数验证";
    const gatewayOverrides = current === "网关自选参数验证";
    const expectedModel =
      gatewayDefaults || gatewayOverrides
        ? "gpt-6.3-astra"
        : current === "通用选模验证"
          ? "custom-chat-test"
          : "offline-test";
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
      data.model !== expectedModel ||
      ((gatewayDefaults || current === "通用选模验证") &&
        ("reasoning_effort" in data ||
          "reasoning" in data ||
          "service_tier" in data)) ||
      (gatewayOverrides &&
        (data.reasoning_effort !== "high" ||
          data.service_tier !== "fast" ||
          "reasoning" in data)) ||
      "gatewayOptions" in data ||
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
    if (current === "长会话滚动验证") {
      res.flushHeaders();
      for (let i = 1; i <= 5; i++) {
        setTimeout(
          () => res.write(delta(("滚动测试第" + i + "段\n").repeat(8))),
          600 + i * 500,
        );
      }
      setTimeout(
        () =>
          res.end(
            delta("\n**滚动验证完成**") +
              'data: {"choices":[],"usage":{"prompt_tokens":15,"completion_tokens":9}}\n\ndata: [DONE]\n\n',
          ),
        3600,
      );
      return;
    }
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
setTimeout(() => server.close(), 90000).unref();
