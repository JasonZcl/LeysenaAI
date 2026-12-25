import test from "node:test";
import assert from "node:assert/strict";
import {
  automaticProject,
  explicitPlainChat,
  projectConversationPayload,
  manualScope,
  fileReviewMode,
} from "../src/actions.ts";

const project = {
  id: "p",
  kind: "project",
  root: "C:\\work\\project",
  name: "项目",
  instructions: "",
};
const draft = (overrides = {}) => ({
  body: "你好",
  files: [],
  images: [],
  workflow: null,
  ...overrides,
});
const permissions = ["ask", "assist", "full", "fullAccess"];

test("all ordinary chats delegate intent regardless of destination, wording and old modes", () => {
  for (const body of [
    "",
    "你好",
    "继续",
    "修复页面",
    "不要修改，只分析",
    "先给方案",
    "打开 https://example.test/download",
    "https://example.test/code.ts?run=delete",
    "生成一份PPT",
    "每天早上运行测试",
    "请帮我处理图片",
  ]) {
    for (const approval of permissions)
      for (const destination of [
        project,
        undefined,
        { ...project, root: "" },
        { ...project, id: "group", kind: "group", root: "" },
      ]) {
        const input = draft({
          body,
          previousMode: "apply",
          previousRequest: "旧任务",
          images: [
            { name: "a.png", mediaType: "image/png", data: "synthetic" },
          ],
        });
        assert.equal(automaticProject(input, destination), true, body);
        const payload = projectConversationPayload(
          input,
          destination,
          approval,
        );
        assert.equal(payload.autoProject, true);
        assert.equal(payload.agent, false);
        assert.equal(payload.tool, "");
        assert.equal(payload.codeMode, "");
        assert.equal(payload.workflow, null);
        assert.equal(payload.body, body);
        assert.equal(payload.agentApproval, approval);
        assert.equal(payload.agentProject, destination?.id || "");
        assert.equal(payload.agentRoot, destination?.root || "");
        assert.deepEqual(payload.images, input.images);
      }
  }
});

test("explicit tools, workflows and source selections retain their manual path", () => {
  for (const override of [
    { tool: "code", codeAgent: false },
    { tool: "browser" },
    { tool: "web" },
    { tool: "search" },
    { tool: "image" },
    { workflow: 0 },
    { workflow: 4 },
    { paths: ["src/main.ts"] },
  ]) {
    const input = draft(override);
    assert.equal(automaticProject(input, project), false);
    assert.equal(
      projectConversationPayload(input, project, "fullAccess"),
      undefined,
    );
  }
});

test("project programming without selected sources delegates its next action to the model", () => {
  for (const folder of [
    project,
    undefined,
    { ...project, root: "" },
    { ...project, kind: "group" },
  ]) {
    const input = draft({
      tool: "code",
      codeAgent: true,
      previousMode: "apply",
      previousRequest: "old",
      paths: [],
    });
    assert.equal(automaticProject(input, folder), true);
    const payload = projectConversationPayload(input, folder, "ask");
    assert.equal(payload.autoProject, true);
    assert.equal(payload.agentApproval, "ask");
    assert.equal(payload.tool, "");
    assert.equal(payload.codeMode, "");
    assert.equal(payload.previousRequest, undefined);
  }
});

test("explicit project starting points are references, never a selected-file execution mode", () => {
  for (const body of [
    "继续",
    "先看差异",
    "不要修改",
    "运行测试",
    "打开网页然后删除文件",
  ]) {
    const input = draft({
      body,
      tool: "code",
      codeAgent: true,
      paths: ["a.ts", "b.ts", "a.ts", "c.ts", "d.ts", "e.ts"],
      previousMode: "apply",
    });
    const payload = projectConversationPayload(input, project, "assist");
    assert.equal(payload.autoProject, true);
    assert.equal(payload.agent, false);
    assert.equal(payload.codeMode, "");
    assert.equal(payload.paths, undefined);
    assert.deepEqual(payload.startPaths, ["a.ts", "b.ts", "c.ts", "d.ts"]);
    assert.equal(payload.previousMode, undefined);
    assert.equal(manualScope(input, project), undefined);
    assert.equal(input.paths.length, 6);
  }
  assert.equal(
    projectConversationPayload(draft(), project, "ask").startPaths,
    undefined,
  );
});

