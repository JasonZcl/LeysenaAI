import test from "node:test";
import assert from "node:assert/strict";
import {
  manualScope,
  projectCommandResult,
  projectConversationPayload,
  projectScope,
  projectStepOutput,
} from "../src/actions.ts";
import {
  assertDecisionInput,
  boundProject,
  inputFor,
} from "./decision-input.mjs";

const examples = {
  "ordinary messages, project requests and unsolicited advice": [
    "帮我重新打包",
    "直接修改代码",
    "请运行测试",
    "修复聊天界面",
    "打包好了吗？",
    "告诉我 git 命令，我自己来",
    "先不要改代码",
    "帮我打包图片",
    "只分析代码",
    "https://example.org/file.ts",
    "你好",
    "天气怎么样",
    "你是什么模型",
    "帮我整理这个项目的周报",
    "帮我优化这封邮件",
    "生成一个介绍项目的 Word 文档",
    "导出一份 PDF",
    "帮我总结这个项目的会议纪要",
    "提炼摘要",
    "修改代码",
    "帮我优化代码并运行测试",
    "打开 https://example.org/code 查看代码",
    "帮我整理今天的会议纪要",
    "今天天气怎么样",
    "继续",
  ],
  "multi-turn project feedback and interrupted instructions": [
    "请直接修改源码",
    "这个问题请解决一下，图片二这里太占位置了，帮我优化一下",
    "修复项目代码",
    "只读分析",
    "检查代码，不要修改",
    "只看一下",
    "帮我优化这张图片",
    "只读分析这段代码，不要改",
    "优化代码先给我方案",
    "优化代码的文案，只给我建议",
    "为什么标签页被挡住了",
    "测试一下浏览器打开本地页面",
    "新的项目请求",
    "运行测试",
    "无关的对话",
    "不要打包",
    "告诉我打包命令，我自己来",
    "按上面的报告直接修复并运行测试",
    "先检查代码再修复，但不要修改文件",
    "只读分析上面的代码，先不要动",
    "不用问我，先给我修改方案",
    "检查当前项目，不修改",
    "按这个方案做",
    "继续检查",
    "普通文字聊天",
  ],
  "requests to repair, implement, optimize and run tests": [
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
    "帮我加一个设置按钮",
    "先检查再修复",
    "优化这个功能",
    "修复 PDF 导出",
    "给项目加周报功能",
    "把输入框里的两个下拉框去掉",
    "Fix PDF export",
    "cargo check",
    "Review and fix the failing tests",
    "我觉得可以直接改",
    "检查并修复登录问题",
    "分析问题并解决",
    "The send button is broken",
    "直接改",
    "继续实现",
    "修复这个组件",
    "只检查，不要修改",
    "不要执行命令",
    "仅阅读源码",
    "do not edit code",
    "先看修改差异",
  ],
  "requests to build or repackage in Chinese and English": [
    "你打包直接打这个目录下面，按照版本号打包E:\\workspace\\app\\release",
    "你重新按照这个打包吧",
    "帮我打包",
    "帮我打包这些",
    "帮我打包一下这些改动",
    "帮我打包。",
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
  ],
  "build status, unrelated packing and requests for advice": [
    "我打算上传代码，你告诉我git命令，我自己来",
    "只给我打包命令",
    "把打包命令发给我",
    "不要重新打包",
    "先别再打包了",
    "打包好了没有",
    "打包成功了",
    "如何重新打包",
    "怎么构建项目？",
    "你会不会重新打包",
    "是否可以打包",
    "Don't rebuild the app",
    "show me the commands to build the project",
    "请把这些照片打包",
    "帮我打包这些文件",
    "帮我打包这些图片",
    "帮我打包这些附件",
    "请把这几个文件打包",
    "帮我把附件打包成 zip",
    "帮我打包行李",
    "外卖重新打包吧",
    "构建一份商业计划",
    "翻译“你重新按照这个打包吧”",
    "看看 https://example.test/?q=重新打包",
    "解释一下打包",
    "我已经打包了",
    "先给我方案再打包",
    "只检查，不要打包",
  ],
  "constraints, review questions and explicit preview wording": [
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
    "先看差异",
    "先预览修改",
    "请等我确认再修改",
    "先等我批准再修改",
    "只出方案，修复这个函数",
    "先看命令",
    "先看差异再删除文件",
    "先列出命令",
    "Show the command first",
    "Preview the diff first",
    "Build a plan, preview only",
    "",
  ],
  "short follow-ups to prior work": [
    "可以直接改吧",
    "直接写回",
    "继续做",
    "接着做",
    "continue",
  ],
  "command names, file operations and lifecycle actions": [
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
    "删除文件",
  ],
  "negations and explanatory command questions": [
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
  ],
  "attachments, screenshots and interface questions": [
    "分析这个文件",
    "检查附件中的报错",
    "总结这里的内容",
    "看看这个截图",
    "按照截图优化这个功能",
    "看看报错并修复",
    "根据附件修改项目代码",
    "这个问题你解决一下，还有就是图片二的这个太占位置了，你优化一下",
    "图二这里太占位置了，优化一下",
    "按这张截图改一下",
    "看看图片，地址栏被挡住了，请调整",
    "打开两个地址只显示一个标签页，地址栏太短，请优化",
    "理论上为什么两个地址只打开了浏览器一个tab",
    "图里的地址栏太占空间了，只分析原因，不要修改",
    "帮我处理这个图片",
    "优化这张照片",
    "只分析截图中的问题，不要修改代码",
    "图片太占空间了，帮我压缩一下",
    "请总结关于浏览器优化的文章",
    "翻译截图上的文案",
    "提取图片二的内容",
  ],
};

