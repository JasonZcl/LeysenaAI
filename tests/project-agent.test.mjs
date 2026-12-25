import test from "node:test";
import assert from "node:assert/strict";
import { projectCommandIntent } from "../src/project-command.ts";
import {
  codeContinuation,
  continuesCodeTask,
  codeMode,
  codeRoute,
  projectCodeMode,
  resolveCodeMode,
  inheritsProjectAgent,
  interruptedProjectTask,
  requireCodeContext,
  projectCommandResult,
  projectStepOutput,
} from "../src/actions.ts";

function interruptedHistory(original) {
  const rows = [
    { id: 2, user: 0, resumeKind: "project", state: "done", tool: "agent" },
  ];
  for (const [body, resumeKind] of [
    [original, "chat"],
    ["继续", "chat"],
    ["继续", "chat"],
    ["继续", "inspection"],
  ]) {
    const id = rows.at(-1).id + 1;
    const common = { state: "done", filenames: "[]", workflow: null };
    rows.push(
      { ...common, id, user: 1, body, pictures: id === 3 ? 2 : 0 },
      { ...common, id: id + 1, user: 0, resumeKind, body: "请直接修改源码" },
    );
  }
  return rows;
}

test("bare continuations recover an interrupted edit across chat and an orphan inspection", () => {
  const messages = interruptedHistory(
    "这个问题请解决一下，图片二这里太占位置了，帮我优化一下",
  );
  for (const length of [3, 5, 7, 9]) {
    for (const selection of [{}, { tool: "code", codeAgent: true }]) {
      const draft = { body: "继续", workflow: null, ...selection };
      const found = interruptedProjectTask(
        draft,
        "fullAccess",
        messages.slice(0, length),
      );
      assert.equal(found?.request, messages[1]);
      assert.equal(found.anchorId, 2);
      assert.equal(
        resolveCodeMode(draft.body, "fullAccess", true, found.mode),
        "apply",
      );
    }
  }
});

test("interrupted work cannot cross an unrelated turn, opt-out, or different project scope", () => {
  const draft = { body: "继续", workflow: null };
  const rows = interruptedHistory("修复项目代码");
  for (const variant of [
    { tool: "browser" },
    { tool: "code", codeAgent: false },
    { codeAgent: false },
    { workflow: 1 },
    { body: "只读分析" },
    { images: [{}] },
    { paths: ["src.ts"] },
  ])
    assert.equal(
      interruptedProjectTask({ ...draft, ...variant }, "fullAccess", rows),
      undefined,
    );
  for (const mode of ["ask", "assist", "full", undefined])
    assert.equal(interruptedProjectTask(draft, mode, rows), undefined);
  for (const [i, patch] of [
    [0, { resumeKind: null }],
    [2, { resumeKind: null }],
    [3, { body: "检查代码，不要修改" }],
    [4, { resumeKind: null }],
    [5, { pictures: 1 }],
    [6, { state: "failed" }],
    [7, { body: "只看一下" }],
    [8, { resumeKind: "project" }],
  ]) {
    const copy = structuredClone(rows);
    Object.assign(copy[i], patch);
    assert.equal(interruptedProjectTask(draft, "fullAccess", copy), undefined);
  }
  for (const request of [
    "帮我优化这张图片",
    "只读分析这段代码，不要改",
    "优化代码先给我方案",
    "优化代码的文案，只给我建议",
    "为什么标签页被挡住了",
    "测试一下浏览器打开本地页面",
  ]) {
    assert.equal(
      interruptedProjectTask(draft, "fullAccess", interruptedHistory(request)),
      undefined,
      request,
    );
  }
});

test("manually choosing project tools on a continuation keeps real mode boundaries", () => {
  const draft = { body: "继续", tool: "code", codeAgent: true, workflow: null };
  assert.equal(codeRoute(draft, "fullAccess", true, "agent").inherit, true);
  for (const mode of ["inspect", "preview", "browser", "apply"])
    assert.equal(resolveCodeMode(draft.body, "fullAccess", true, mode), mode);
  assert.equal(
    codeRoute({ ...draft, paths: ["src.rs"] }, "fullAccess", true, "agent")
      .inherit,
    false,
  );
  assert.equal(
    codeRoute({ ...draft, body: "新的项目请求" }, "fullAccess", true, "agent")
      .inherit,
    false,
  );
});

