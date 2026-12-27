import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import scenarios from "./chat-scenarios.json" with { type: "json" };

// Keep the WebView2 profile isolation and native memory measurements on Windows.
if (process.platform === "win32") {
  const run = spawnSync(
    "powershell.exe",
    ["-NoProfile", "-File", "tests/chat-regression.ps1", "-SkipBuild"],
    { stdio: "inherit" },
  );
  if (run.error) throw run.error;
  process.exit(run.status ?? 1);
}

// Each scenario needs its own mock (which keeps request counters) and a
// fresh temporary directory, including on PID reuse.
async function check(mode) {
  const label = mode || "full";
  const root = await mkdtemp(join(tmpdir(), "leysena-chat-"));
  const server = spawn(process.execPath, ["tests/mock.mjs"], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  const stopped = once(server, "exit");
  try {
    const ready = await Promise.race([
      once(server.stdout, "data", { signal: AbortSignal.timeout(5000) }),
      stopped,
    ]);
    if (String(ready[0]).trim() !== "ready")
      throw Error("Local mock did not start");
    const app = spawn("src-tauri/target/smoke/release/leysenaai", [], {
      env: { ...process.env, TMPDIR: root, LEYSENA_SMOKE_PREVIEW: mode },
      stdio: "inherit",
      timeout: mode ? 90_000 : 600_000,
      killSignal: "SIGKILL",
    });
    const path = join(root, "leysena-smoke-" + app.pid, "report.json");
    // The full suite has hundreds of checkpoints. Allow slow background
    // WebViews to make progress, but stop a frozen run even before its cap.
    let last = 0;
    let lastProgress = performance.now();
    const watchdog =
      !mode &&
      setInterval(async () => {
        const report = await readFile(path, "utf8")
          .then(JSON.parse)
          .catch(() => null);
        if (app.exitCode !== null || app.signalCode !== null) return;
        if (report?.milestones?.length > last) {
          last = report.milestones.length;
          lastProgress = performance.now();
          console.log(label, "in progress -", last, "checkpoints");
        } else if (performance.now() - lastProgress >= 90_000) {
          app.kill("SIGKILL");
        }
      }, 15_000);
    const [code, signal] = await once(app, "exit").finally(() => {
      if (watchdog) clearInterval(watchdog);
    });
    if (code !== 0) {
      const report = await readFile(path, "utf8")
        .then(JSON.parse)
        .catch(() => undefined);
      throw Error(
        "Desktop test stopped: " +
          (signal ?? code) +
          ". Last checkpoint: " +
          (report?.point || "no report"),
      );
    }
    const report = JSON.parse(await readFile(path, "utf8"));
    if (report.point !== "ok") throw Error(report.point);
    if (report.overflow) throw Error("Layout overflow");
    console.log(label, "passed -", report.milestones.length, "checkpoints");
  } catch (error) {
    console.error(label, "failed. Retained test workspace:", root);
    throw error;
  } finally {
    server.kill();
    await stopped;
  }
  await rm(root, { recursive: true, force: true });
}

for (const scenario of scenarios) await check(scenario);
