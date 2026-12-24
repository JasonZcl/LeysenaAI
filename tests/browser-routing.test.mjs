import test from "node:test";
import assert from "node:assert/strict";
import {
  codeRoute,
  declinesWeb,
  projectCodeMode,
  resolveCodeMode,
  wantsPage,
  wantsProjectBrowser,
} from "../src/actions.ts";

const approvals = ["ask", "assist", "fullAccess"];

test("manual browser selection pins browser-only mode regardless of the previous task", () => {
  for (const approval of approvals) {
    for (const last of [undefined, "code", "agent"]) {
      for (const body of [
        "https://example.org/",
        "点击修改按钮并填写表单",
        "运行测试并修改 src/main.ts",
        "继续执行",
      ]) {
        const route = codeRoute(
          {
            body,
            tool: "browser",
            workflow: null,
            paths: ["src/main.ts"],
            codeAgent: true,
          },
          approval,
          true,
          last,
        );
        assert.deepEqual(route, {
          agent: true,
          inherit: false,
          fixedMode: "browser",
        });
      }
    }
  }
});

test("interactive web operations do not authorize project writes or commands", () => {
  for (const body of [
    "用浏览器打开 https://example.org/ 并点击删除按钮",
    "在浏览器里填写表单并点击提交",
    "用独立浏览器预览 http://localhost:5173/",
    "打开 http://127.0.0.1:3000/ 检查首页",
    "访问 http://[::1]:8080/ 验证页面",
    "Use the browser to open https://example.org/ and click submit",
    "用浏览器打开 https://example.org/src/main.ts?command=run#fix",
  ]) {
    assert.equal(wantsProjectBrowser(body), true, body);
    for (const approval of approvals) {
      assert.equal(resolveCodeMode(body, approval, true), "browser", body);
      const route = codeRoute({ body, workflow: null }, approval, true, "agent");
      assert.equal(route?.agent, true, body);
      assert.equal(route?.inherit, true, body);
    }
  }
});

test("browser detection respects project binding, explicit tools and normal chat", () => {
  const body = "用浏览器打开 https://example.org/ 并滚动页面";
  const draft = { body, workflow: null };
  for (const approval of approvals) {
    assert.equal(codeRoute(draft, approval, false, "agent"), undefined);
    assert.equal(
      codeRoute({ ...draft, codeAgent: false }, approval, true, "agent"),
      undefined,
    );
    for (const tool of ["web", "search", "image", "compute"]) {
      assert.equal(
        codeRoute({ ...draft, tool }, approval, true, "agent"),
        undefined,
      );
    }
    assert.equal(
      codeRoute({ ...draft, workflow: 1 }, approval, true, "agent"),
      undefined,
    );
    assert.deepEqual(
      codeRoute({ ...draft, tool: "code", codeAgent: false }, approval, true),
      { agent: false, inherit: false },
    );
  }
  for (const approval of ["ask", "assist"]) {
    assert.equal(codeRoute(draft, approval, true), undefined);
  }
  assert.deepEqual(codeRoute(draft, "fullAccess", true), {
    agent: true,
    inherit: false,
  });
});

test("ordinary page reading and questions do not automatically open a browser", () => {
  const read = "阅读 https://example.org/article 并总结";
  assert.equal(wantsPage(read), true);
  assert.equal(wantsProjectBrowser(read), false);
  assert.equal(codeRoute({ body: read, workflow: null }, "fullAccess", true), undefined);
  for (const body of [
    "如何用浏览器打开网页？",
    "为什么浏览器无法打开页面？",
    "How do I use the browser to inspect a page?",
    "https://example.org/open/browser/click",
  ]) {
    assert.equal(wantsProjectBrowser(body), false, body);
  }
});

test("declining web access cannot fall back to a web reader or project execution", () => {
  for (const body of [
    "不要联网，打开 https://example.org/",
    "不用浏览器访问 https://example.org/src/main.ts?command=run",
    "禁止打开 https://example.org/modify/code",
    "不要使用独立浏览器",
    "Do not use the browser to open https://example.org/",
    "Don't visit https://example.org/run/build",
  ]) {
    assert.equal(declinesWeb(body), true, body);
    assert.equal(wantsProjectBrowser(body), false, body);
    assert.equal(wantsPage(body), false, body);
    for (const approval of approvals) {
      assert.equal(projectCodeMode(body, approval), "inspect", body);
    }
  }
  assert.equal(
    projectCodeMode("不要联网，修复 src/main.ts 中的错误", "fullAccess"),
    "apply",
  );
});

test("short continuations preserve browser scope without granting workspace access", () => {
  for (const approval of approvals) {
    for (const body of ["继续", "继续执行", "继续修改", "接着做", "continue"]) {
      assert.equal(resolveCodeMode(body, approval, true, "browser"), "browser", body);
      assert.equal(resolveCodeMode(body, approval, false, "browser"), "inspect", body);
    }
  }
  assert.equal(
    resolveCodeMode("修复代码后用浏览器打开 http://localhost:5173/ 验证", "fullAccess", true),
    "apply",
  );
  assert.equal(
    resolveCodeMode("只分析代码，不要修改", "fullAccess", true, "browser"),
    "inspect",
  );
});
