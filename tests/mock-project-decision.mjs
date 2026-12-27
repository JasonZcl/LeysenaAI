// Fixed responses to specific desktop fixtures, independent of application
// intent classifiers. Answering here must not start a second chat request.
export const directTask = "你直接帮我干完，代码这些你直接操作";
export const draftCommand = "只起草一条只读环境下的提示，包含手动打包命令";
export const packageTask = "你打包直接打这个目录下面，按照版本号打包";
export const repackageTask = "你重新按照这个打包吧";
export const boundBuild = "帮我打包这些";
export const delivery = "这版送到同事手里吧，还是之前那个 Windows 产物";
export const interrupted =
  "这个问题你解决一下，图片二这里太占位置了，请优化一下";
const discussion = "打包和修改这两个词放在一起，怎样写标题更自然？";
const answer = "建议标题为「修改说明与打包流程」。";
const records = "青竹六件，白桦九件。让仓库同事拿到就能按列导入。";
const discussSchedule = "每隔五分钟生成一次库存简报，这种定时任务有什么缺点？";
const newSchedule = "每隔五分钟生成一次库存简报";
const lookup = "替我核对一条刚公布的消息，我想知道原出处。";
const selectedEdit = "我觉得可以直接改";
const temporarySchedule = "每隔20分钟生成文档";
const exportUrl = "http://127.0.0.1:42971/web-export/123";
let discussionCalls = 0;

export function hasReleaseDirectory(messages) {
  return messages.some(
    (m) =>
      m.role === "user" &&
      typeof m.content === "string" &&
      m.content.startsWith(packageTask + "\n") &&
      /[\\/]code[\\/]release(?:\s|$)/.test(m.content),
  );
}

function decision(data, request, select) {
  const prior = data.messages.slice(1, -1);
  const saw = (role, text) =>
    prior.some((m) => m.role === role && m.content === text);
  if (data.model === "web-exports" && request.startsWith(exportUrl + "把"))
    return select("web");
  if (data.model === "offline-test") {
    if (
      request.includes(selectedEdit) &&
      data.messages[0].content.includes("仅处理用户选定的文件") &&
      !request.includes("【附件 demo.rs】") &&
      !request.includes("before")
    )
      return select("apply");
    if (request === records) return select("csv");
    if (request === lookup) return select("search");
    if (request === discussSchedule)
      return "频率太高时，相邻两次简报可能内容重复。";
    if (request === newSchedule || request.startsWith(temporarySchedule + "\n"))
      return select("schedule-new");
    if (request === discussion && discussionCalls === 1) return answer;
    if (request === directTask) return select("apply");
    if (request.startsWith(packageTask + "\n")) {
      if (
        discussionCalls !== 1 ||
        !saw("user", discussion) ||
        !saw("assistant", answer) ||
        !hasReleaseDirectory(data.messages)
      )
        return;
      discussionCalls = 0;
      return select("command");
    }
    if (
      [repackageTask, boundBuild, delivery].includes(request) &&
      hasReleaseDirectory(prior)
    )
      return select("command");
  }
  if (data.model !== "project-screens") return;
  if (["帮我重新打包", boundBuild, draftCommand].includes(request))
    return select("command");
  if (request === "理论上为什么两个地址只打开了浏览器一个tab")
    return select("inspect");
  if (
    (request === "继续" || request === "继续修改") &&
    saw("assistant", "已有项目任务") &&
    saw("user", interrupted) &&
    saw("assistant", "已核对标签页问题")
  )
    return select("apply");
  const content = data.messages.at(-1).content;
  if (
    !Array.isArray(content) ||
    content.filter((part) => part.type === "image_url").length !== 2
  )
    return;
  if (
    request ===
      "这个问题你解决一下，还有就是图片二的这个太占位置了，你优化一下" &&
    saw("assistant", "已核对标签页问题")
  )
    return select("apply");
  if (request === "只描述这两张截图") return "**当前执行状态： **已收到图片";
}

// The second turn must have the same bounded evidence in the routing and
// execution requests. Never accept a leaked file result as proof of a reread.
function interruptedProject(messages, res) {
  const original = "修改示例值并运行检查";
  const followup = "接着上次的事，只核对文件现状，别再修改或运行命令。";
  const boundary = messages.findLastIndex(
    (m) => m.role === "user" && [original, followup].includes(m.content),
  );
  const system = messages[0].content;
  const resumed = messages[boundary]?.content === followup;
  const deciding = system.includes("leysena_tool");
  const action = (value) => stream(res, JSON.stringify(value));
  const fail = (reason) =>
    deciding
      ? stream(res, reason)
      : action({ action: "finish", message: reason });
  if (boundary < 1) return fail("缺少原始用户输入");
  if (resumed) {
    const history = messages.slice(1, boundary);
    const previous = history[0]?.content;
    let receipts;
    try {
      receipts = JSON.parse(history[1].content.split("\n")[1]);
    } catch {
      return fail("缺少上轮回执");
    }
    const confirmed = (tool, outcome) =>
      Array.isArray(receipts) &&
      receipts.some(
        (r) => r.tool === tool && r.outcome === outcome && r.count === 1,
      );
    if (
      history.length !== 2 ||
      history[0].role !== "user" ||
      history[1].role !== "assistant" ||
      !previous.includes(original) ||
      !previous.includes("stopped") ||
      !confirmed("read_file", "done") ||
      !confirmed("replace_text", "applied") ||
      !confirmed("run_command", "unconfirmed") ||
      /demo\.rs|smoke-applied|never-replay|before|私有步骤/.test(
        JSON.stringify(history),
      )
    )
      return fail("上轮中断证据不完整或带有原始操作数据");
  }
  if (deciding) {
    const ticket = system.match(/"ticket"\s*:\s*"([0-9a-f]{32})"/)?.[1];
    if (!ticket || boundary !== messages.length - 1)
      return fail("模型选择请求无效");
    return action({ leysena_tool: resumed ? "inspect" : "apply", ticket });
  }
  const turns = messages.slice(boundary + 1);
  const latest = messages.at(-1).content;
  if (!turns.length)
    return action({
      action: "read_file",
      title: "私有步骤读取",
      path: "demo.rs",
    });
  if (resumed) {
    if (turns.length !== 2 || !latest.includes("smoke-applied"))
      return fail("未从当前工作区读到之前的修改");
    return action({
      action: "finish",
      message: "已回读并核实修改，先前命令的结果未确认。",
    });
  }
  if (turns.length === 2 && latest.includes("before"))
    return action({
      action: "replace_text",
      title: "私有步骤修改",
      path: "demo.rs",
      old: "before",
      new: "smoke-applied",
    });
  if (turns.length === 4 && latest.includes("applied"))
    return action({
      action: "run_command",
      title: "私有步骤检查",
      command: "echo never-replay",
    });
  return fail("不应执行待审批的操作");
}

