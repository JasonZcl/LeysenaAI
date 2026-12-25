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
  const controls = modelControls(native, next);
  assert.equal(controls.effortValues[0], "");
  assert.equal(controls.effortValues[controls.effortIndex], "max");
  const explicit = editGeneration(next, native, { reasoningEffort: "medium" });
  const explicitControls = modelControls(native, explicit);
  assert.equal(
    explicitControls.effortValues[explicitControls.effortIndex],
    "medium",
  );
  assert.notEqual(explicitControls.effortIndex, 0);
  const reset = editGeneration(next, native, {
    reasoningEffort: controls.effortValues[0],
  });
  const restored = modelControls(native, reset);
  assert.equal(reset.reasoningEffort, "");
  assert.equal(reset.serviceTier, "fast");
  assert.equal(restored.effortIndex, 0);
  assert.equal(restored.summary, "Fast · medium");
});

test("a refreshed gateway exposes new levels without changing a saved max or Fast", () => {
  const saved = editGeneration(draft, gateway, {
    reasoningEffort: "max",
    serviceTier: "fast",
  });
  const refreshed = {
    ...plain,
    compatibility: {
      ...choices,
      defaultReasoningEffort: "ultra",
      supportedReasoningEfforts: [
        ...choices.supportedReasoningEfforts,
        { reasoningEffort: "ultra" },
        { reasoningEffort: "ultra" },
        { reasoningEffort: "future-level" },
      ],
    },
  };
  assert.equal(modelControls(refreshed, draft).effortLabel, "Default");
  const controls = modelControls(refreshed, saved);
  assert.equal(controls.summary, "Fast · max");
  assert.deepEqual(controls.effortValues.slice(-3), [
    "max",
    "ultra",
    "future-level",
  ]);
  const next = editGeneration(saved, refreshed, { reasoningEffort: "ultra" });
  assert.equal(next.gatewayOptions, true);
  assert.equal(modelControls(refreshed, next).summary, "Fast · ultra");
  assert.equal(modelControls(gateway, next).incompatible, true);
  assert.equal(modelControls(gateway, next).summary, "");
});

test("single optional levels remain selectable and clearable", () => {
  const single = {
    supportedReasoningEfforts: [{ reasoningEffort: "ultra" }],
    serviceTiers: [],
  };
  const models = [
    { ...plain, ...single },
    {
      ...plain,
      compatibility: { ...single, defaultReasoningEffort: "ultra" },
    },
  ];
  for (const model of models) {
    const initial = modelControls(model, draft);
    assert.deepEqual(initial.effortValues, ["", "ultra"]);
    assert.equal(initial.hasEffort, true);
    assert.equal(initial.summary, "");
    const next = editGeneration(draft, model, { reasoningEffort: "ultra" });
    assert.equal(modelControls(model, next).effortIndex, 1);
    const reset = editGeneration(next, model, { reasoningEffort: "" });
    assert.equal(reset.gatewayOptions, false);
    assert.equal(modelControls(model, reset).effortLabel, "Default");
  }
});

test("stale fallback options cannot offer Ultra unless the gateway lists it", () => {
  const options = {
    ...choices,
    supportedReasoningEfforts: [
      ...choices.supportedReasoningEfforts,
      { reasoningEffort: "ultra" },
    ],
  };
  const fallback = {
    ...plain,
    compatibility: { ...options, effortSource: "fallback" },
  };
  assert.deepEqual(
    modelControls(fallback, draft).effortValues,
    modelControls(gateway, draft).effortValues,
  );
  const saved = editGeneration(draft, fallback, {
    reasoningEffort: "max",
    serviceTier: "fast",
  });
  assert.equal(modelControls(fallback, saved).summary, "Fast · max");
  const catalog = {
    ...plain,
    compatibility: { ...options, effortSource: "catalog" },
  };
  const selected = editGeneration(saved, catalog, { reasoningEffort: "ultra" });
  assert.equal(modelControls(catalog, selected).summary, "Fast · ultra");
  assert.equal(modelControls(fallback, selected).incompatible, true);
  assert.equal(modelControls(fallback, selected).summary, "");
});

test("a native catalog narrowing never presents a replacement as selected", () => {
  const native = { ...plain, ...choices, defaultReasoningEffort: "medium" };
  const saved = { ...draft, reasoningEffort: "ultra" };
  const stale = modelControls(native, saved);
  assert.equal(stale.incompatible, true);
  assert.equal(stale.summary, "");
  assert.equal(modelControls(native, draft).summary, "medium");
  const single = modelControls(
    {
      ...plain,
      defaultReasoningEffort: "ultra",
      supportedReasoningEfforts: [{ reasoningEffort: "ultra" }],
    },
    saved,
  );
  assert.equal(single.incompatible, false);
  assert.equal(single.hasEffort, true);
  assert.equal(single.summary, "ultra");
});
