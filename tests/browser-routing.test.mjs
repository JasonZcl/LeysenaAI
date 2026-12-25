import test from "node:test";
import assert from "node:assert/strict";
import { manualScope, projectConversationPayload } from "../src/actions.ts";
import {
  assertDecisionInput,
  boundProject,
  inputFor,
} from "./decision-input.mjs";

const requests = {
  "old web tasks and project follow-ups": [
    "我登录好了",
    "我已经登录了，继续导出",
    "把网页保存下来",
    "请把下载的源码解压打包",
    "把这些 HTML 打包",
    "继续验证下载的网页",
    "打开 https://example.org 并点击登录",
    "重新打包我的项目并运行测试",
    "帮我在这个项目里重新打包",
    "帮我重新打包",
    "重新打包项目",
    "继续修复代码",
    "修复 https://example.org 的下载按钮",
  ],
  "links containing filenames, commands or search parameters": [
    "https://example.org/file.ts",
    "https://www.example.org/?q=修复代码",
    "https://example.org/?q=阅读网页",
    "不要下载 https://example.org/index.ts",
    "www.example.org/file.ts",
  ],
  "standalone addresses and edits after a browser session": [
    "https://example.org/",
    "点击修改按钮并填写表单",
    "运行测试并修改 src/main.ts",
    "继续执行",
  ],
  "interactive operations, local hosts and destructive labels": [
    "用浏览器打开 https://example.org/ 并点击删除按钮",
    "在浏览器里填写表单并点击提交",
    "用独立浏览器预览 http://localhost:5173/",
    "打开 http://127.0.0.1:3000/ 检查首页",
    "访问 http://[::1]:8080/ 验证页面",
    "Use the browser to open https://example.org/ and click submit",
    "用浏览器打开 https://example.org/src/main.ts?command=run#fix",
  ],
  "unbound conversations and manual web choices": [
    "用浏览器打开 https://example.org/ 并滚动页面",
  ],
  "exports, neighboring Chinese text and code-shaped URLs": [
    "https://stitch.google.com/projects/123把这个地址的页面给我导出HTML。你可以在这个app上面开发一个浏览器访问功能就像codex一样。开始干活吧",
    "下载 https://example.org/design 网页源文件",
    "https://example.org/ 将这个网页保存为 HTML",
    "继续",
    "你好",
    "https://example.org/download/export",
    "告诉我如何下载 https://example.org/",
    "不要下载 https://example.org/",
    "不要联网，导出 https://example.org/",
    "阅读 https://example.org/ 并总结",
  ],
  "page summaries and browser questions": [
    "阅读 https://example.org/article 并总结",
    "如何用浏览器打开网页？",
    "为什么浏览器无法打开页面？",
    "How do I use the browser to inspect a page?",
    "https://example.org/open/browser/click",
  ],
  "negations and requests to stay offline": [
    "不要联网，打开 https://example.org/",
    "不用浏览器访问 https://example.org/src/main.ts?command=run",
    "禁止打开 https://example.org/modify/code",
    "不要使用独立浏览器",
    "Do not use the browser to open https://example.org/",
    "Don't visit https://example.org/run/build",
    "不要联网，修复 src/main.ts 中的错误",
  ],
  "short continuations and mixed browser and project requests": [
    "继续",
    "继续执行",
    "继续修改",
    "接着做",
    "continue",
    "修复代码后用浏览器打开 http://localhost:5173/ 验证",
    "只分析代码，不要修改",
  ],
};

const unbound = { ...boundProject, root: "" };
const group = { id: "group", kind: "group" };
for (const [category, texts] of Object.entries(requests)) {
  test("no automatic browser or terminal for " + category, () => {
    for (const body of texts) {
      for (const destination of [undefined, group, unbound, boundProject]) {
        for (const approval of ["ask", "assist", "full", "fullAccess"]) {
          const draft = inputFor(body, {
            previousMode: "web",
            previousRequest: "打开 https://example.org 并下载",
          });
          assert.equal(manualScope(draft, destination), undefined, body);
          assertDecisionInput(body, destination, approval, draft);
          const chat = projectConversationPayload(
            { ...draft, codeAgent: false },
            destination,
            approval,
          );
          assert.equal(chat.autoProject, false, body);
          assert.equal(chat.webPrompt, undefined, body);
          assert.equal(chat.body, body, body);
          assert.equal(chat.agent, false, body);
          assert.equal(chat.tool, "", body);
        }
      }
    }
  });
}

test("the explicit browser is constrained by the current directory even after an edit", () => {
  for (const body of Object.values(requests).flat()) {
    const draft = inputFor(body, {
      tool: "browser",
      paths: ["src/main.ts"],
      previousMode: "apply",
      previousRequest: "运行测试",
      codeAgent: true,
    });
    for (const project of [undefined, group, unbound, boundProject]) {
      assert.equal(
        manualScope(draft, project),
        project === boundProject ? "browser" : "web",
        body,
      );
      assert.equal(
        projectConversationPayload(draft, project, "fullAccess"),
        undefined,
      );
    }
  }
});

test("URL separation is a browser hint and never changes the original prompt", () => {
  const url = "https://stitch.google.com/projects/123";
  const text =
    "把这个地址的页面给我导出HTML。你可以在这个app上面开发一个浏览器访问功能就像codex一样。开始干活吧";
  for (const destination of [undefined, unbound, boundProject]) {
    const payload = assertDecisionInput(url + text, destination, "fullAccess");
    assert.equal(payload.webPrompt, url + " " + text);
    assert.equal(payload.body, url + text);
  }
});

test("web links never replace selected sources, explicit tools or workflows", () => {
  const body = "登录 https://example.org/src/main.ts 然后修改代码";
  for (const selection of [
    { tool: "code", codeAgent: false, paths: ["src/main.ts"] },
    { paths: ["src/main.ts"] },
  ]) {
    const draft = inputFor(body, selection);
    assert.equal(manualScope(draft, boundProject), "selected");
    assert.equal(
      projectConversationPayload(draft, boundProject, "fullAccess"),
      undefined,
    );
  }
  for (const choice of [{ tool: "web" }, { tool: "search" }, { workflow: 2 }]) {
    const draft = inputFor(body, choice);
    assert.equal(manualScope(draft, boundProject), undefined);
    assert.equal(
      projectConversationPayload(draft, boundProject, "fullAccess"),
      undefined,
    );
  }
});
