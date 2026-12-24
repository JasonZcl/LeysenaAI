import test from "node:test";
import assert from "node:assert/strict";
import { automaticCandidate } from "../src/actions.ts";

test("recommend exact AppSettings UI files while excluding sensitive paths", () => {
  for (const path of [
    "src/AppSettings.tsx",
    "src\\AppSettings.jsx",
    "AppSettings.vue",
    "ui/appsettings.svelte",
  ])
    assert.equal(automaticCandidate(path), true, path);
  for (const path of [
    "appsettings.json",
    "src/AppSettings.Development.json",
    "src/AppSettings.Production.tsx",
    "src/AppSettings.tsx.json",
    "config/AppSettings.tsx/child.tsx",
    "config/AppSettings.json/AppSettings.jsx",
    "credentials/AppSettings.tsx",
    "config\\Tokens\\AppSettings.svelte",
  ])
    assert.equal(automaticCandidate(path), false, path);
});
