import assert from "node:assert/strict";
import test from "node:test";
import { providers, serviceOf } from "../src/providers.ts";
import {
  initialImage,
  referenceRestriction,
  nativeCompute,
  plannedSearchRestriction,
  splitAuto,
  toolBindingOption,
  toolRestriction,
  toolVendor,
  usesRetrieval,
} from "../src/tool-services.ts";
import directory from "../src-tauri/tool-providers.json" with { type: "json" };

function get(id, patch = {}) {
  return { ...providers.find((p) => p.id === id), model: "example", ...patch };
}

test("Schedules check the effective model and fallback connection before save", () => {
  const api = get("openai");
  const saved = { searchService: "m", searchModel: "other" };
  for (const options of [{ member: 1 }, { memberToolsOnly: true }]) {
    const member = get("openai", { id: "m", ...options });
    assert.equal(nativeCompute(member), false);
    assert.equal(splitAuto(member, {}), true);
    assert.ok(toolRestriction(member, "voice"));
    assert.match(plannedSearchRestriction(api, member, {}, saved), /会员/);
    assert.match(plannedSearchRestriction(member, member, {}, saved), /会员/);
    assert.equal(
      plannedSearchRestriction(
        member,
        member,
        { fixedModel: " other " },
        saved,
      ),
      "",
    );
    assert.equal(
      plannedSearchRestriction(
        member,
        member,
        { service: "m" },
        { searchService: "", searchModel: "other" },
      ),
      "",
    );
    assert.match(
      plannedSearchRestriction(
        member,
        member,
        { service: "m", service_model: "different" },
        {},
      ),
      /会员/,
    );
    assert.equal(
      plannedSearchRestriction(member, api, { service: api.id }, {}),
      "",
    );
  }
  assert.ok(plannedSearchRestriction(api, undefined, {}, {}));
  assert.ok(
    plannedSearchRestriction(get("openai", { protocol: "acp" }), api, {}, {}),
  );
});

test("Every stock API, verified alias and region resolves without rewriting the endpoint", () => {
  for (const [vendor, urls] of Object.entries(directory.endpoints)) {
    assert.equal(get(vendor).url, urls[0]);
    for (const url of urls) {
      const p = get(vendor, { url: url + "/" });
      assert.equal(toolVendor(p.url), vendor);
      assert.equal(serviceOf(p).id, vendor);
      assert.equal(p.url, url + "/");
    }
  }
  for (const region of directory.qwenRegions) {
    const base =
      "https://space-01." + region + ".maas.aliyuncs.com/compatible-mode/v1";
    const p = get("qwen", { url: base });
    assert.equal(serviceOf(p).id, "qwen");
    assert.equal(initialImage(p, true), "qwen-image-3.0");
    assert.ok(nativeCompute(p));
  }
  const grok = get("grok", { url: "https://api.grok.com/v1" });
  assert.equal(initialImage(grok, true), "grok-imagine-image-2.0");
});

test("Similar hosts and paths never select a vendor or its default image model", () => {
  for (const url of [
    "https://api.grok.com.fake/v1",
    "https://example.org/api.x.ai/v1",
    "http://api.grok.com/v1",
    "https://openrouter.ai/api/v1/extra",
    "https://api.openai.com@evil.invalid/v1",
    "https://foo..cn-beijing.maas.aliyuncs.com/compatible-mode/v1",
    "https://a-b.wrong.maas.aliyuncs.com/compatible-mode/v1",
    "https://-space.cn-beijing.maas.aliyuncs.com/compatible-mode/v1",
    "https://space-.cn-beijing.maas.aliyuncs.com/compatible-mode/v1",
    "https://" +
      "z".repeat(64) +
      ".cn-beijing.maas.aliyuncs.com/compatible-mode/v1",
  ]) {
    const p = get("custom", { url });
    assert.equal(toolVendor(url), "");
    assert.equal(initialImage(p, true), p.model);
    assert.ok(!nativeCompute(p));
    assert.ok(toolRestriction(p, "voice"));
  }
});

