import test from "node:test";
import assert from "node:assert/strict";
import {
  allConnections,
  compatibility,
  forLogin,
  featureLabels,
  supportLabels,
  httpMeaning,
  endpointIssue,
} from "../src/compatibility.ts";
import { providers, fresh } from "../src/providers.ts";
import {
  plannedSearchRestriction,
  toolRestriction,
  toolBindingOption,
  initialImage,
  referenceRestriction,
  splitAuto,
} from "../src/tool-services.ts";
import directory from "../src-tauri/tool-providers.json" with { type: "json" };

// Independent product contract. A new combination or a less restrictive
// capability must be reviewed instead of passing based on its own metadata.
const serviceIds =
  "openai deepseek qwen kimi tencent glm bytedance minimax siliconflow claude gemini openrouter grok mistral ollama lmstudio custom".split(
    " ",
  );
const clientIds = ["qwen", "kimi", "gemini", "mistral"];
const routedIds =
  "openai deepseek qwen kimi tencent glm bytedance minimax claude gemini openrouter grok mistral".split(
    " ",
  );
const customProtocols = ["responses", "claude", "gemini"];
const names = [
  ...serviceIds,
  "openai/chatgpt",
  ...clientIds.map((id) => id + "/" + id),
  ...routedIds.map((id) => id + "/openrouter"),
  ...customProtocols.map((id) => "custom/" + id),
].sort();
const combinations = allConnections();

test("17 presets, every sign-in route and every custom protocol are present once", () => {
  assert.equal(combinations.length, 38);
  assert.deepEqual(combinations.map((x) => x.name).sort(), names);
  assert.deepEqual(providers.map((x) => x.id).sort(), [...serviceIds].sort());
  assert.equal(Object.keys(featureLabels).length, 22);
  for (const [zh, en] of [
    ...Object.values(featureLabels),
    ...Object.values(supportLabels),
  ]) {
    assert.ok(zh.trim() && en.trim());
    assert.doesNotMatch(en, /[\u4e00-\u9fff]/);
  }
});
for (const { name, profile, login } of combinations) {
  test(name + " · complete 22-feature contract and actual tool gates", () => {
    const [id] = name.split("/");
    const acp = clientIds.includes(login);
    const member = login === "chatgpt";
    const key = login === "openrouter" ? "openrouter" : id;
    const generic = ["custom", "ollama", "lmstudio"].includes(key);
    const multi =
      ["openai", "qwen", "claude", "gemini", "grok", "mistral"].includes(key) ||
      name.startsWith("custom/");
    const noImage =
      acp || member || ["deepseek", "kimi", "claude"].includes(key);
    const loose = generic ? "try" : "adapter";
    const noCompute = member || acp || !multi;
    const expected = {
      text: acp ? "account" : "adapter",
      stream: acp ? "account" : "model",
      models: acp || member ? "account" : loose,
      images: acp ? "blocked" : "model",
      files: acp ? "textOnly" : "adapter",
      control: "model",
      search: acp
        ? "external"
        : member
          ? "member"
          : key === "kimi"
            ? "retrieval"
            : ["bytedance", "siliconflow"].includes(key)
              ? "try"
              : loose,
      compute: noCompute ? "external" : loose,
      automatic: noCompute ? "route" : loose,
      draw: noImage ? "external" : loose,
      edit: noImage || ["glm", "mistral"].includes(key) ? "external" : loose,
      voice: name === "openai" ? "adapter" : "openai",
      jobs: acp ? "blocked" : "adapter",
      project: "model",
      browser: "model",
      pricing: acp ? "clientSite" : member ? "subscription" : "estimate",
      balance: acp
        ? "clientSite"
        : member
          ? "subscription"
          : [
                "glm",
                "minimax",
                "deepseek",
                "siliconflow",
                "kimi",
                "openrouter",
              ].includes(key)
            ? "adapter"
            : "configured",
      chat: "local",
      export: "local",
      backup: "local",
      browse: "local",
      stitch: "windows",
    };
    const actual = compatibility(profile);
    assert.deepEqual(actual, expected);
    assert.deepEqual(Object.keys(actual), Object.keys(featureLabels));
    assert.ok(
      Object.values(actual).every((x) => Object.hasOwn(supportLabels, x)),
    );
    if (login === "openrouter") {
      assert.equal(profile.url, "https://openrouter.ai/api/v1");
      assert.equal(profile.protocol, "chat");
    }
    assert.equal(!!toolRestriction(profile, "compute", profile), noCompute);
    assert.equal(splitAuto(profile, {}), noCompute);
    assert.equal(
      !!toolRestriction(profile, "voice", profile),
      name !== "openai",
    );
    assert.equal(!!toolRestriction(profile, "search", profile), acp);
    assert.equal(
      !!toolRestriction(profile, "search", profile, true),
      acp || member,
    );
    assert.equal(!!plannedSearchRestriction(profile, profile, {}, {}), acp);
    for (const edit of [false, true]) {
      const image = { ...profile, model: initialImage(profile, edit) };
      const blocked = !!(
        toolRestriction(image, "image", profile) ||
        referenceRestriction(image, Number(edit))
      );
      assert.equal(blocked, expected[edit ? "edit" : "draw"] === "external");
    }
    // A restricted primary can still delegate to a separate API.
    const external = {
      ...fresh(providers[0]),
      model: "tool-model",
      id: "separate",
    };
    for (const tool of ["image", "search", "compute", "voice"])
      assert.equal(toolRestriction(external, tool, profile), "");
    assert.equal(!!plannedSearchRestriction(profile, external, {}, {}), acp);
  });
}

