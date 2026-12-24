import test from "node:test";
import assert from "node:assert/strict";
import { editGeneration, modelControls } from "../src/model-controls.ts";

const draft = {
  model: "gpt-6.3-astra",
  reasoningEffort: "",
  serviceTier: "",
};
const plain = {
  model: draft.model,
  displayName: "GPT-6.3 Astra",
  supportedReasoningEfforts: [],
  serviceTiers: [],
};
const choices = {
  supportedReasoningEfforts: ["low", "medium", "high", "xhigh", "max"].map(
    (reasoningEffort) => ({ reasoningEffort }),
  ),
  serviceTiers: [{ id: "fast", label: "Fast" }],
};
const gateway = { ...plain, compatibility: choices };

test("empty catalogs and default-only options have no control panel", () => {
  for (const model of [
    undefined,
    plain,
    {
      ...plain,
      defaultReasoningEffort: "low",
      supportedReasoningEfforts: [{ reasoningEffort: "low" }],
      serviceTiers: [{ id: "default", label: "Standard" }],
    },
  ]) {
    const controls = modelControls(model, draft);
    assert.equal(controls.hasSpeed, false);
    assert.equal(controls.hasEffort, false);
    assert.equal(controls.summary, "");
  }
});

test("gateway controls use Default until a user selects an override", () => {
  const controls = modelControls(gateway, draft);
  assert.equal(controls.summary, "");
  assert.equal(controls.effortLabel, "Default");
  assert.deepEqual(controls.effortValues, [
    "",
    "low",
    "medium",
    "high",
    "xhigh",
    "max",
  ]);
  assert.deepEqual(
    controls.speeds.map((s) => s.value),
    ["", "fast"],
  );
  const fast = editGeneration(draft, gateway, { serviceTier: "fast" });
  assert.equal(fast.gatewayOptions, true);
  assert.equal(modelControls(gateway, fast).summary, "Fast");
  const both = editGeneration(fast, gateway, { reasoningEffort: "high" });
  assert.equal(modelControls(gateway, both).summary, "Fast · high");
  const slow = editGeneration(both, gateway, { serviceTier: "" });
  assert.equal(slow.gatewayOptions, true);
  assert.equal(modelControls(gateway, slow).summary, "high");
  assert.deepEqual(editGeneration(slow, gateway, { reasoningEffort: "" }), {
    ...draft,
    gatewayOptions: false,
  });
});

test("legacy settings and narrowed catalogs expose a reset instead of stale options", () => {
  const old = { ...draft, reasoningEffort: "high" };
  assert.equal(modelControls(plain, old).incompatible, true);
  assert.equal(
    modelControls(plain, { ...draft, serviceTier: "default" }).incompatible,
    true,
  );
  assert.equal(modelControls(gateway, old).incompatible, true);
  const explicit = { ...old, gatewayOptions: true };
  assert.equal(modelControls(gateway, explicit).incompatible, false);
  const narrowed = {
    ...plain,
    compatibility: { ...choices, supportedReasoningEfforts: [] },
  };
  assert.equal(modelControls(narrowed, explicit).incompatible, true);
  const speedOnly = modelControls(narrowed, draft);
  assert.equal(speedOnly.hasEffort, false);
  assert.equal(speedOnly.hasSpeed, true);
});

test("native catalog defaults and an effort-only reset preserve the speed choice", () => {
  const native = { ...plain, ...choices, defaultReasoningEffort: "medium" };
  assert.equal(modelControls(native, draft).effortLabel, "medium");
  const next = editGeneration(draft, native, {
    reasoningEffort: "max",
    serviceTier: "fast",
  });
  assert.equal(next.gatewayOptions, false);
  const reset = editGeneration(next, native, { reasoningEffort: "" });
  assert.equal(modelControls(native, reset).summary, "Fast · medium");
});
