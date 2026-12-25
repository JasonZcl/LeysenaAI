import assert from "node:assert/strict";
import {
  automaticProject,
  projectConversationPayload,
} from "../src/actions.ts";

export const boundProject = {
  id: "fixture",
  kind: "project",
  root: "E:/demo",
};

export function inputFor(body, extra = {}) {
  return {
    body,
    files: [],
    images: [],
    workflow: null,
    ...extra,
  };
}

// The client must not guess the assistant's eventual answer or operation.
// A previous turn's tools, command mode and permissions are never inherited.
export function assertDecisionInput(
  body,
  destination,
  approval = "ask",
  extra = {},
) {
  const input = inputFor(body, extra);
  assert.equal(automaticProject(input, destination), true, body);
  const payload = projectConversationPayload(input, destination, approval);
  assert.equal(payload.autoProject, true, body);
  assert.equal(payload.tool, "", body);
  assert.equal(payload.agent, false, body);
  assert.equal(payload.codeMode, "", body);
  assert.equal(payload.agentCommandTask, false, body);
  assert.equal(payload.workflow, null, body);
  assert.equal(payload.body, body, body);
  assert.equal(payload.agentApproval, approval, body);
  assert.equal(payload.agentProject, destination?.id || "", body);
  assert.equal(payload.agentRoot, destination?.root || "", body);
  assert.equal(payload.previousRequest, undefined, body);
  assert.equal(payload.previousMode, undefined, body);
  assert.equal(payload.paths, undefined, body);
  assert.deepEqual(payload.transient, [], body);
  return payload;
}
