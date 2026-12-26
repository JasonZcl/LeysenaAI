import test from "node:test";
import assert from "node:assert/strict";
import {
  draftForEditing,
  hasComposerInput,
  modelSuggestion,
  suggestionDraft,
} from "../src/model-suggestions.ts";
import { automaticProject, explicitPlainChat } from "../src/actions.ts";
import { scheduleDraft } from "../src/timing.ts";

const request = {
  id: 10,
  user: 1,
  body: "原始要求，每天8点总结",
  workflow: null,
};
const response = { id: 11, user: 0, state: "done", body: "普通正文" };

test("only known structured native suggestions expose an action for the matching user turn", () => {
  for (const action of [
    "project",
    "schedule-new",
    "schedule-list",
    "schedule-bind",
    "schedule-remove",
    "search",
    "compute",
    "image",
    "auto",
  ]) {
    assert.equal(
      modelSuggestion({ ...response, tool: `suggest:${action}` }, request)
        ?.action,
      action,
    );
  }
  for (const message of [
    response,
    { ...response, body: "suggest:project 创建定时任务 运行测试 下载网页" },
    { ...response, tool: "suggest:unknown" },
    { ...response, tool: "suggest:constructor" },
    { ...response, tool: "suggest:project", state: "running" },
    { ...response, tool: "suggest:project", user: 1 },
    { ...response, tool: "suggest:project", source: 99 },
  ]) {
    assert.equal(modelSuggestion(message, request), undefined);
  }
  assert.equal(
    modelSuggestion(
      { ...response, tool: "suggest:project" },
      { ...request, id: 8 },
    ),
    undefined,
  );
  assert.equal(
    modelSuggestion({ ...response, tool: "suggest:project" }),
    undefined,
  );
});

test("editing a failed turn keeps its input and leaves tool selection to the next turn", () => {
  const files = [{ name: "a.txt", text: "temporary" }];
  const images = [{ name: "a.png", mediaType: "image/png", data: "synthetic" }];
  for (const workflow of [0, 5, 8]) {
    const previous = {
      ...request,
      workflow,
      autoWorkflow: 1,
      tool: "code",
      paths: ["a.ts"],
    };
    const draft = draftForEditing(previous, files, images);
    assert.deepEqual(draft, {
      body: previous.body,
      files,
      images,
      workflow: null,
    });
    assert.equal(automaticProject({ ...draft, body: "只解释这张图" }), true);
    const manual = draftForEditing(
      { ...previous, autoWorkflow: 0 },
      files,
      images,
    );
    assert.equal(manual.workflow, workflow);
    assert.equal(automaticProject(manual), false);
  }
});

test("editing a chat-only request keeps the explicit restriction on tools", () => {
  const draft = draftForEditing({ ...request, chatOnly: 1 }, [], []);
  assert.equal(explicitPlainChat(draft), true);
  assert.equal(automaticProject(draft), false);
  assert.equal(
    automaticProject(draftForEditing({ ...request, chatOnly: 0 }, [], [])),
    true,
  );
});

test("restoring a suggestion preserves the original input and attachments, without execution metadata", () => {
  const files = [{ name: "a.txt", text: "temporary" }];
  const images = [{ name: "a.png", mediaType: "image/png", data: "synthetic" }];
  for (const action of [
    "project",
    "schedule-new",
    "search",
    "compute",
    "image",
    "auto",
  ]) {
    const draft = suggestionDraft(
      { ...request, body: " 原文\n", workflow: 8, autoWorkflow: 1 },
      action,
      files,
      images,
    );
    assert.equal(draft.body, " 原文\n");
    assert.deepEqual(draft.files, files);
    assert.deepEqual(draft.images, images);
    assert.equal(draft.workflow, null);
    assert.equal(draft.previousRequest, undefined);
    assert.equal(draft.codeAgent, undefined);
    assert.equal(draft.paths, undefined);
    assert.equal(
      draft.tool,
      ["search", "compute", "image", "auto"].includes(action)
        ? action
        : undefined,
    );
  }
});

test("new composer content or an explicit selection cannot be silently overwritten by a suggestion", () => {
  const empty = { body: "", files: [], images: [], workflow: null };
  assert.equal(hasComposerInput(empty), false);
  for (const change of [
    { body: "new" },
    { files: [{ name: "new" }] },
    { images: [{}] },
    { workflow: 0 },
    { tool: "browser" },
    { paths: ["a.ts"] },
    { codeAgent: false },
  ])
    assert.equal(hasComposerInput({ ...empty, ...change }), true);
});

test("schedule editing parses the time without guessing document templates or tools", () => {
  const draft = {
    body: "明天8点生成PPT和Excel并联网搜索",
    files: [{ id: "d1", name: "资料" }],
    images: [],
    workflow: null,
  };
  const schedule = scheduleDraft(
    draft,
    "profile",
    "chat",
    new Date("2026-12-25T00:00:00+08:00"),
  );
  assert.ok(schedule.at > 0);
  assert.equal(schedule.workflow, null);
  assert.equal(schedule.tool, "");
  assert.equal(schedule.docs, '["d1"]');
  const manual = scheduleDraft(
    { ...draft, workflow: 0, tool: "search" },
    "profile",
    "chat",
  );
  assert.equal(manual.workflow, 0);
  assert.equal(manual.tool, "search");
});
