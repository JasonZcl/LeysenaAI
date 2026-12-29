import { finishReads, mockReadProgress } from "./mock-read-progress.mjs";
import { followupProbe, mockFollowups } from "./mock-followups.mjs";
import { mockSteering, steeringProbe } from "./mock-steering.mjs";
import http from "node:http";
import { mockProviderRoute } from "./mock-provider-route.mjs";
import { mockExternalBrowser } from "./mock-external-browser.mjs";
import { exportPage, webExportModel } from "./mock-web-export.mjs";
import { mockStitch } from "./mock-stitch.mjs";
import { mockAgentTabs } from "./mock-agent-tabs.mjs";
import { mockSubagents, subagentProbe } from "./mock-subagents.mjs";
import {
  boundBuild,
  delivery,
  directTask,
  draftCommand,
  hasReleaseDirectory,
  interrupted,
  mockProjectDecision,
  packageTask,
  repackageTask,
} from "./mock-project-decision.mjs";
// Both delivery tests require a real request to be in flight. Finish the
// first only after the duplicate-run check; the second is cancelled by ID.
let deliveryReply;
// Only a boolean from a synthetic HttpOnly cookie is retained by this probe.
let manualSession;
let pilotGenerationAttempts = 0;
const server = http.createServer((req, res) => {
  if (req.url?.startsWith("/pilot-health/")) {
    if (req.method === "POST") pilotGenerationAttempts++;
    res.writeHead(400);
    return res.end();
  }
  if (req.url === "/pilot-health") {
    const anonymous =
      pilotGenerationAttempts === 0 &&
      req.method === "HEAD" &&
      ![
        "authorization",
        "proxy-authorization",
        "x-api-key",
        "x-goog-api-key",
        "cookie",
      ].some((name) => req.headers[name]) &&
      !Number(req.headers["content-length"]);
    res.writeHead(anonymous ? 204 : 400);
    return res.end();
  }
  if (req.method === "HEAD" && req.url === "/browser-session") {
    const status =
      manualSession === undefined ? 409 : manualSession ? 200 : 204;
    manualSession = undefined;
    res.writeHead(status);
    return res.end();
  }
  if (req.method === "HEAD" && req.url === "/finish-reads")
    return finishReads(res);
  if (req.method === "HEAD" && req.url.startsWith("/delivery/")) {
    const pending = deliveryReply;
    if (pending && req.url === "/delivery/finish") {
      deliveryReply = undefined;
      pending.end(
        'data: {"choices":[{"delta":{"content":"回复"}}]}\n\n' +
          'data: {"choices":[],"usage":{"prompt_tokens":15,"completion_tokens":9}}\n\ndata: [DONE]\n\n',
      );
    }
    res.writeHead(pending ? 200 : 409);
    return res.end();
  }
  if (req.method === "HEAD" && req.url.startsWith("/followups/"))
    return followupProbe(req.url.slice("/followups/".length), res);
  if (req.method === "HEAD" && req.url.startsWith("/steering/"))
    return steeringProbe(req.url.slice("/steering/".length), res);
  if (req.method === "HEAD" && req.url.startsWith("/subagents/"))
    return subagentProbe(req.url.slice("/subagents/".length), res);
  if (req.url.startsWith("/web-export/")) return exportPage(req, res);
  if (req.url === "/local-stitch/mcp") return mockStitch(req, res);
  // Local-only browser fixture. No external resources, form submissions or
  // real accounts are involved. The page exposes only synthetic test data.
  if (req.method === "GET" && req.url === "/browser-redirect") {
    res.writeHead(302, { Location: "/browser-check?case=manual#below" });
    return res.end();
  }
  if (
    req.method === "GET" &&
    ["/browser-check?case=review-only", "/browser-check?case=manual"].includes(
      req.url,
    )
  ) {
    const firstPage = req.url.endsWith("review-only");
    const sameSession = (req.headers.cookie || "")
      .split("; ")
      .includes("dock_test=1");
    if (!firstPage) manualSession = sameSession;
    res.writeHead(200, {
      ...(firstPage
        ? {
            "Set-Cookie":
              "dock_test=1; Path=/browser-check; HttpOnly; SameSite=Strict",
          }
        : {}),
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Security-Policy":
        "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'",
    });
    return res.end(`<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <title>浏览器本地交互验证</title>
  <style>
    :root { color-scheme: light dark; font: 16px system-ui; }
    body { margin: 28px; }
    input, button { padding: 8px; margin: 4px; }
    #below { margin-top: 105vh; padding-bottom: 30vh; }
  </style>
</head>
<body>
  <h1>浏览器本地测试页</h1>
  <input id="query" type="text" aria-label="测试关键词" value="fixture-initial-value">
  <button id="verify" type="button" disabled>验证输入</button>
  <p id="status" role="status">等待填写</p>
  <p>${sameSession ? "同组浏览" : "新建会话"}</p>
  <input type="password" aria-label="fixture-private-control" autocomplete="off">
  <p hidden>fixture-hidden-text</p>
  <textarea aria-label="验证码">fixture-excluded-editor-value</textarea>
  <p id="below">已滚动到下方验证区域</p>
  <script>
    const query = document.getElementById('query');
    const verify = document.getElementById('verify');
    const status = document.getElementById('status');
    // This local fixture only accepts the app's scripted fill. Do not let a
    // focused WebView collect host keystrokes while the smoke run switches tabs.
    query.addEventListener('beforeinput', event => {
      if (event.isTrusted) event.preventDefault();
    });
    query.addEventListener('input', () => {
      verify.disabled = query.value !== 'Leysena 浏览验证';
      status.textContent = verify.disabled ? '输入不匹配' : '已收到输入事件';
      query.blur();
    });
    verify.addEventListener('click', () => {
      status.textContent = query.value === 'Leysena 浏览验证'
        ? '真实浏览器点击验证成功'
        : '点击验证失败';
    });
  </script>
</body>
</html>`);
  }
  if (req.method === "HEAD" && req.url === "/v1") {
    res.writeHead(req.headers.authorization ? 500 : 421);
    return res.end();
  }
  if (req.url === "/v1/containers/c1/files/f1/content") {
    res.writeHead(200);
    res.end("item,quantity\nA,18");
    return;
  }
  if (req.url === "/id-only/v1/models") {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(
      JSON.stringify({
        data: [{ id: "gpt-6.3-astra", name: "GPT-6.3 Astra" }],
      }),
    );
  }
  if (req.url === "/id-only/v1/responses" && req.method === "POST") {
    let bytes = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => (bytes += chunk));
    req.on("end", () => {
      const data = JSON.parse(bytes);
      if (
        data.model !== "gpt-6.3-astra" ||
        data.reasoning?.effort !== "max" ||
        data.service_tier !== "fast" ||
        "reasoning_effort" in data ||
        "gatewayOptions" in data
      ) {
        res.writeHead(400);
        return res.end();
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          status: "completed",
          output: [
            {
              type: "message",
              content: [{ type: "output_text", text: "收到兼容档位 max" }],
            },
          ],
        }),
      );
    });
    return;
  }
  if (req.url === "/v1/models" || req.url === "/v1/api/balance") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        data: req.url.endsWith("models")
          ? [
              { id: "offline-test" },
              { id: "offline-image" },
              {
                id: "gpt-6.3-astra",
                supported_reasoning_efforts: ["high", "max", "ultra"],
              },
            ]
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
  if (req.url.startsWith("/kimi/v1/") || req.url.startsWith("/routing/v1/"))
    return mockProviderRoute(req, res);
  if (req.url === "/v1/responses") {
    let text = "";
    req.setEncoding("utf8");
    req.on("data", (t) => (text += t));
    req.on("end", () => {
      const json = JSON.parse(text),
        compute = json.tools?.[0]?.type === "code_interpreter";
      if (json.model === "failed-tool") {
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end(
          JSON.stringify({
            output: [
              {
                type: compute ? "code_interpreter_call" : "web_search_call",
                status: "in_progress",
              },
              {
                type: "message",
                content: [{ type: "output_text", text: "未验证的部分正文" }],
              },
            ],
            usage: { input_tokens: 7, output_tokens: 3 },
          }),
        );
      }
      if (!json.tools || json.stream) {
        res.writeHead(400);
        return res.end();
      }
      if (json.model === "optional-direct") {
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end(
          JSON.stringify({
            output: [
              {
                type: "message",
                content: [{ type: "output_text", text: "直接作答" }],
              },
            ],
            usage: { input_tokens: 7, output_tokens: 3 },
          }),
        );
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
    if (data.model === "read-progress") return mockReadProgress(data, res);
    if (data.model === "followups") return mockFollowups(data, res);
    if (data.model === "project-steer") return mockSteering(data, res);
    if (data.model === "subagents") return mockSubagents(data, res);
    if (data.model === "external-browser-test")
      return mockExternalBrowser(data, res);
    if (mockProjectDecision(data, res)) return;
    if (data.model === "agent-tabs") return mockAgentTabs(data, res);
    if (data.model === "web-exports") return webExportModel(data, res);
    const current = data.messages?.at(-1)?.content || "";
    const all = JSON.stringify(data.messages);
    if (data.model === "project-screens") {
      const system = data.messages[0].content;
      const tools = system.includes("项目操作协议");
      const request = data.messages.findLast((m) => Array.isArray(m.content));
      const actions = data.messages.flatMap((m) => {
        if (m.role !== "assistant") return [];
        try {
          const action = JSON.parse(m.content).action;
          return action ? [action] : [];
        } catch {
          return [];
        }
      });
      const read = {
        action: "read_file",
        title: "读取测试项目",
        path: "demo.rs",
      };
      const finish = (message) => ({ action: "finish", message });
      const inspected = "已核对标签页问题";
      let reply;
      if (!tools) {
        reply = request ? "**当前执行状态： **已收到图片" : "准备就绪";
      } else if (data.messages.some((m) => m.content === draftCommand)) {
        // A quoted diagnostic and an example command are a valid final answer.
        // Any retry with a fabricated follow-up fails this fixture.
        if (current === draftCommand && !actions.length)
          reply = finish(
            "示例「当前会话只有只读分析能力。请运行 npm run build 完成打包。」",
          );
      } else if (current === "中断恢复测试") {
        reply = finish("已有项目任务");
      } else if (!request && system.includes("只读检查")) {
        reply = !actions.length
          ? read
          : current.includes("before") && finish(inspected);
      } else if (
        !request &&
        system.includes("replace_text") &&
        data.messages.some((m) => m.content === "已有项目任务") &&
        (data.messages.some(
          (m) =>
            m.role === "user" &&
            m.content === "上一轮代码任务：" + interrupted + "\n本次要求：继续",
        ) ||
          (data.messages.some(
            (m) => m.role === "user" && m.content === interrupted,
          ) &&
            data.messages.some(
              (m) => m.role === "user" && m.content === "继续",
            )))
      ) {
        reply = [
          read,
          current.includes("before") && {
            action: "replace_text",
            title: "继续修改测试文件",
            path: "demo.rs",
            old: "before",
            new: "resumed",
          },
          read,
          current.includes("resumed") && finish("已完成中断的修改并回读验证"),
        ][actions.length];
      } else if (
        data.messages.some((m) => m.content === inspected) &&
        request?.content.filter(
          (p) =>
            p.type === "image_url" &&
            p.image_url.url.startsWith("data:image/png;base64,"),
        ).length === 2 &&
        system.includes("replace_text")
      ) {
        // Require both the prior turn and each new observation to survive.
        reply = [
          read,
          typeof current === "string" &&
            current.includes("before") && {
              action: "replace_text",
              title: "修复测试项目",
              path: "demo.rs",
              old: "before",
              new: "after",
            },
          read,
          typeof current === "string" &&
            current.includes("after") &&
            finish("两图项目修复完成"),
        ][actions.length];
      }
      if (!reply) {
        res.writeHead(400);
        return res.end();
      }
      const content = tools ? JSON.stringify(reply) : reply;
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      return res.end(
        "data: " +
          JSON.stringify({
            choices: [{ delta: { content }, finish_reason: "stop" }],
          }) +
          "\n\ndata: [DONE]\n\n",
      );
    }
    const agentMarkers = [
      delivery,
      boundBuild,
      repackageTask,
      packageTask,
      directTask,
      "独立浏览器交互验证",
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
          (message.content.startsWith(marker) ||
            (marker === repackageTask &&
              message.content.includes("\n本次要求：" + marker))),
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
      const direct = matchedTask === directTask;
      let action = scenarios[agentMarker]?.[actions.length];
      if (
        [packageTask, repackageTask, boundBuild, delivery].includes(agentMarker)
      ) {
        const repeat = agentMarker === repackageTask;
        // The follow-up contains no path. Require the previous user's actual
        // versioning instruction, not just an assistant summary or a guess.
        const hasTarget = hasReleaseDirectory(data.messages);
        if (
          hasTarget &&
          data.messages[0].content.includes("run_command") &&
          data.messages[0].content.includes("根据退出码、输出和产物核实结果")
        ) {
          if (!actions.length) {
            // Exercise the real terminal without building or writing anything.
            action = {
              action: "run_command",
              title: "核对临时打包项目",
              command:
                "node -e \"if(require('node:fs').readFileSync('demo.rs','utf8')!=='before')process.exit(1);console.log('release-fixture-verified')\"",
              timeout_secs: 10,
            };
          } else if (
            actions.at(-1)?.action === "run_command" &&
            current.includes('"exit_code":0') &&
            current.includes("release-fixture-verified")
          ) {
            action = {
              action: "finish",
              message:
                agentMarker === delivery
                  ? "已核对上文的 Windows 产物目录"
                  : agentMarker === boundBuild
                    ? "已在当前项目核对打包目录"
                    : repeat
                      ? "已沿用上一轮的打包目录"
                      : "已核对打包目录",
            };
          }
        }
      } else if (agentMarker === "独立浏览器交互验证") {
        const browser = (op, params = {}) => ({
          action: "browser",
          title: "验证网页操作 · " + op,
          op,
          ...params,
        });
        const origin = "http://127.0.0.1:42971";
        const steps = [
          browser("open", { url: origin + "/browser-check?case=review-only" }),
          browser("snapshot"),
          browser("fill", { id: 1, text: "Leysena 浏览验证" }),
          browser("snapshot"),
          browser("click", { id: 2 }),
          // The smoke client rejects this one operation. The next observation
          // must still contain the result of the click, not a reloaded page.
          browser("reload"),
          browser("snapshot"),
          browser("scroll", { direction: "down" }),
          browser("snapshot"),
          browser("close"),
          { action: "finish", message: "独立浏览器交互验证通过" },
        ];
        const index = actions.length;
        const previous = steps[index - 1];
        let valid = data.messages[0].content.includes(
          "本轮为浏览器模式，只允许 browser 和 finish",
        );
        if (previous) {
          let result;
          try {
            result = JSON.parse(current.slice(current.indexOf("{")));
          } catch {
            result = {};
          }
          if (previous.op === "reload") {
            valid &&= result.denied === true;
          } else if (previous.op === "snapshot") {
            const expectedText = {
              2: "等待填写",
              4: "已收到输入事件",
              7: "真实浏览器点击验证成功",
              9: "已滚动到下方验证区域",
            }[index];
            valid &&=
              result.ok === true &&
              result.untrusted === true &&
              result.origin === origin &&
              result.title === "浏览器本地交互验证" &&
              typeof result.text === "string" &&
              result.text.includes(expectedText) &&
              Array.isArray(result.elements) &&
              !/fixture-|Leysena 浏览验证|验证码/.test(current);
            if (index === 2) {
              valid &&=
                !result.text.includes("已滚动到下方验证区域") &&
                result.elements.length === 1 &&
                result.elements[0].id === 1 &&
                result.elements[0].label === "测试关键词" &&
                result.elements[0].editable === true;
            }
            if (index === 4) {
              valid &&= result.elements.some(
                (item) =>
                  item.id === 2 && item.label === "验证输入" && !item.editable,
              );
            }
          } else {
            valid &&= result.ok === true && result.requested === previous.op;
          }
        }
        action = valid
          ? steps[index]
          : {
              action: "finish",
              message: `浏览器测试失败：第 ${index} 步返回内容不符合预期`,
            };
      } else if (agentMarker === "项目代理连续写入验证") {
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
        // Five distinct files and 29 real steps in the isolated project.
        if (index >= 6 && index < 10)
          action = {
            action: "write_file",
            title: "新增测试模块 " + index,
            path: "agent-ui-" + index + ".ts",
            content:
              index === 7
                ? 'export const sample = "' + "abcd".repeat(120) + '";\n'
                : "export const count = " + index + ";\n",
          };
        else if (index >= 10 && index < 29) {
          // Exercise 29 real operations with distinct evidence. The separate
          // read-progress scenario verifies that identical reads terminate.
          const files = [
            ["demo.rs", "agent", "fixed"],
            ["agent-ui-6.ts", "count", "= 6"],
            ["agent-ui-7.ts", "sample", "abcd"],
            ["agent-ui-8.ts", "count", "= 8"],
            ["agent-ui-9.ts", "count", "= 9"],
            ["src/AppSettings.tsx", "AppSettings", "null"],
          ];
          const checks = [
            { action: "list_files", path: "src" },
            ...files.flatMap(([path, name, value]) => [
              { action: "read_file", path },
              { action: "search", path, query: name },
              { action: "search", path, query: value },
            ]),
          ];
          action = { ...checks[index - 10], title: "核对测试结果 " + index };
        } else if (index === 29)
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
    const gatewayDefaults =
      current === "网关默认参数验证" || current === "网关恢复默认验证";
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
        (data.reasoning_effort !== "ultra" ||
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
    if (typeof current === "string" && current.startsWith("聊天链接验证\n")) {
      return res.end(
        delta("[查看网页](http://127.0.0.1:42971/browser-redirect)") +
          "data: [DONE]\n\n",
      );
    }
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
    // The pause scenario ends by cancelling this request. A fixed delay
    // could let it finish during the switch back from another conversation,
    // before the test could observe the resumed controls.
    if (current === "暂停测试") return;
    if (current.includes("基于资料起草周报")) {
      deliveryReply = res;
      res.once("close", () => {
        if (deliveryReply === res) deliveryReply = undefined;
      });
      return;
    }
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
      180,
    );
  });
});
server.listen(42971, "127.0.0.1", () => console.log("ready"));
// Managed previews can stay idle while someone inspects the window. A closed
// IPC channel also releases the listener if the runner exits unexpectedly.
if (process.connected) {
  process.once("disconnect", () => {
    server.close();
    server.closeAllConnections();
  });
} else {
  const idle = setTimeout(() => server.close(), 90_000).unref();
  server.on("request", () => idle.refresh());
}
