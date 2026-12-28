import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import {
  mkdir,
  readFile,
  readdir,
  rename,
  rmdir,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { withTestWorkspace } from "./test-workspace.mjs";

const disposable = (run) => withTestWorkspace(run, { keep: false });
const marker = (root) => join(root, ".leysena-test");

test("parallel test runs isolate temp variables and clean their own files", async () => {
  const original = { ...process.env };
  const roots = await Promise.all(
    [1, 2].map(() =>
      disposable(async (root, env) => {
        for (const key of ["TEMP", "TMP", "TMPDIR"]) {
          assert.equal(env[key], root);
          assert.equal(process.env[key], original[key]);
        }
        await mkdir(join(root, "nested"));
        await writeFile(join(root, "nested", "db.sqlite"), "data");
        return root;
      }),
    ),
  );
  assert.notEqual(roots[0], roots[1]);
  for (const root of roots) assert.equal(existsSync(root), false);
});

test("a failed scenario releases its workspace and keeps the original error", async () => {
  const failure = Error("mock failed");
  let path;
  await assert.rejects(
    disposable(async (root) => {
      path = root;
      await writeFile(join(root, "report.json"), "{}");
      throw failure;
    }),
    (error) => error === failure,
  );
  assert.equal(existsSync(path), false);
});

test("keeping a workspace requires explicit opt-in", async (t) => {
  const diagnostic = t.mock.method(console, "error", () => {});
  const path = await withTestWorkspace(async (root) => root, { keep: true });
  assert.equal(existsSync(marker(path)), true);
  assert.equal(diagnostic.mock.calls[0].arguments.at(-1), path);
  await unlink(marker(path));
  await rmdir(path);
});

test("cleanup refuses a changed ownership marker", async (t) => {
  t.mock.method(console, "error", () => {});
  let path;
  await assert.rejects(
    disposable(async (root) => {
      path = root;
      await writeFile(marker(root), "changed");
    }),
    /identity changed/,
  );
  assert.equal(await readFile(marker(path), "utf8"), "changed");
  await unlink(marker(path));
  await rmdir(path);
});

test("a replacement directory at the same path is preserved even with a copied marker", async (t) => {
  t.mock.method(console, "error", () => {});
  await disposable(async (other) => {
    let path;
    const moved = join(other, "original");
    await assert.rejects(
      disposable(async (root) => {
        path = root;
        await rename(root, moved);
        await mkdir(root);
        await writeFile(marker(root), await readFile(marker(moved)));
      }),
      /identity changed/,
    );
    assert.equal(existsSync(marker(moved)), true);
    assert.equal(existsSync(marker(path)), true);
    await unlink(marker(path));
    await rmdir(path);
  });
});

test("cleanup refuses a junction to a sibling workspace without touching its contents", async (t) => {
  t.mock.method(console, "error", () => {});
  await disposable(async (other) => {
    const file = join(other, "preserve.txt");
    await writeFile(file, "preserve");
    let path;
    await assert.rejects(
      disposable(async (root) => {
        path = root;
        await symlink(
          other,
          join(root, "redirect"),
          process.platform === "win32" ? "junction" : "dir",
        );
      }),
      /link or special file/,
    );
    assert.equal(await readFile(file, "utf8"), "preserve");
    await unlink(join(path, "redirect"));
    await unlink(marker(path));
    await rmdir(path);
  });
});

test(
  "Windows cleanup tolerates a brief WebView-style file lock",
  {
    skip: process.platform !== "win32",
  },
  async () => {
    let closed;
    const path = await disposable(async (root, env) => {
      await writeFile(join(root, "profile.lock"), "sample");
      const lock = spawn(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "$f = [IO.File]::Open((Join-Path $env:TEMP 'profile.lock'), 'Open', 'Read', 'None'); " +
            "try { Write-Output 'locked'; Start-Sleep -Milliseconds 350 } finally { $f.Dispose() }",
        ],
        { env, windowsHide: true, stdio: ["ignore", "pipe", "inherit"] },
      );
      closed = once(lock, "exit");
      const ready = await Promise.race([once(lock.stdout, "data"), closed]);
      assert.equal(String(ready[0]).trim(), "locked");
      return root;
    });
    assert.equal((await closed)[0], 0);
    assert.equal(existsSync(path), false);
  },
);

test("unknown scenarios and non-test binaries stop before starting a workspace", async () => {
  await disposable(async (root, env) => {
    const binary = join(root, "not-a-test-build.exe");
    await writeFile(binary, "sample bytes");
    for (const [args, message] of [
      [["provider-routing", "typo"], /Unknown desktop scenario: typo/],
      [["--measure", binary], /Expected a desktop test binary/],
      [["--preview", "unknown"], /Expected --preview/],
    ]) {
      const run = spawnSync(
        process.execPath,
        ["tests/chat-regression.mjs", ...args],
        {
          cwd: new URL("../", import.meta.url),
          encoding: "utf8",
          windowsHide: true,
          env,
          timeout: 10_000,
        },
      );
      assert.equal(run.status, 1, run.stderr);
      assert.match(run.stderr, message);
      assert.equal(
        (await readdir(root)).some((name) => name.startsWith("leysena-check-")),
        false,
      );
      assert.equal(await readFile(binary, "utf8"), "sample bytes");
    }
  });
});
