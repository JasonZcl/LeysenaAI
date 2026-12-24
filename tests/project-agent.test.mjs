import test from "node:test";
import assert from "node:assert/strict";
import {
  codeContinuation,
  continuesCodeTask,
  codeMode,
  projectCodeMode,
  resolveCodeMode,
  inheritsProjectAgent,
  requireCodeContext,
  projectCommandResult,
  projectStepOutput,
} from "../src/actions.ts";

test("full access treats project problem reports and goals as direct work", () => {
  for (const body of [
    "这个明显有bug",
    "帮我解决这些问题",
    "我觉得可以直接改",
    "按钮点了没反应",
    "把侧栏换成深色",
    "检查并修复登录问题",
    "分析问题并解决",
    "The send button is broken",
    "Review and fix the failing tests",
  ]) {
    assert.equal(resolveCodeMode(body, "fullAccess", true), "apply", body);
  }
  for (const policy of ["ask", "assist", "full"]) {
    assert.equal(resolveCodeMode("这个明显有bug", policy, true), "inspect");
    assert.equal(resolveCodeMode("帮我解决这些问题", policy, true), "inspect");
    assert.equal(
      resolveCodeMode("直接改", policy, false, "preview"),
      "preview",
    );
  }
});

test("full access keeps questions, read-only requests and explicit previews scoped", () => {
  for (const agent of [false, true]) {
    for (const body of [
      "只检查，不要修改",
      "为什么会报错？",
      "这个问题怎么解决",
      "这个 bug 怎么办",
      "请检查代码是否需要修改",
      "帮我分析这次更新的内容",
      "review this commit",
      "请勿对这些文件做任何修改",
      "谢谢",
      "不要写回文件",
      "只读",
      "Please review without changing any files",
      "",
    ]) {
      assert.equal(
        resolveCodeMode(body, "fullAccess", agent, "apply"),
        "inspect",
        body,
      );
    }
    for (const body of [
      "先看差异",
      "先预览修改",
      "请等我确认再修改",
      "先等我批准再修改",
      "只出方案，修复这个函数",
    ]) {
      assert.equal(
        resolveCodeMode(body, "fullAccess", agent, "apply"),
        "preview",
        body,
      );
    }
  }
});

test("direct follow-ups reuse the prior file scope and override its earlier preview", () => {
  for (const agent of [false, true]) {
    for (const previous of ["inspect", "preview", "apply"]) {
      for (const body of [
        "我觉得可以直接改",
        "可以直接改吧",
        "按这个方案做",
        "直接写回",
      ]) {
        assert.equal(
          continuesCodeTask(agent ? "agent" : "code", "", undefined, body),
          true,
        );
        assert.equal(
          resolveCodeMode(body, "fullAccess", agent, previous),
          "apply",
          body,
        );
      }
      assert.equal(
        resolveCodeMode("继续", "fullAccess", agent, previous),
        previous,
      );
    }
  }
  assert.equal(continuesCodeTask("code", "", false, "我觉得可以直接改"), false);
  assert.equal(
    continuesCodeTask("code", "search", undefined, "我觉得可以直接改"),
    false,
  );
  assert.equal(resolveCodeMode("运行测试", "fullAccess", false), "inspect");
});

test("project continuation preserves read-only and preview scopes", () => {
  for (const previous of ["inspect", "preview", "apply"])
    for (const message of ["继续", "继续做", "接着做", "continue"])
      assert.equal(codeContinuation(message, previous), previous);
  assert.equal(codeContinuation("继续", "unknown"), "inspect");
});

test("explicit project execution covers terminal and file lifecycle requests", () => {
  for (const message of [
    "运行测试",
    "继续运行测试",
    "安装依赖",
    "构建项目",
    "删除文件 src/old.ts",
    "重命名文件",
    "移动这个文件到 src",
    "Git提交这些改动",
    "git 推送到 origin",
    "Run the tests",
    "Install project dependencies",
    "Build this project",
    "Delete the obsolete file",
    "Rename src/old.ts to src/new.ts",
    "Move the file",
    "Commit these changes",
    "Push this branch",
    "npm test",
    "cargo check",
  ]) {
    assert.equal(projectCodeMode(message), "apply", message);
    assert.equal(codeContinuation(message, "inspect"), "apply", message);
  }
  // These new verbs must not silently upgrade the old selected-file workflow.
  assert.equal(codeMode("运行测试"), "inspect");
  assert.equal(codeMode("删除文件"), "inspect");
});

test("project execution negations and explanatory questions stay read-only", () => {
  for (const message of [
    "不要运行测试",
    "别删除文件",
    "禁止安装依赖",
    "先不构建项目",
    "暂不重命名文件",
    "不要 Git 提交",
    "不允许推送代码",
    "禁止运行 npm test",
    "先别移动文件",
    "怎么运行测试",
    "如何安装依赖",
    "解释如何删除文件",
    "先查看删除文件的影响",
    "Do not run the tests",
    "Don't install dependencies",
    "Never delete files",
    "Do not git push",
    "Without running tests",
    "Build a plan without running tests",
    "Explain the change without deleting files",
    "How to build this project?",
    "How should I rename this file?",
    "Explain how to run npm test",
  ]) {
    assert.equal(projectCodeMode(message), "inspect", message);
    assert.equal(codeContinuation(message, "apply"), "inspect", message);
  }
});

