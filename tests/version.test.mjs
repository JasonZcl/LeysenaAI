import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (file) =>
  readFileSync(new URL("../" + file, import.meta.url), "utf8");

test("desktop, npm and local Rust package versions agree", () => {
  const { version } = JSON.parse(read("package.json"));
  const lock = JSON.parse(read("package-lock.json"));
  const desktop = JSON.parse(read("src-tauri/tauri.conf.json"));
  assert.ok(version);
  assert.equal(lock.version, version, "npm lockfile");
  assert.equal(lock.packages[""].version, version, "npm root package");
  assert.equal(desktop.version, version, "Tauri installer");

  const manifest = read("src-tauri/Cargo.toml")
    .split(/^\[package\]\s*$/m)[1]
    ?.split(/^\[/m)[0];
  const name = manifest?.match(/^name\s*=\s*"([^"]+)"/m)?.[1];
  assert.ok(name, "missing Rust package name");
  const entry = read("src-tauri/Cargo.lock")
    .split(/^\[\[package\]\]\s*$/m)
    .find(
      (block) =>
        block.includes('name = "' + name + '"') && !/^source =/m.test(block),
    );
  for (const [file, block] of [
    ["Cargo.toml", manifest],
    ["Cargo.lock", entry],
  ]) {
    assert.equal(block?.match(/^version\s*=\s*"([^"]+)"/m)?.[1], version, file);
  }
});