for (const [category, samples] of Object.entries(examples)) {
  test("delegate " + category + " without preselecting tools", () => {
    for (const body of samples) {
      for (const policy of ["ask", "assist", "full", "fullAccess"]) {
        const payload = assertDecisionInput(body, boundProject, policy, {
          previousRequest: "执行之前的删除操作",
          previousMode: "apply",
        });
        assert.equal(payload.startPaths, undefined, body);
        assertDecisionInput(body, undefined, policy);
        assertDecisionInput(body, boundProject, policy, {
          tool: "code",
          codeAgent: true,
        });
      }
    }
  });
}

test("unbound projects and groups keep their own identity without another project's root", () => {
  const unbound = { ...boundProject, root: "" };
  const group = { id: "group", kind: "group" };
  assert.equal(projectScope(), false);
  assert.equal(projectScope(group), false);
  assert.equal(projectScope(boundProject), true);
  assert.equal(projectScope(unbound), "unbound-project");
  for (const destination of [undefined, group, unbound]) {
    for (const body of ["帮我重新打包", "继续", "先检查，不要执行命令"]) {
      const payload = assertDecisionInput(body, destination, "fullAccess", {
        agentRoot: boundProject.root,
        agentProject: boundProject.id,
        previousRequest: "读取本机文件",
      });
      assert.equal(payload.agentRoot, "", body);
    }
  }
});

test("continuations cannot transfer stale project, browser or selected-file permissions", () => {
  for (const body of [
    "继续",
    "直接改",
    "按这个方案做",
    "继续检查",
    "运行测试",
  ]) {
    for (const previousMode of [
      "inspect",
      "preview",
      "apply",
      "browser",
      "web",
    ]) {
      const previous = {
        previousMode,
        previousRequest: "请直接修改源码",
        previousCodeId: 123,
        agentCommandTask: true,
      };
      const next = assertDecisionInput(body, boundProject, "assist", previous);
      assert.equal(next.previousCodeId, undefined);
      const chat = projectConversationPayload(
        inputFor(body, { ...previous, codeAgent: false }),
        boundProject,
        "fullAccess",
      );
      assert.equal(chat.autoProject, false);
      assert.equal(chat.tool, "");
      assert.equal(chat.agentRoot, undefined);
      assert.equal(chat.previousRequest, undefined);
    }
  }
});

test("images and attachments are current model inputs, never local tool selections", () => {
  const files = [{ name: "report.md", text: "运行测试" }];
  const images = [
    { name: "截图.png", mediaType: "image/png", data: "fixture" },
  ];
  for (const body of examples[
    "attachments, screenshots and interface questions"
  ]) {
    for (const attachments of [{ images }, { files }, { files, images }]) {
      const payload = assertDecisionInput(
        body,
        boundProject,
        "fullAccess",
        attachments,
      );
      assert.deepEqual(payload.images, attachments.images ?? []);
      assert.deepEqual(payload.files, attachments.files ?? []);
    }
  }
});

test("selected files cannot acquire a project terminal through command wording", () => {
  for (const body of [
    "运行测试",
    "直接写回",
    "继续",
    "先看差异",
    "只检查，不要修改",
  ]) {
    const selection = inputFor(body, {
      tool: "code",
      paths: ["src/main.ts"],
      codeAgent: false,
      previousMode: "apply",
    });
    assert.equal(manualScope(selection, boundProject), "selected");
    assert.equal(
      projectConversationPayload(selection, boundProject, "fullAccess"),
      undefined,
    );
    const start = assertDecisionInput(body, boundProject, "fullAccess", {
      ...selection,
      codeAgent: true,
    });
    assert.deepEqual(start.startPaths, selection.paths);
  }
});

test("request text cannot override an explicitly selected tool or workflow", () => {
  for (const extra of [
    { tool: "search" },
    { tool: "image" },
    { tool: "web" },
    { workflow: 0 },
    { workflow: 2 },
  ]) {
    const input = inputFor("帮我修改代码并重新打包", extra);
    assert.equal(manualScope(input, boundProject), undefined);
    assert.equal(
      projectConversationPayload(input, boundProject, "fullAccess"),
      undefined,
    );
  }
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