test("bound full-access chat starts real project actions without a tool click", () => {
  for (const body of [
    "你直接帮我干完，代码这些你直接操作",
    "先帮我优化1、2、3阶段",
    "把上面报告的 13 项逐一核实，直接修复并运行测试",
    "不用再问我直接修改代码",
    "直接处理项目",
    "帮我解决这些问题",
    "把这13个问题都解决了",
    "这个明显有bug",
    "按钮点了没反应",
    "把侧栏换成深色",
    "快点优化",
    "先检查代码再修复",
    "为什么不能直接写代码这些和codex差距太远了    你快点优化",
    "运行测试",
    "帮我加一个设置按钮",
    "先检查再修复",
    "优化这个功能",
    "修复 PDF 导出",
    "给项目加周报功能",
    "把输入框里的两个下拉框去掉",
    "Fix PDF export",
    "cargo check",
    "Review and fix the failing tests",
  ]) {
    for (const lastTool of [undefined, "", "code", "agent"]) {
      const route = codeRoute(
        { body, workflow: null },
        "fullAccess",
        true,
        lastTool,
      );
      assert.equal(route?.agent, true, body);
      assert.equal(
        resolveCodeMode(body, "fullAccess", route.agent),
        "apply",
        body,
      );
    }
  }
});

const firstBuild =
  "你打包直接打这个目录下面，按照版本号打包E:\\workspace\\app\\release";
const repeatBuild = "你重新按照这个打包吧";

test("build and terminal requests take the same route in the composer and sender", () => {
  for (const body of [
    firstBuild,
    repeatBuild,
    "帮我重新打包",
    "不用再问我直接打包",
    "重新打包一份给我",
    "帮我在本地打包一个 Windows 安装包",
    "修复后重新打包测试",
    "重新打包最新版",
    "打一个安装包",
    "执行一下上面的打包命令",
    "打包",
    "打个包吧",
    "重新构建",
    "请把这个项目打包到 release 下面",
    "按版本号打包到这个文件夹",
    "重新生成安装包",
    "帮我出个安装包",
    "重新编译",
    "先检查一下然后重新打包",
    "帮我重新打包，我打算上传代码，你告诉我git命令，我自己来",
    "把测试跑一遍，运行打包脚本",
    "跑一下单元测试",
    "启动开发服务",
    "执行上面的命令",
    "npm run build:desktop",
    "please rebuild the app",
    "package this project",
    "cargo check",
  ]) {
    assert.equal(projectCommandIntent(body), "execute", body);
    for (const lastTool of [undefined, "", "code", "agent"]) {
      const route = codeRoute(
        { body, workflow: null },
        "fullAccess",
        true,
        lastTool,
      );
      assert.equal(route?.agent, true, body);
      for (const previous of ["inspect", "preview", "browser", undefined])
        assert.equal(
          resolveCodeMode(body, "fullAccess", true, previous),
          "apply",
          body,
        );
    }
  }
  const draft = { body: repeatBuild, workflow: null };
  assert.equal(codeRoute(draft, "fullAccess", true, "code").inherit, true);
  assert.equal(codeRoute(draft, "fullAccess", false, "agent"), undefined);
  for (const policy of ["ask", "assist", "full", undefined]) {
    assert.equal(codeRoute(draft, policy, true), undefined);
    assert.equal(codeRoute(draft, policy, true, "agent").agent, true);
    assert.equal(projectCodeMode(repeatBuild, policy), "apply");
  }
  for (const choice of [
    { paths: ["src/main.ts"] },
    { codeAgent: false },
    { tool: "web" },
    { workflow: 2 },
  ])
    assert.equal(
      codeRoute({ ...draft, ...choice }, "fullAccess", true, "agent"),
      undefined,
    );
});