test("manual capability boundaries depend only on explicit controls and bound directory", () => {
  for (const body of [
    "直接修改源码并打包",
    "只分析不要修改",
    "继续之前操作",
    "导出网页",
    "你好",
  ]) {
    for (const permission of permissions) {
      const files = draft({
        body,
        tool: "code",
        codeAgent: false,
        paths: ["a.ts"],
        previousMode: "apply",
      });
      assert.equal(manualScope(files, project), "selected");
      assert.equal(
        projectConversationPayload(files, project, permission),
        undefined,
      );
      const browser = draft({
        body,
        tool: "browser",
        paths: ["a.ts"],
        codeAgent: true,
      });
      assert.equal(manualScope(browser, project), "browser");
      assert.equal(manualScope(browser), "web");
      assert.equal(manualScope(browser, { ...project, root: "" }), "web");
      assert.equal(manualScope(browser, { ...project, kind: "group" }), "web");
      assert.equal(manualScope(draft({ body }), project), undefined);
    }
  }
});

test("selected-file reviews only use native structured modes and default to read-only", () => {
  for (const mode of ["inspect", "preview", "apply"])
    assert.equal(fileReviewMode(mode), mode);
  for (const mode of [
    undefined,
    null,
    "",
    "selected",
    "APPLY",
    "直接修改",
    {},
    false,
  ])
    assert.equal(fileReviewMode(mode), "inspect");
});

test("automatic turns allowlist current input without carrying execution authority", () => {
  const input = draft({
    body: "继续\n 原文不改 ",
    codeAgent: true,
    paths: [],
    previousRequest: "旧的删除任务",
    previousMode: "apply",
    codeMode: "apply",
    agent: true,
    autoProject: false,
    agentCommandTask: true,
    agentApproval: "fullAccess",
    agentProject: "old",
    agentRoot: "C:\\old",
    service: "old-service",
    serviceModel: "old-model",
    secondary: { id: "old" },
    transient: [{ name: "private.txt", text: "old file" }],
    reviewId: "old-review",
    previousCodeId: 99,
    files: [{ name: "current.txt", text: "current attachment" }],
  });
  const snapshot = JSON.stringify(input);
  const payload = projectConversationPayload(input, project, "ask");
  const serialized = JSON.parse(JSON.stringify(payload));
  assert.equal(JSON.stringify(input), snapshot);
  assert.equal(payload.body, input.body);
  assert.deepEqual(payload.files, input.files);
  assert.equal(payload.agentApproval, "ask");
  assert.equal(payload.agentCommandTask, false);
  assert.deepEqual(payload.transient, []);
  for (const key of [
    "paths",
    "previousRequest",
    "previousMode",
    "service",
    "serviceModel",
    "secondary",
    "reviewId",
    "previousCodeId",
  ])
    assert.equal(key in serialized, false, key);
});

test("explicit plain conversation cannot regain project or web routing from its text", () => {
  for (const body of [
    "继续修复代码",
    "打开网站并下载 https://example.test",
    "生成一份PPT",
    "每分钟运行测试",
  ]) {
    const input = draft({
      body,
      codeAgent: false,
      previousRequest: "旧项目任务",
      previousMode: "web",
    });
    assert.equal(explicitPlainChat(input), true);
    assert.equal(automaticProject(input, project), false);
    const payload = projectConversationPayload(input, project, "fullAccess");
    assert.equal(payload.autoProject, false);
    assert.equal(payload.agent, false);
    assert.equal(payload.codeAgent, false);
    assert.equal(payload.tool, "");
    assert.equal(payload.workflow, null);
    assert.equal(payload.agentProject, undefined);
    assert.equal(payload.agentRoot, undefined);
    assert.equal(payload.webPrompt, undefined);
  }
  assert.equal(
    explicitPlainChat(draft({ codeAgent: false, tool: "browser" })),
    false,
  );
});
