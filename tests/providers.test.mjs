import { test } from "node:test";
import assert from "node:assert/strict";
import {
  providers,
  loginMethods,
  fresh,
  serviceOf,
  localService,
} from "../src/providers.ts";
test("All 17 presets map to a stable provider before authentication", () => {
  assert.equal(new Set(providers.map((p) => p.id)).size, 17);
  for (const service of providers) {
    const p = fresh(service);
    assert.equal(serviceOf(p), service);
    assert.equal(p.model, "");
    assert.equal(p.remember, 0);
    assert.equal(p.id, "");
    assert.equal(
      loginMethods(service).includes("chatgpt"),
      service.id === "openai",
    );
    if (localService(service) || ["custom", "siliconflow"].includes(service.id))
      assert.deepEqual(loginMethods(service), []);
    else assert.ok(loginMethods(service).includes("openrouter"));
  }
});
test("Saved gateway profiles preserve the chosen family and never imply native subscriptions", () => {
  const router = providers.find((p) => p.id === "openrouter");
  for (const family of [
    "claude",
    "deepseek",
    "qwen",
    "gemini",
    "kimi",
    "mistral",
  ]) {
    const service = serviceOf({
      ...fresh(router),
      access: "openrouter",
      family,
    });
    assert.equal(service.id, family);
    assert.equal(
      loginMethods(service)[0],
      ["claude", "deepseek"].includes(family) ? "openrouter" : family,
    );
  }
  assert.equal(
    serviceOf({
      ...fresh(providers[0]),
      url: "https://api.openai.com.invalid/v1",
    }).id,
    "custom",
  );
});