test("advice, status checks and unrelated packing never delegate a build", () => {
  for (const body of [
    "我打算上传代码，你告诉我git命令，我自己来",
    "只给我打包命令",
    "把打包命令发给我",
    "不要重新打包",
    "先别再打包了",
    "打包好了没有",
    "打包成功了",
    "如何重新打包",
    "怎么构建项目？",
    "打包好了吗？",
    "你会不会重新打包",
    "是否可以打包",
    "Don't rebuild the app",
    "show me the commands to build the project",
  ]) {
    assert.notEqual(projectCommandIntent(body), "execute", body);
    assert.equal(projectCodeMode(body, "fullAccess"), "inspect", body);
    for (const last of ["agent", undefined]) {
      const route = codeRoute(
        { body, workflow: null },
        "fullAccess",
        true,
        last,
      );
      if (route)
        assert.equal(
          resolveCodeMode(body, "fullAccess", route.agent),
          "inspect",
          body,
        );
    }
  }
  for (const body of [
    "请把这些照片打包",
    "请把这几个文件打包",
    "帮我把附件打包成 zip",
    "帮我打包行李",
    "外卖重新打包吧",
    "构建一份商业计划",
    "翻译“你重新按照这个打包吧”",
    "看看 https://example.test/?q=重新打包",
    "解释一下打包",
    "我已经打包了",
  ])
    assert.equal(
      codeRoute({ body, workflow: null }, "fullAccess", true, "agent"),
      undefined,
      body,
    );
  assert.equal(projectCodeMode("先给我方案再打包", "fullAccess"), "preview");
  assert.equal(projectCodeMode("只检查，不要打包", "fullAccess"), "inspect");
});

test("continue can recover old misrouted packaging turns only with a verified project anchor", () => {
  const messages = interruptedHistory(firstBuild);
  messages[1].pictures = 0;
  messages[3].body = repeatBuild;
  const draft = { body: "继续", workflow: null };
  const recover = (rows) => interruptedProjectTask(draft, "fullAccess", rows);
  assert.equal(recover(messages.slice(0, 3)).request.body, firstBuild);
  for (const length of [5, 7, 9]) {
    const found = recover(messages.slice(0, length));
    assert.equal(found?.request.body, repeatBuild);
    assert.equal(found.anchorId, 2);
    assert.equal(found.mode, "apply");
  }
  for (const [i, patch] of [
    [0, { resumeKind: null }],
    [1, { body: "运行测试" }],
    [1, { body: "无关的对话" }],
    [1, { body: "不要打包" }],
    [2, { resumeKind: null }],
    [3, { body: "告诉我打包命令，我自己来" }],
    [4, { resumeKind: null }],
  ]) {
    const rows = structuredClone(messages);
    Object.assign(rows[i], patch);
    assert.equal(recover(rows), undefined);
  }
});

test("ordinary chat and requested documents leave project mode, even after a project turn", () => {
  for (const body of [
    "",
    "你好",
    "天气怎么样",
    "你是什么模型",
    "帮我整理这个项目的周报",
    "帮我优化这封邮件",
    "生成一个介绍项目的 Word 文档",
    "导出一份 PDF",
    "帮我总结这个项目的会议纪要",
    "提炼摘要",
  ]) {
    for (const last of ["agent", "code", undefined])
      assert.equal(
        codeRoute({ body, workflow: null }, "fullAccess", true, last),
        undefined,
        body,
      );
  }
  assert.equal(
    codeRoute(
      { body: "修改代码", workflow: null },
      "fullAccess",
      false,
      "agent",
    ),
    undefined,
  );
});

test("attachments can be the subject of the request or evidence for a project fix", () => {
  for (const files of [{ files: [{ name: "report.md" }] }, { images: [{}] }]) {
    for (const body of [
      "分析这个文件",
      "检查附件中的报错",
      "总结这里的内容",
      "看看这个截图",
    ]) {
      assert.equal(
        codeRoute(
          { ...files, body, workflow: null },
          "fullAccess",
          true,
          "agent",
        ),
        undefined,
        body,
      );
    }
    for (const body of [
      "按照截图优化这个功能",
      "看看报错并修复",
      "帮我解决这些问题",
      "根据附件修改项目代码",
    ]) {
      assert.equal(
        codeRoute(
          { ...files, body, workflow: null },
          "fullAccess",
          true,
          "agent",
        )?.agent,
        true,
        body,
      );
    }
  }
});

test("project fixes can refer to the previous file report without resuming its read-only mode", () => {
  const draft = { body: "按上面的报告直接修复并运行测试", workflow: null };
  const route = codeRoute(draft, "fullAccess", true, "code");
  assert.deepEqual(route, { agent: true, inherit: true });
  assert.equal(
    resolveCodeMode(draft.body, "fullAccess", route.agent, "inspect"),
    "apply",
  );
  for (const [body, mode] of [
    ["先检查代码再修复，但不要修改文件", "inspect"],
    ["只读分析上面的代码，先不要动", "inspect"],
    ["不用问我，先给我修改方案", "preview"],
  ]) {
    assert.equal(resolveCodeMode(body, "fullAccess", true, "apply"), mode);
  }
});

