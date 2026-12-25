import JSZip from "jszip";
const url = "http://127.0.0.1:42971/web-export/123";
export async function exportPage(req, res) {
  if (req.url.endsWith(".zip")) {
    const zip = new JSZip();
    for (let name = 1; name <= 29; name++)
      zip.file(
        name + ".html",
        "<!doctype html><html><head><title>" +
          name +
          "</title></head><body><h1>Design " +
          name +
          "</h1></body></html>",
      );
    res.writeHead(200, {
      "Content-Type": "application/zip",
      "Content-Disposition": 'attachment; filename="screens.zip"',
    });
    return res.end(await zip.generateAsync({ type: "nodebuffer" }));
  }
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(
    '<!doctype html><title>Design</title><main><h1>private-fixture</h1><a download="screens.zip" href="/web-export/screens.zip">下载设计</a></main>',
  );
}

export function webExportModel({ messages }, res) {
  const current = messages.at(-1).content;
  const system = messages[0].content;
  const count = messages.filter(
    (m) => m.role === "assistant" && m.content.startsWith("{"),
  ).length;
  let content = "网页测试就绪";
  if (system.includes("项目操作协议")) {
    const finish = (message) => ({ action: "finish", message });
    try {
      const outputs = messages
        .filter(
          (m) =>
            m.role === "user" && m.content.startsWith("LeysenaAI 工具执行结果"),
        )
        .map((m) => JSON.parse(m.content.slice(m.content.indexOf("{"))));
      const page = outputs[6]?.path;
      const browser = (op, args = {}) => ({
        action: "browser",
        op,
        title: "网页 · " + op,
        ...args,
      });
      const task = (op, path) => ({
        action: "artifacts",
        op,
        path,
        title: "文件 · " + op,
      });
      const actions = [
        finish("当前对话没有浏览器权限。"),
        browser("open", { url }),
        browser("snapshot"),
        browser("login"),
        browser("save_html"),
        browser("snapshot"),
        browser("download", { id: 1 }),
        task("extract", outputs[5]?.path),
        task("verify", page),
        task("index", page),
        task("zip", page),
        finish(
          outputs[7]?.browser?.loaded === 29 && outputs[9]?.bytes > 0
            ? "已导出并核对29页"
            : "验证未通过",
        ),
      ];
      if (
        !system.includes("网页导出与交付") ||
        system.includes("run_command") ||
        !messages.some(
          (m) =>
            m.role === "user" &&
            typeof m.content === "string" &&
            m.content.startsWith(url + " 把"),
        ) ||
        (count === 1 && !current.includes("尚未调用任何工具"))
      )
        throw Error("protocol");
      content = JSON.stringify(actions[count]);
    } catch {
      content = JSON.stringify(finish("未获得网页任务协议"));
    }
  }
  const send = () => {
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.end(
      "data: " +
        JSON.stringify({
          choices: [{ delta: { content }, finish_reason: "stop" }],
        }) +
        "\n\ndata: [DONE]\n\n",
    );
  };
  if (count === 2) setTimeout(send, 400);
  else send();
}
