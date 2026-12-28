// Deliberately leave one parent SSE response unfinished. The client must
// supersede it in the same turn and send the newly scoped request exactly once.
let routing = 0;
let parents = 0;
let staleStarted = false;
let staleClosed = false;
let finished = false;
const next = [];
const commandGoal = "运行单次检查";
const stopGoal = "暂停后取消检查";
let command;
let launches = 0;
let commandReplies = 0;

export function steeringProbe(name, res) {
  // The local command holds this HEAD request open. Wait for a correction
  // before releasing it so the test exercises a tool that really started.
  if (name === "command") {
    launches++;
    command = res;
    res.on("close", () => {
      if (command === res) command = undefined;
    });
    return;
  }
  if (name === "started" || name === "release") {
    const live =
      command && !command.destroyed && launches === 1 && !commandReplies;
    if (name === "release" && live) command.end();
    res.writeHead(live ? 200 : 409);
    return res.end();
  }
  const ready =
    name === "stream"
      ? staleStarted
      : name === "ok" &&
        staleClosed &&
        finished &&
        routing === 1 &&
        parents === 5 &&
        next.join() === "核对甲,核对乙";
  res.writeHead(ready ? 200 : 409);
  res.end();
}

export function mockSteering({ messages }, res) {
  const chunk = (content, finish_reason) =>
    "data: " +
    JSON.stringify({
      choices: [{ delta: { content }, finish_reason }],
      usage: { prompt_tokens: 9, completion_tokens: 7 },
    }) +
    "\n\n";
  const reply = (value) =>
    res.end(
      chunk(typeof value === "string" ? value : JSON.stringify(value), "stop") +
        "data: [DONE]\n\n",
    );
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  const goal = "检查并修改示例文件";
  const system = messages[0].content;
  const current = messages.at(-1).content;
  const ticket = system.match(/"ticket"\s*:\s*"([0-9a-f]{32})"/)?.[1];
  const finish = (message) => reply({ action: "finish", message });
  if (ticket) {
    if (current === commandGoal || current === stopGoal)
      return reply({ leysena_tool: "apply", ticket });
    if (
      (Array.isArray(current) ? current[0].text : current) === goal &&
      ++routing === 1
    )
      return reply({ leysena_tool: "apply", ticket });
    if (finished && ["核对甲", "核对乙"].includes(current)) {
      const history = JSON.stringify(messages.slice(1, -1));
      if (
        !history.includes("请再次读取核实") ||
        !history.includes("文件保持原样") ||
        history.includes("image_url") ||
        history.includes("stale-proposal")
      )
        return reply("后续历史发生泄露或丢失");
      next.push(current);
      return reply("已完成" + current);
    }
    return reply("不应重复选择工具");
  }
  const request = messages[1].content;
  const text = Array.isArray(request) ? request[0].text : request;
  if (text === commandGoal || text === stopGoal) {
    return reply({
      action: "run_command",
      title: "只检查一次",
      command:
        "node -e \"require('node:http').request('http://127.0.0.1:42971/steering/command',{method:'HEAD'},r=>{r.resume();console.log('completed-once')}).end()\"",
      timeout_secs: 15,
    });
  }
  if (text.startsWith(commandGoal)) {
    const output = messages.at(-1).content;
    return finish(
      ++commandReplies === 1 &&
        launches === 1 &&
        text.includes("请仅总结结果") &&
        output.includes("completed-once") &&
        output.includes('"exit_code":0')
        ? "检查已完成一次。"
        : "命令结果丢失或被重复执行",
    );
  }
  const read = { action: "read_file", path: "demo.rs", title: "读取示例文件" };
  const evidence = messages.slice(2);
  const before = evidence.filter(
    (m) => m.role === "user" && m.content.includes("before"),
  ).length;
  if (!text.startsWith(goal) || !system.includes("项目操作协议"))
    return finish("丢失原始要求或任务范围");
  if (++parents === 1 && text === goal && !evidence.length) return reply(read);
  if (parents === 2 && text === goal && before === 1) {
    return reply({
      action: "replace_text",
      path: "demo.rs",
      old: "before",
      new: "stale-proposal",
      title: "等待用户确认的修改",
    });
  }
  if (
    !text.includes("暂不修改") ||
    text.indexOf("保留原始值") <= text.indexOf("暂不修改") ||
    text.split("暂不修改").length !== 2 ||
    text.split("保留原始值").length !== 2 ||
    !text.includes("来自追问的文字附件") ||
    !Array.isArray(request) ||
    request.filter((part) => part.type === "image_url").length !== 2 ||
    /stale-proposal|核对甲|核对乙|核对旧值|other-draft/.test(
      JSON.stringify(messages),
    )
  )
    return finish("补充内容不完整、重复或带入了过期请求");
  if (
    parents === 3 &&
    before === 1 &&
    evidence.length === 2 &&
    !text.includes("请再次读取核实")
  ) {
    staleStarted = true;
    res.on("close", () => {
      staleClosed = true;
    });
    res.write(chunk('{"action":"finish","message":"不应显示的半段回复'));
    return;
  }
  if (
    !text.includes("请再次读取核实") ||
    text.split("请再次读取核实").length !== 2
  )
    return finish("遗漏流式生成期间的补充");
  if (parents === 4 && before === 1 && evidence.length === 2)
    return reply(read);
  if (parents === 5 && before === 2 && evidence.length === 4) {
    finished = true;
    return reply({
      action: "finish",
      message: "已按新要求回读，文件保持原样。",
    });
  }
  return finish("旧步骤被重复执行或文件发生变化");
}
