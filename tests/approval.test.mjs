import test from "node:test";
import assert from "node:assert/strict";
import {
  approvalChoices,
  approvalMode,
  automaticWrite,
} from "../src/approval.ts";

test("approval menu never silently upgrades legacy or unknown preferences", () => {
  assert.deepEqual(
    approvalChoices.map((item) => item.id),
    ["ask", "assist", "fullAccess"],
  );
  for (const item of approvalChoices)
    assert.equal(approvalMode(item.id), item.id);
  assert.equal(approvalMode("full"), "full");
  for (const value of [undefined, null, true, {}, "FullAccess", "unknown"])
    assert.equal(approvalMode(value), "ask");
});

test("selected-file writes respect the narrower of initial and current scope", () => {
  const modes = ["ask", "assist", "full", "fullAccess"];
  for (const initial of modes) {
    for (const current of modes) {
      assert.equal(
        automaticWrite(initial, current, false),
        ![initial, current].includes("ask"),
      );
      assert.equal(
        automaticWrite(initial, current, true),
        [initial, current].every((mode) =>
          ["full", "fullAccess"].includes(mode),
        ),
      );
    }
  }
});
