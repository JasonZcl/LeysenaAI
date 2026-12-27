// Offline model fixture. Hold both first responses open until the desktop has
// observed them. A sequential implementation cannot pass this barrier.
const checks = [
  { name: "示例检查", task: "读取示例文件的初始值" },
  { name: "组件检查", task: "核对设置组件的导出" },
];
const blocked = [
  { name: "写入测试", task: "验证只读边界一" },
  { name: "命令测试", task: "验证只读边界二" },
  { name: "嵌套测试", task: "验证只读边界三" },
];
const cancelled = [
  { name: "等待甲", task: "等待中止信号甲" },
  { name: "等待乙", task: "等待中止信号乙" },
];
const series = (prefix) =>
  Array.from({ length: 7 }, (_, i) => ({
    name: prefix + (i + 1),
    task: prefix + (i + 1) + " 独立检查目录",
  }));
const batch = series("排队检查");
const stopBatch = series("取消检查");
const repeated = [
  { name: "反复读取检查", task: "交替读取两份源码并汇总已有证据" },
];
const repeatedReport =
  "已核实 demo.rs 初始值 before，设置组件返回 null。尚未进行修改或运行测试。";
const plans = new Map([
  ["子任务并行核对", checks],
  ["子任务权限核对", blocked],
  ["子任务中止核对", cancelled],
  ["七项并发核对", batch],
  ["排队中止核对", stopBatch],
  ["子任务重复读取收尾核对", repeated],
]);
const reports = ["示例初始值是 before", "设置组件返回 null"];
const pending = new Map();
let afterPause = 0;
let rejectedCalls = 0;
let stopCalls = 0;
let batchCalls = 0;
let cancelledBatchCalls = 0;

function answer(res, reply) {
  const event = JSON.stringify({
    choices: [
      { delta: { content: JSON.stringify(reply) }, finish_reason: "stop" },
    ],
    usage: { prompt_tokens: 8, completion_tokens: 4 },
  });
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  res.end("data: " + event + "\n\ndata: [DONE]\n\n");
}

export function subagentProbe(action, res) {
  const ready = (tasks) => tasks.every(({ task }) => pending.has(task));
  let ok = false;
  if (action === "parallel") ok = ready(checks);
  if (action === "release" && ready(checks)) {
    answer(pending.get(checks[0].task), {
      action: "list_files",
      title: "列出文件",
    });
    answer(pending.get(checks[1].task), {
      action: "search",
      title: "定位组件",
      query: "AppSettings",
    });
    ok = true;
  }
  if (action === "paused") ok = afterPause === 0;
  if (action === "cancelling") ok = ready(cancelled);
  if (action === "cancelled") ok = stopCalls === 2 && pending.size === 0;
  // Release the third slot first, then the sixth. The parent must keep the
  // original task order even though these two children finish out of order.
  const slots = (...indices) =>
    pending.size === indices.length && ready(indices.map((i) => batch[i - 1]));
  const release = (index) =>
    answer(pending.get(batch[index - 1].task), {
      action: "list_files",
      title: "核对目录",
    });
  if (action === "batch-five") ok = batchCalls === 5 && slots(1, 2, 3, 4, 5);
  if (action === "batch-release-third" && slots(1, 2, 3, 4, 5)) {
    release(3);
    ok = true;
  }
  if (action === "batch-paused") ok = batchCalls === 5 && slots(1, 2, 4, 5);
  if (action === "batch-six") ok = batchCalls === 7 && slots(1, 2, 4, 5, 6);
  if (action === "batch-release-sixth" && slots(1, 2, 4, 5, 6)) {
    release(6);
    ok = true;
  }
  if (action === "batch-seven") ok = batchCalls === 9 && slots(1, 2, 4, 5, 7);
  if (action === "batch-release-all" && slots(1, 2, 4, 5, 7)) {
    [7, 5, 4, 2, 1].forEach(release);
    ok = true;
  }
  if (action === "batch-cancelling")
    ok =
      cancelledBatchCalls === 5 &&
      pending.size === 5 &&
      ready(stopBatch.slice(0, 5));
  if (action === "batch-cancelled")
    ok = cancelledBatchCalls === 5 && pending.size === 0;
  res.writeHead(ok ? 200 : 409);
  res.end();
}

function result(messages) {
  const current = messages.at(-1).content;
  if (!current.includes("LeysenaAI 工具执行结果"))
    throw Error("missing tool output");
  return JSON.parse(current.slice(current.indexOf("{")));
}