test("Auto only sends two native tools when the active API can declare both", () => {
  const native = ["openai", "claude", "gemini", "qwen", "grok", "mistral"];
  for (const { id } of providers) {
    const p = get(id);
    assert.equal(nativeCompute(p), native.includes(id), id);
    assert.equal(splitAuto(p, {}), !native.includes(id), id);
    for (const op of ["search", "compute"]) {
      assert.equal(splitAuto(p, { [op]: { id: "api", model: "" } }), true);
      assert.equal(splitAuto(p, { [op]: { id: "", model: "abc" } }), true);
      assert.equal(
        splitAuto(p, {
          auto: { id: "api", model: "" },
          [op]: { id: "xyz", model: "" },
        }),
        false,
      );
    }
  }
  for (const protocol of ["chat", "responses"]) {
    for (const p of [
      get("deepseek", { protocol }),
      get("minimax", { protocol }),
      get("qwen", { protocol, model: "qwen3.8-omni-flash" }),
    ]) {
      assert.ok(toolRestriction(p, "compute"));
      assert.ok(toolRestriction(p, "auto"));
      assert.equal(toolRestriction(p, "search"), "");
    }
  }
  assert.equal(usesRetrieval(get("kimi")), true);
  assert.equal(usesRetrieval(get("kimi", { protocol: "acp" })), false);
});

test("Member, client, API and secondary tool bindings stay isolated", () => {
  const api = get("openai");
  const member = get("openai", { member: 1, id: "member" });
  const acp = get("kimi", { protocol: "acp", url: "acp://kimi" });
  assert.equal(toolRestriction(member, "search", member), "");
  assert.ok(toolRestriction(member, "search", member, true));
  assert.ok(toolRestriction({ ...member, model: "other" }, "search", member));
  for (const kind of ["search", "compute", "auto", "image", "voice"]) {
    assert.ok(toolRestriction(member, kind, api));
    assert.ok(toolRestriction(acp, kind, acp));
    assert.equal(toolRestriction(api, kind, member), "");
    assert.equal(toolRestriction(api, kind, acp), "");
  }
  assert.equal(toolRestriction(acp, "code", acp), "");
  assert.equal(
    toolRestriction(get("openrouter", { access: "openrouter" }), "search", api),
    "",
  );
  assert.ok(toolRestriction(get("grok"), "voice"));
});

test("a different tool model can be bound without changing the Qwen chat default", () => {
  const qwen = get("qwen", { model: "qwen3.8-omni-flash" });
  for (const tool of ["compute", "auto"]) {
    const initial = toolBindingOption(qwen, tool, "   ");
    assert.equal(initial.disabled, false);
    assert.match(initial.reason, /模型 ID/);
    const selected = toolBindingOption(qwen, tool, "  qwen3.6-plus  ");
    assert.deepEqual(selected, {
      disabled: false,
      reason: "",
      model: "qwen3.6-plus",
    });
    assert.equal(qwen.model, "qwen3.8-omni-flash");
    assert.ok(toolRestriction(qwen, tool));
    for (const p of [
      get("deepseek"),
      get("kimi"),
      get("openai", { memberToolsOnly: true }),
      get("qwen", { protocol: "acp" }),
    ]) {
      assert.equal(toolBindingOption(p, tool, selected.model).disabled, true);
    }
  }
});

test("Image defaults honor the chosen operation, supported version and explicit model", () => {
  assert.equal(
    initialImage(get("siliconflow"), true),
    "Qwen/Qwen-Image-Edit-2509",
  );
  assert.equal(
    initialImage(get("siliconflow", { model: "Qwen/Qwen-Image-Edit" }), false),
    "Qwen/Qwen-Image",
  );
  assert.equal(
    initialImage(get("siliconflow", { model: "Kwai-Kolors/Kolors" }), true),
    "Kwai-Kolors/Kolors",
  );
  assert.equal(initialImage(get("tencent"), true), "hy-image-v3.5");
  assert.equal(
    initialImage(get("tencent", { model: "hy-image-v3.5-preview" }), true),
    "hy-image-v3.5-preview",
  );
  assert.equal(initialImage(get("mistral"), false), "mistral-medium-latest");
  assert.match(referenceRestriction(get("mistral"), 1), /文生图/);
  assert.match(referenceRestriction(get("glm"), 1), /文生图/);
  const silicon = get("siliconflow", { model: "Qwen/Qwen-Image-Edit-2509" });
  assert.match(referenceRestriction(silicon, 4), /最多接受 3/);
  assert.match(referenceRestriction(silicon, 0), /至少需要/);
  assert.equal(referenceRestriction(silicon, 3), "");
  for (const id of ["deepseek", "kimi", "claude"])
    assert.ok(toolRestriction(get(id), "image"));
  assert.equal(toolRestriction(get("custom"), "image"), "");
});
