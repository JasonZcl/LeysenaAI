import JSZip from "jszip";
const url = "http://127.0.0.1:42971/web-export/123";
const restricted = new URL("/web-export/private", url).href;
export async function exportPage(req, res) {
  if (req.url === "/web-export/private") {
    res.writeHead(302, {
      Location: "/web-export/login?key=private-fixture-token#secret",
    });
    return res.end();
  }
  if (req.url.startsWith("/web-export/login")) {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    return res.end(
      '<title>Sign in</title><form>private-fixture-auth<input type="password"></form>',
    );
  }
  if (req.url.endsWith(".zip")) {
    const zip = new JSZip();
    for (let name = 1; name <= 29; name++)
      zip.file(
        "design/page_" + name + "/code.html",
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
  if (req.url.startsWith("/web-export/options")) {
    return res.end(`<!doctype html><meta charset="utf-8"><title>Options</title>
      <div id="picker"></div>
      <script>
        const root = document.querySelector("#picker").attachShadow({mode:"open"});
        root.innerHTML = '<section role="region" aria-label="Export"><button id="all"><span aria-hidden="true">private-fixture-icon</span>Select all</button>' +
          '<button id="zip" disabled><i aria-hidden="true"></i>Export</button><span>ZIP</span><span id="count"></span>' +
          '<input type="password" value="private-fixture-secret" hidden></section>';
        root.getElementById('all').onclick = () => {
          root.getElementById('count').textContent = '29 screens';
          root.getElementById('zip').disabled = false;
        };
        root.getElementById("zip").onclick = async () => {
          const blob = await (await fetch('/web-export/screens.zip')).blob();
          const a = document.createElement("a");
          a.href = URL.createObjectURL(blob);
          a.download = 'screens.zip';
          a.click();
          setTimeout(()=>URL.revokeObjectURL(a.href),1500);
        };
      </script>`);
  }
  res.end(`<!doctype html><title>Design</title>
    <main><h1>private-fixture</h1>
      <button onclick="showExport()">Export</button><div id="menu"></div>
    </main>
    <script>
      function showExport() {
        const menu = document.querySelector("#menu");
        if(menu.firstChild) return;
        const panel = document.createElement('iframe');
        panel.style = "width:96%;height:110px";
        panel.src = '/web-export/options?private-fixture-frame=hidden';
        menu.append(panel);
        const hidden = document.createElement("iframe");
        hidden.sandbox = "";
        hidden.style = "height:30px";
        hidden.srcdoc = '<button>private-fixture-denied</button>';
        menu.append(hidden);
        window.open('/web-export/popup','_blank');
      }
    </script>`);
}

export function webExportModel({ messages }, res) {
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
      const page = outputs[11]?.path;
      const find = (i, label, region) =>
        outputs[i]?.elements?.find(
          (e) => e.label === label && e.region === region,
        )?.id;
      const options = JSON.stringify(outputs[9] || {});
      const check =
        outputs[4]?.reused &&
        outputs[4]?.tabId === 1 &&
        outputs[9]?.visibleFrames === 1 &&
        outputs[9]?.inaccessibleFrames === 1 &&
        !/private-fixture-(denied|frame|secret|icon)/.test(options) &&
        outputs[9]?.text?.includes("29 screens");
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
      const follow = messages
        .filter(
          (m) =>
            m.role === "user" &&
            typeof m.content === "string" &&
            m.content.startsWith(url + " 复查"),
        )
        .at(-1)?.content;
      const actions = follow?.includes("授权跳转")
        ? [
            browser("open", { url: restricted }),
            browser("snapshot"),
            browser("login"),
            browser("login"),
            browser("open", { url: new URL("/", url).href }),
            browser("open", { url: restricted }),
            finish(
              /private-fixture-(auth|token)/.test(JSON.stringify(outputs))
                ? "敏感数据错误"
                : "登录页已保留",
            ),
          ]
        : follow?.includes("恢复登录页")
          ? [
              browser("open", { url: restricted }),
              finish(outputs[0]?.reused ? "已恢复登录页" : "重复打开"),
            ]
          : follow
            ? [
                browser("open", { url }),
                browser("snapshot"),
                follow.includes("等待")
                  ? browser("login")
                  : finish(
                      outputs[0]?.reused &&
                        outputs[1]?.text?.includes("29 screens")
                        ? "原页面仍在"
                        : "新的页面",
                    ),
              ]
            : [
                browser("open", { url }),
                browser("snapshot"),
                browser("login"),
                browser("save_html"),
                browser("open", { url }),
                browser("snapshot"),
                browser("click", { id: find(5, "Export", undefined) }),
                browser("snapshot"),
                browser("click", { id: find(7, "Select all", "Export") }),
                browser("snapshot"),
                browser("download", { id: find(9, "Export", "Export") }),
                task("extract", outputs[10]?.path),
                task("verify", page),
                task("index", page),
                task("zip", page),
                finish(
                  check &&
                    outputs[12]?.browser?.loaded === 29 &&
                    outputs[14]?.bytes > 0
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
            (m.content.startsWith(url + " 把") ||
              m.content.startsWith(url + " 复查")),
        )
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
  if (count === 1 || count === 7) setTimeout(send, 400);
  else send();
}
