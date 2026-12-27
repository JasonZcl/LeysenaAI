let warned;
let calls = 0;
function reply(res, step) {
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  res.end(
    "data: " +
      JSON.stringify({
        choices: [
          { delta: { content: JSON.stringify(step) }, finish_reason: "stop" },
        ],
      }) +
      "\n\ndata: [DONE]\n\n",
  );
}
export function finishReads(res) {
  res.writeHead(warned ? 200 : 409);
  if (warned) {
    reply(warned, {
      action: "finish",
      message: "已核实入口文件，不再重复读取。",
    });
    warned = undefined;
  }
  res.end();
}
export function mockReadProgress(data, res) {
  if (++calls > 15)
    return reply(res, { action: "finish", message: "出现无限循环" });
  if (
    data.messages[1].content === "重复后调整" &&
    data.messages.at(-1).content.startsWith("【进度提醒】")
  ) {
    warned = res;
    return;
  }
  reply(res, {
    action: "read_file",
    title: "再次检查 " + calls,
    path: "demo.rs",
  });
}