function child(messages, res) {
  const task = messages[1]?.content;
  if (task === repeated[0].task) {
    const reads = (messages.length - 2) / 2;
    if (reads < 5) {
      if (messages[0].content.includes("现在只提交 finish"))
        throw Error("child asked to summarize before repeated observations");
      return answer(res, {
        action: "read_file",
        title: "交替读取源码",
        path: reads % 2 ? "src/AppSettings.tsx" : "demo.rs",
      });
    }
    if (
      reads !== 5 ||
      !messages[0].content.includes("现在只提交 finish") ||
      !messages[3].content.includes("before") ||
      !messages[5].content.includes("AppSettings")
    )
      throw Error("missing bounded summary or original evidence");
    return answer(res, { action: "finish", message: repeatedReport });
  }
  const i = checks.findIndex((entry) => entry.task === task);
  const denied = blocked.findIndex((entry) => entry.task === task);
  const stop = cancelled.some((entry) => entry.task === task);
  const queued = batch.find((entry) => entry.task === task);
  const stopping = stopBatch.some((entry) => entry.task === task);
  if (i === -1 && denied === -1 && !stop && !queued && !stopping)
    throw Error("unexpected child context");
  if (messages[1].role !== "user" || messages.length % 2)
    throw Error("unexpected child history");
  if (denied !== -1) {
    rejectedCalls++;
    if (messages.length !== 2) throw Error("retried a rejected action");
    return answer(
      res,
      [
        {
          action: "write_file",
          title: "写入测试",
          path: "child-denied.rs",
          content: "denied",
        },
        {
          action: "run_command",
          title: "命令测试",
          command: 'node -e "console.log(42)"',
        },
        { action: "delegate", title: "嵌套测试", tasks: checks },
      ][denied],
    );
  }
  if (stop) stopCalls++;
  if (stopping) cancelledBatchCalls++;
  if (queued) batchCalls++;
  if (messages.length === 2) {
    if (pending.has(task)) throw Error("duplicate child request");
    pending.set(task, res);
    res.once("close", () => pending.delete(task));
    return;
  }
  if (stop || stopping) throw Error("cancelled child resumed");
  const output = result(messages);
  if (queued) {
    if (messages.length !== 4 || !output.files?.includes("demo.rs"))
      throw Error("missing batch directory result");
    return answer(res, { action: "finish", message: queued.name + "完成" });
  }
  afterPause++;
  const path = i === 0 ? "demo.rs" : "src/AppSettings.tsx";
  if (messages.length === 4) {
    if (
      i === 0
        ? !output.files?.includes(path)
        : !output.matches?.some((m) => m.path === path && m.line === 1)
    )
      throw Error("child did not receive its own list/search result");
    return answer(res, { action: "read_file", title: "读取 " + path, path });
  }
  if (
    messages.length !== 6 ||
    output.path !== path ||
    output.content !==
      (i === 0 ? "before" : "export const AppSettings = () => null;")
  )
    throw Error("child did not receive its own file contents");
  return answer(res, { action: "finish", message: reports[i] });
}

export function mockSubagents({ messages }, res) {
  try {
    const system = messages[0].content;
    if (system.includes("你是 LeysenaAI 的只读子智能体"))
      return child(messages, res);
    const tasks = plans.get(messages[1]?.content);
    if (!tasks) throw Error("unknown parent task");
    const deny = tasks === blocked;
    if (system.includes("leysena_tool")) {
      const ticket = system.match(/"ticket"\s*:\s*"([0-9a-f]{32})"/)?.[1];
      if (!ticket) throw Error("missing decision ticket");
      return answer(res, { leysena_tool: deny ? "apply" : "inspect", ticket });
    }
    if (!system.includes("delegate")) throw Error("delegation unavailable");
    if (messages.length === 2)
      return answer(res, { action: "delegate", title: "并行检查", tasks });
    if (deny && messages.length === 6) {
      if (
        rejectedCalls !== 3 ||
        !messages.at(-1).content.includes("未重复派发")
      )
        throw Error("failed batch was dispatched twice");
      return answer(res, {
        action: "finish",
        message: "三项越权请求均已拦截",
      });
    }
    const output = result(messages);
    if (tasks === repeated) {
      const report = output.children?.[0];
      if (
        messages.length !== 4 ||
        output.ok !== true ||
        output.children.length !== 1 ||
        report.state !== "done" ||
        report.steps !== 5 ||
        !report.result.includes("连续读取未获得新信息") ||
        !report.result.includes(repeatedReport)
      )
        throw Error("parent did not receive the bounded investigation report");
      return answer(res, {
        action: "finish",
        message: "已收到收尾报告，已有证据和未验证事项均已保留",
      });
    }
    if (
      messages.length !== 4 ||
      tasks === cancelled ||
      tasks === stopBatch ||
      output.ok !== !deny ||
      output.children?.length !== tasks.length ||
      (tasks === batch
        ? batchCalls !== 14
        : deny
          ? rejectedCalls !== 3
          : afterPause !== 4)
    )
      throw Error("wrong number of subagent requests or results");
    for (const [i, entry] of tasks.entries()) {
      const item = output.children[i];
      if (
        !item?.id ||
        item.name !== entry.name ||
        item.state !== (deny ? "failed" : "done") ||
        item.steps !== (tasks === batch ? 1 : deny ? 0 : 2) ||
        !item.result ||
        (!deny &&
          item.result !== (tasks === batch ? entry.name + "完成" : reports[i]))
      )
        throw Error("unexpected subagent report for " + entry.name);
    }
    // Renaming and reordering an unsuccessful batch provides no new work.
    if (deny)
      return answer(res, {
        action: "delegate",
        title: "再检查一次",
        tasks: [...tasks].reverse().map(({ task }, i) => ({
          name: "复核" + i,
          task,
        })),
      });
    return answer(res, {
      action: "finish",
      message: tasks === batch ? "七项检查按分工顺序汇总" : reports.join("，"),
    });
  } catch (error) {
    answer(res, {
      action: "finish",
      message: "子任务验证失败 " + error.message,
    });
  }
}