test("known aliases, model-specific limits, and fallback subscriptions keep their actual restrictions", () => {
  for (const [key, bases] of Object.entries(directory.endpoints)) {
    const p = combinations.find((x) => x.name === key).profile;
    for (const base of bases)
      assert.deepEqual(
        compatibility(forLogin({ ...p, url: base + "/" })),
        compatibility(p),
        base,
      );
  }
  const official = combinations.find((x) => x.name === "openai").profile;
  const fallback = { ...official, memberToolsOnly: true };
  assert.equal(compatibility(fallback).voice, "openai");
  assert.equal(compatibility(fallback).compute, "external");
  assert.equal(compatibility(forLogin(fallback, "openrouter")).draw, "adapter");
  assert.equal(
    compatibility(
      forLogin({ ...official, url: " https://API.OPENAI.COM:443/v1/ " }),
    ).voice,
    "adapter",
  );
  assert.equal(
    compatibility(
      forLogin({ ...official, url: "https://api.openai.com.example/v1" }),
    ).voice,
    "openai",
  );
  const omni = {
    ...combinations.find((x) => x.name === "qwen").profile,
    model: "qwen3.8-omni-flash-latest",
  };
  assert.equal(compatibility(omni).compute, "external");
  assert.equal(toolBindingOption(omni, "compute", "qwen-plus").disabled, false);
  assert.equal(toolBindingOption(omni, "compute", "qwen-plus").reason, "");
  const p = combinations.find((x) => x.name === "siliconflow").profile;
  assert.equal(
    compatibility({ ...p, model: "Qwen/Qwen-Image-Edit-2509" }).draw,
    "adapter",
  );
  for (const [key, rules] of Object.entries(directory.imageRules)) {
    const p = combinations.find((x) => x.name === key).profile;
    for (const [model, { min, max }] of Object.entries(rules)) {
      for (let n = 0; n <= 5; n++)
        assert.equal(
          !!referenceRestriction({ ...p, model }, n),
          n < min || n > max || n > 4,
          model + " " + n,
        );
    }
  }
});
test("endpoint preflight rejects credential-bearing and non-base URLs, preserves loopback paths and classifies HEAD conservatively", () => {
  for (const { url } of providers)
    if (url) assert.equal(endpointIssue(url), "", url);
  for (const url of [
    "http://localhost:1234/v1",
    "http://[::1]:8080/v1",
    "https://example.invalid/tenant/v2/",
  ])
    assert.equal(endpointIssue(url), "");
  for (const url of [
    "",
    "file:///test",
    "http://example.invalid",
    "http://localhost.example",
    "https://x:p@host.example",
    "https://host.example?token=foo",
    "https://host.example#token",
  ])
    assert.equal(endpointIssue(url), "address");
  for (const op of [
    "models",
    "responses",
    "messages",
    "chat/completions",
    "images/generations",
  ])
    assert.equal(
      endpointIssue("https://example.invalid/v1/" + op + "/"),
      "operation",
    );
  for (const [cat, codes] of Object.entries({
    reachable: [200, 204, 299],
    redirect: [301, 302, 307, 308],
    auth: [401, 403],
    head: [404, 405],
    proxy: [407],
    limit: [429],
    other: [400, 422, 500, 502, 503],
  }))
    for (const code of codes) assert.equal(httpMeaning(code), cat);
});