test("project mode carries new requests but respects explicit exit and other tools", () => {
  assert.equal(inheritsProjectAgent("agent", undefined, undefined, true), true);
  assert.equal(inheritsProjectAgent("agent", "", false, true), false);
  assert.equal(inheritsProjectAgent("agent", "search", undefined, true), false);
  assert.equal(inheritsProjectAgent("agent", "code", false, true), false);
  assert.equal(
    inheritsProjectAgent("agent", undefined, undefined, false),
    false,
  );
  assert.equal(inheritsProjectAgent("code", undefined, undefined, true), false);
  assert.equal(
    inheritsProjectAgent(undefined, undefined, undefined, true),
    false,
  );
});

test("a missing continuation context stops instead of falling back to chat", () => {
  for (const context of [null, []])
    assert.throws(() => requireCodeContext(context), /重新选择项目编程/);
  const original = {
    paths: '["src/main.tsx"]',
    mode: "inspect",
    body: "检查当前项目，不修改",
    agent: 1,
  };
  assert.equal(requireCodeContext([original]), original);
});

test("explicit ordinary chat exits both project and selected-file continuation", () => {
  for (const tool of ["agent", "code"])
    for (const body of ["继续", "按这个方案做", "继续检查", "普通文字聊天"]) {
      assert.equal(continuesCodeTask(tool, "", false, body), false);
      assert.equal(continuesCodeTask(tool, undefined, false, body), false);
      assert.equal(continuesCodeTask(tool, "search", undefined, body), false);
    }
  assert.equal(continuesCodeTask("agent", "", undefined, "运行测试"), true);
  assert.equal(continuesCodeTask("code", "", undefined, "继续"), true);
  assert.equal(continuesCodeTask("code", "", undefined, "普通文字聊天"), false);
  assert.equal(continuesCodeTask(undefined, "", undefined, "继续"), false);
});

test("project execution markers stay hidden while actual errors remain visible", () => {
  const running = { applying: true };
  assert.equal(projectStepOutput(running), null);
  const failed = { applying: true, error: "文件写入中断" };
  assert.deepEqual(projectStepOutput(failed), { error: "文件写入中断" });
  assert.deepEqual(failed, { applying: true, error: "文件写入中断" });
  const finished = { applied: true, paths: ["src/main.tsx"] };
  assert.equal(projectStepOutput(finished), finished);
  assert.equal(projectStepOutput(null), null);
});

test("command results preserve readable text and separate completion details", () => {
  const result = projectCommandResult({
    output: '\u001b[31merror:\u001b[0m src/main.tsx\r\nline 8\n"quoted" \\path',
    exit_code: 7,
    duration_ms: 1250,
    truncated: true,
    timed_out: false,
    cancelled: false,
  });
  assert.equal(result.text, 'error: src/main.tsx\nline 8\n"quoted" \\path');
  assert.equal(result.exitCode, 7);
  assert.equal(result.durationMs, 1250);
  assert.equal(result.truncated, true);
  assert.equal(result.timedOut, false);
  assert.equal(result.cancelled, false);
  assert.equal(
    projectCommandResult({ output: "still running\n" }).exitCode,
    undefined,
  );
  assert.equal(projectCommandResult({ output: "" }).text, "");
});

test("command failures, interruptions and terminal links remain plain text", () => {
  const stopped = projectCommandResult({
    output: "partial\n",
    exit_code: null,
    timed_out: true,
    cancelled: true,
  });
  assert.equal(stopped.exitCode, null);
  assert.equal(stopped.timedOut, true);
  assert.equal(stopped.cancelled, true);
  assert.equal(
    projectCommandResult({ error: "command failed\nsee permissions" }).error,
    "command failed\nsee permissions",
  );
  assert.equal(
    projectCommandResult({ message: "用户拒绝了这次操作" }).message,
    "用户拒绝了这次操作",
  );
  assert.equal(
    projectCommandResult(
      "\u001b]8;;https://example.com\u001b\\visible text\u001b]8;;\u001b\\ <script>\u0000",
    ).text,
    "visible text <script>",
  );
  assert.equal(projectCommandResult(null).text, "");
});

test("project command previews require a later explicit execution request", () => {
  for (const message of [
    "先看命令",
    "先看差异再删除文件",
    "先列出命令",
    "Show the command first",
    "Preview the diff first",
    "Build a plan, preview only",
  ]) {
    assert.equal(projectCodeMode(message), "preview", message);
    assert.equal(codeContinuation(message, "apply"), "preview", message);
  }
});

test("explicit project requests override earlier continuation scope", () => {
  for (const previous of ["inspect", "preview", "apply"]) {
    for (const message of [
      "继续实现",
      "直接改",
      "按这个方案做",
      "修复这个组件",
    ])
      assert.equal(codeContinuation(message, previous), "apply", message);
    for (const message of [
      "只检查，不要修改",
      "不要执行命令",
      "仅阅读源码",
      "do not edit code",
    ])
      assert.equal(codeContinuation(message, previous), "inspect", message);
    assert.equal(codeContinuation("先看修改差异", previous), "preview");
  }
});
