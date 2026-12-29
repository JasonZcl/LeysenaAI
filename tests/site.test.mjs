import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path/posix";
import { pages } from "../website/render.mjs";
import metadata from "../package.json" with { type: "json" };
import { allConnections, featureLabels } from "../src/compatibility.ts";
import { language } from "../src/language.ts";
const before = language();
const files = pages();
test("pilot site produces self-contained bilingual pages without tracking, sessions or public distribution", () => {
  assert.equal(language(), before);
  assert.equal(files.size, 8);
  for (const [path, html] of files) {
    const en = path.startsWith("en/");
    assert.ok(html.includes('<html lang="' + (en ? "en" : "zh-CN") + '">'));
    assert.ok(html.includes("v" + metadata.version));
    assert.ok(html.includes("connect-src 'none'"));
    assert.doesNotMatch(
      html,
      /<form\b|<iframe\b|<object\b|<script[^>]*>[^<]+|undefined|(?:href|src)="(?:https?:|\/\/|file:|javascript:)/i,
    );
    for (const [, ref] of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
      const [target, anchor] = ref.split("#");
      const name = target ? join(dirname(path), target) : path;
      if (["styles.css", "interactions.js", "logo.png"].includes(name)) {
        assert.ok(
          existsSync(
            new URL(
              (name === "logo.png" ? "../public/" : "../website/") + name,
              import.meta.url,
            ),
          ),
        );
      } else {
        assert.ok(files.has(name), path + " → " + name);
        if (anchor)
          assert.ok(
            files.get(name).includes('id="' + anchor + '"'),
            name + "#" + anchor,
          );
      }
    }
    if (path.endsWith("compatibility.html")) {
      assert.equal(
        (html.match(/<tr data-row>/g) || []).length,
        Object.keys(featureLabels).length,
      );
      for (const { name } of allConnections())
        assert.equal(html.split('value="' + name + '"').length, 3, name);
    }
    if (path.endsWith("help.html")) {
      assert.ok(
        html.includes("LeysenaAI_" + metadata.version + "_x64-setup.exe"),
      );
      assert.match(html, en ? /unsigned/ : /未做数字签名/);
      assert.match(html, en ? /unencrypted/ : /未加密/);
    }
  }
});