test("auto project routing respects explicit choices, project scope and unrelated chat", () => {
  const work = { body: "帮我优化代码并运行测试", workflow: null };
  for (const last of [undefined, "code", "agent"]) {
    for (const draft of [
      { ...work, tool: "", codeAgent: false },
      { ...work, tool: "search" },
      { ...work, tool: "auto" },
      { ...work, workflow: 1 },
      { ...work, body: "打开 https://example.org/code 查看代码" },
    ])
      assert.equal(codeRoute(draft, "fullAccess", true, last), undefined);
    assert.equal(
      codeRoute(
        { ...work, tool: "code", codeAgent: false },
        "fullAccess",
        true,
        last,
      ).agent,
      false,
    );
  }
  for (const body of [
    "你好",
    "帮我整理今天的会议纪要",
    "帮我优化这封邮件",
    "今天天气怎么样",
    "",
  ]) {
    assert.equal(
      codeRoute({ ...work, body }, "fullAccess", true),
      undefined,
      body,
    );
  }
  assert.equal(codeRoute(work, "fullAccess", false), undefined);
  for (const policy of ["ask", "assist", "full", undefined])
    assert.equal(codeRoute(work, policy, true)?.agent, false);
  for (const [tool, agent] of [
    ["code", false],
    ["agent", true],
  ]) {
    assert.deepEqual(
      codeRoute({ ...work, body: "继续" }, "fullAccess", true, tool),
      { agent, inherit: true },
    );
  }
});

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

test("a screenshot-backed fix stays in a bound project across turns", () => {
  const request = {
    body: "这个问题你解决一下，还有就是图片二的这个太占位置了，你优化一下",
    images: [{}, {}],
    workflow: null,
  };
  for (const policy of ["ask", "assist", "fullAccess"]) {
    assert.deepEqual(codeRoute(request, policy, true, "agent"), {
      agent: true,
      inherit: true,
    });
  }
  assert.equal(
    resolveCodeMode(request.body, "fullAccess", true, "apply"),
    "apply",
  );
  assert.deepEqual(codeRoute(request, "fullAccess", true), {
    agent: true,
    inherit: false,
  });
  for (const body of [
    "图二这里太占位置了，优化一下",
    "按这张截图改一下",
    "看看图片，地址栏被挡住了，请调整",
    "打开两个地址只显示一个标签页，地址栏太短，请优化",
  ]) {
    assert.deepEqual(
      codeRoute({ ...request, body }, "fullAccess", true, "agent"),
      {
        agent: true,
        inherit: true,
      },
      body,
    );
  }
  assert.equal(codeRoute(request, "fullAccess", false, "agent"), undefined);
  for (const override of [
    { codeAgent: false },
    { tool: "image" },
    { workflow: 0 },
  ])
    assert.equal(
      codeRoute({ ...request, ...override }, "fullAccess", true, "agent"),
      undefined,
    );
  assert.equal(codeRoute(request, "ask", true), undefined);
});

test("UI questions can inspect the project without authorizing writes", () => {
  for (const body of [
    "理论上为什么两个地址只打开了浏览器一个tab",
    "图里的地址栏太占空间了，只分析原因，不要修改",
  ]) {
    for (const images of [[], [{}]]) {
      const route = codeRoute(
        { body, images, workflow: null },
        "fullAccess",
        true,
      );
      assert.equal(route?.agent, true, body);
      assert.equal(resolveCodeMode(body, "fullAccess", true), "inspect", body);
    }
  }
});

test("image and document work do not acquire project tools from a previous turn", () => {
  for (const body of [
    "帮我处理这个图片",
    "优化这张照片",
    "只分析截图中的问题，不要修改代码",
    "图片太占空间了，帮我压缩一下",
    "请总结关于浏览器优化的文章",
    "帮我优化这封邮件",
    "翻译截图上的文案",
    "提取图片二的内容",
  ]) {
    assert.equal(
      codeRoute(
        { body, images: [{}], workflow: null },
        "fullAccess",
        true,
        "agent",
      ),
      undefined,
      body,
    );
  }
});
