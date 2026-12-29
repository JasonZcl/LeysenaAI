import assert from "node:assert/strict";
import test from "node:test";
import {
  buildsNsis,
  buildWindowsPackage,
  releaseRustflags,
} from "../scripts/windows-package.mjs";

test("release paths are remapped without splitting build directories or encoded flags", () => {
  const root = "E:\\工程 文件\\App\\";
  assert.deepEqual(
    releaseRustflags(root, {
      USERPROFILE: "C:\\Users\\Test Name",
      RUSTFLAGS: "-C  opt-level=s",
    }).split("\x1f"),
    [
      "-C",
      "opt-level=s",
      "--remap-path-prefix=E:\\工程 文件\\App=/source",
      "--remap-path-prefix=C:\\Users\\Test Name\\.cargo=/cargo",
    ],
  );
  assert.deepEqual(
    releaseRustflags(root, {
      CARGO_ENCODED_RUSTFLAGS: "-C\x1flink-arg=a b",
      RUSTFLAGS: "ignored",
      CARGO_HOME: "D:\\Local Tools\\cargo",
    }).split("\x1f"),
    [
      "-C",
      "link-arg=a b",
      "--remap-path-prefix=E:\\工程 文件\\App=/source",
      "--remap-path-prefix=D:\\Local Tools\\cargo=/cargo",
    ],
  );
});

const built = "       Built application at: E:\\应用\\leysenaai.exe\n";
const bundling = "     Running makensis to produce E:\\应用\\setup.exe\n";
const locked =
  "       Error failed to bundle project: 另一个程序正在使用此文件。 (os error 32)\n";
const log = built + bundling + locked;

test("only the two standard Windows NSIS build commands opt into retry", () => {
  assert.equal(buildsNsis(["build"], "win32"), true);
  assert.equal(buildsNsis(["build", "--bundles", "nsis"], "win32"), true);
  for (const args of [
    ["dev"],
    ["bundle", "--bundles", "nsis"],
    ["build", "--no-bundle"],
    ["build", "--bundles", "msi"],
    ["build", "--bundles", "nsis", "--debug"],
    ["build", "--config", "custom.json"],
  ]) {
    assert.equal(buildsNsis(args, "win32"), false);
  }
  assert.equal(buildsNsis(["build"], "darwin"), false);
  assert.equal(buildsNsis(["build"], "linux"), false);
});

test("standard NSIS builds preserve the standalone executable without changing caller arguments", async () => {
  for (const input of [["build"], ["build", "--bundles", "nsis"]]) {
    const args = Object.freeze([...input]);
    const result = await buildWindowsPackage(args, async (params) => {
      assert.deepEqual(params, [...input, "--no-binary-patching"]);
      return { status: 0, tail: built + bundling };
    });
    assert.equal(result, 0);
    assert.deepEqual(args, input);
  }
});

test("a sharing violation after makensis retries just the NSIS step once", async (t) => {
  const diagnostic = t.mock.method(console, "warn", () => {});
  for (const retryStatus of [0, 9, null]) {
    const steps = [];
    const result = await buildWindowsPackage(
      ["build"],
      async (args) => {
        steps.push(args);
        return { status: args[0] === "build" ? 1 : retryStatus, tail: log };
      },
      async (ms) => steps.push(ms),
    );
    assert.deepEqual(steps, [
      ["build", "--no-binary-patching"],
      1500,
      ["bundle", "--bundles", "nsis", "--ci", "--no-binary-patching"],
    ]);
    assert.equal(result, retryStatus ?? 1);
  }
  assert.equal(diagnostic.mock.callCount(), 3);
  assert.match(diagnostic.mock.calls[0].arguments[0], /NSIS/);
});

test("success, interrupted builds, compile errors and other bundle failures never retry", async () => {
  for (const [status, tail] of [
    [0, log],
    [null, log],
    [101, "error: could not compile (os error 32)"],
    [2, built + locked],
    [3, bundling + locked],
    [4, built + locked + bundling],
    [5, log.replace("os error 32", "os error 5")],
    [6, log.replace("failed to bundle project", "failed to sign")],
  ]) {
    let calls = 0;
    const result = await buildWindowsPackage(
      ["build"],
      async () => {
        calls++;
        return { status, tail };
      },
      () => assert.fail("unexpected retry"),
    );
    assert.equal(calls, 1);
    assert.equal(result, status ?? 1);
  }
});