const failedOnce = new Set();
export function mockProjectDecision(data, res) {
  if (data.model === "chat-retry" || data.model === "chat-recovery") {
    const input = data.messages.at(-1).content;
    if (input === "模拟用量记录失败")
      return stream(res, "这条短回复需要完整保留");
    if (
      data.messages.filter((message) => message.role === "user").length !== 1
    ) {
      res.writeHead(400);
      res.end("duplicate user message on retry");
      return true;
    }
    if (!failedOnce.delete(input)) {
      failedOnce.add(input);
      if (data.model === "chat-recovery") {
        const chunk = (content) =>
          res.write(
            "data: " +
              JSON.stringify({ choices: [{ delta: { content } }] }) +
              "\n\n",
          );
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        chunk("第一段");
        const second = setTimeout(() => chunk("🌍"), 300);
        const third = setTimeout(() => chunk("第三段"), 800);
        res.on("close", () => {
          clearTimeout(second);
          clearTimeout(third);
        });
        return true;
      }
      res.writeHead(502);
      res.end("fixture gateway failure");
      return true;
    }
    return stream(res, "已收到原始请求");
  }
  if (data.model === "project-interrupted")
    return interruptedProject(data.messages, res);
  const system = data.messages?.[0]?.content;
  const content = data.messages?.at(-1)?.content;
  if (content === discussion) discussionCalls++;
  if (typeof system !== "string") return false;
  if (
    data.model === "offline-test" &&
    typeof content === "string" &&
    content.includes(selectedEdit) &&
    !system.includes("leysena_tool")
  ) {
    if (!content.includes("demo.rs") || !content.includes("before")) {
      res.writeHead(400);
      res.end("Selected source missing from the generation request");
      return true;
    }
    return stream(
      res,
      JSON.stringify({
        changes: [{ path: "demo.rs", content: "after" }],
      }),
    );
  }
  if (
    data.model === "offline-test" &&
    content === records &&
    !system.includes("leysena_tool") &&
    system.includes("完整 Markdown 表格")
  )
    return stream(
      res,
      "| 货品 | 件数 |\n| --- | --- |\n| 青竹 | 6 |\n| 白桦 | 9 |",
    );
  if (!system.includes("leysena_tool")) return false;
  const ticket = system.match(/"ticket"\s*:\s*"([0-9a-f]{32})"/)?.[1];
  const request = Array.isArray(content)
    ? content.find((part) => part.type === "text")?.text
    : content;
  // The decision protocol also accompanies ordinary conversations. Unrelated
  // cases must continue through their original model-specific fixtures.
  if (typeof request !== "string") return false;
  const targeted =
    (data.model === "offline-test" &&
      ([
        discussion,
        directTask,
        repackageTask,
        boundBuild,
        delivery,
        records,
        lookup,
        discussSchedule,
        newSchedule,
        temporarySchedule,
      ].includes(request) ||
        request.includes(selectedEdit) ||
        request.startsWith(temporarySchedule + "\n") ||
        request.startsWith(packageTask + "\n"))) ||
    (data.model === "project-screens" &&
      [
        "帮我重新打包",
        boundBuild,
        draftCommand,
        "理论上为什么两个地址只打开了浏览器一个tab",
        "继续",
        "继续修改",
        "这个问题你解决一下，还有就是图片二的这个太占位置了，你优化一下",
        "只描述这两张截图",
      ].includes(request)) ||
    (data.model === "web-exports" && request.includes(exportUrl));
  if (!targeted) return false;
  const reply =
    ticket &&
    decision(data, request, (tool) =>
      JSON.stringify({ leysena_tool: tool, ticket }),
    );
  if (!reply) {
    res.writeHead(400);
    res.end("Unexpected project decision request or missing history");
    return true;
  }
  return stream(res, reply);
}

function stream(res, reply) {
  const delta = (text) =>
    "data: " +
    JSON.stringify({ choices: [{ delta: { content: text } }] }) +
    "\n\n";
  // Split inside the marker so a partial control frame cannot appear in chat.
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  res.write(delta(reply.slice(0, 7)));
  setTimeout(
    () =>
      res.end(
        delta(reply.slice(7)) +
          'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":5,"completion_tokens":3}}\n\ndata: [DONE]\n\n',
      ),
    20,
  );
  return true;
}
