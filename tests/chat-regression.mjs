import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import scenarios from "./chat-scenarios.json" with { type: "json" };
import { withTestWorkspace } from "./test-workspace.mjs";

const args = process.argv.slice(2);
const measure = args[0] === "--measure";
const preview = args[0] === "--preview";
const previewModes = [
  "chrome-export",
  "browser-pane",
  "project-steer-pane",
  "model-options",
  "app-settings",
  "confirm-dialog",
  "feedback-layer",
  "usage-overview",
  "api-feedback",
  "compose-add",
];
const windows = process.platform === "win32";
const project = fileURLToPath(new URL("../", import.meta.url));
function selectScenarios() {
  if (measure) {
    if (!args[1] || args.length !== 2)
      throw Error("Expected --measure followed by the test binary");
    return [process.env.LEYSENA_SMOKE_PREVIEW || ""];
  }
  if (preview) {
    if (args.length !== 2 || !previewModes.includes(args[1]))
      throw Error(
        "Expected --preview followed by one of: " + previewModes.join(", "),
      );
    return [args[1]];
  }
  if (!args.length) return scenarios;
  return args.map((label) => {
    const mode = label === "full" ? "" : label;
    if (
      !scenarios.includes(mode) &&
      !["model-decisions", "chat-scroll", "stitch-canvas"].includes(mode)
    )
      throw Error("Unknown desktop scenario: " + label);
    return mode;
  });
}

const selected = selectScenarios();
const binary = measure
  ? resolve(args[1])
  : join(
      project,
      "src-tauri/target/smoke/release",
      windows ? "leysenaai.exe" : "leysenaai",
    );

// A release executable would open the real workspace despite the redirected
// temp variables. Check both smoke-only strings before starting any process.
function checkBinary(path) {
  const bytes = readFileSync(path);
  if (
    !bytes.includes("LEYSENA_SMOKE_PREVIEW") ||
    !bytes.includes("leysena-smoke-")
  )
    throw Error(
      "Expected a desktop test binary. Run npm run test:smoke first.",
    );
  // The optimizer can replace command-name comparisons by immediate
  // constants. The actual shell directory and environment key are strings
  // passed to the OS, unlike a Rust match arm.
  return (
    bytes.includes("shell-webview") &&
    bytes.includes("LEYSENA_SMOKE_INTERACTIVE")
  );
}
const isolatedProfiles = checkBinary(binary);
if (windows && !measure && !isolatedProfiles)
  throw Error("Rebuild the test application with isolated WebView2 profiles.");

function readReport(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    // A progress read can race a write. The final report is mandatory.
    return null;
  }
}

async function check(mode, root, env) {
  const localZip = env.LEYSENA_TEST_DESIGN_ZIP;
  const previewFile = env.LEYSENA_TEST_PREVIEW_FILE;
  delete env.LEYSENA_TEST_PREVIEW_FILE;
  delete env.LEYSENA_TEST_DESIGN_ZIP;
  const label = mode || "full";
  const interactive = previewModes.includes(mode);
  const expected = interactive
    ? mode.endsWith("-pane")
      ? mode
      : mode + "-preview"
    : "ok";
  const server = spawn(process.execPath, ["tests/mock.mjs"], {
    cwd: project,
    env,
    stdio: ["ignore", "pipe", "inherit", "ipc"],
    windowsHide: true,
  });
  const stopped = once(server, "exit");
  let app;
  let interrupted = false;
  const stop = () => {
    interrupted = true;
    app?.kill("SIGKILL");
    server.kill();
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    // Listen for our own mock's ready message. A different process may
    // already be using this port, or a slow machine may take longer to bind.
    const ready = await Promise.race([
      once(server.stdout, "data", { signal: AbortSignal.timeout(5000) }),
      stopped,
    ]);
    if (interrupted || String(ready[0]).trim() !== "ready")
      throw Error("Local mock did not start");
    env.LEYSENA_SMOKE_PREVIEW = mode;
    env.LEYSENA_SMOKE_INTERACTIVE = interactive ? "1" : "0";
    if (mode === "stitch-canvas") {
      if (!previewFile || !previewFile.toLowerCase().endsWith(".html"))
        throw Error(
          "Set LEYSENA_TEST_PREVIEW_FILE to an exported canvas HTML.",
        );
      env.LEYSENA_TEST_PREVIEW_FILE = resolve(previewFile);
    }
    if (mode === "web-import") {
      if (previewFile) env.LEYSENA_TEST_PREVIEW_FILE = previewFile;
      if (localZip) env.LEYSENA_TEST_DESIGN_ZIP = localZip;
      else {
        const { default: JSZip } = await import("jszip");
        const zip = new JSZip();
        const png = Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
          "base64",
        );
        for (let n = 1; n <= 29; n++) {
          const base = "design/page_" + n + "/";
          zip.file(
            base + "code.html",
            "<!doctype html><title>Mock " +
              n +
              "</title><p>Offline " +
              n +
              "</p><script>throw Error('blocked')</script>",
          );
          zip.file(base + "screen.png", png);
        }
        for (let n = 1; n <= 11; n++)
          zip.file("design/image_" + n + "/screen.png", png);
        zip.file(
          "design/example_design_system.md",
          "# Guide\n</script><iframe src='https://untrusted.invalid'></iframe>",
        );
        const path = join(root, "example.zip");
        await writeFile(path, await zip.generateAsync({ type: "nodebuffer" }), {
          flag: "wx",
        });
        env.LEYSENA_TEST_DESIGN_ZIP = path;
      }
    }
    if (windows) {
      if (!interactive) {
        // Keep timers advancing while the automated shell stays hidden.
        env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = [
          env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS,
          "--disable-background-timer-throttling",
          "--disable-renderer-backgrounding",
          "--disable-backgrounding-occluded-windows",
        ]
          .filter(Boolean)
          .join(" ");
      }
      // Keep profile isolation even when intentionally simulating an override.
      // Never let a test inherit the user's own WebView2 storage directory.
      if (!isolatedProfiles || env.LEYSENA_TEST_SHARED_WEBVIEW_DIR === "1")
        env.WEBVIEW2_USER_DATA_FOLDER = join(root, "webview");
      else delete env.WEBVIEW2_USER_DATA_FOLDER;
    }
    const start = performance.now();
    app = spawn(binary, [], {
      cwd: project,
      env,
      stdio: ["ignore", measure ? "ignore" : "inherit", "inherit"],
      windowsHide: !interactive,
      timeout: interactive ? 0 : mode ? 90_000 : 600_000,
      killSignal: "SIGKILL",
    });
    const path = join(root, "leysena-smoke-" + app.pid, "report.json");
    let count = 0;
    let lastProgress = start;
    let lastPoint;
    function progress(report) {
      if (report?.milestones?.length > count) {
        count = report.milestones.length;
        lastProgress = performance.now();
      }
      if (!report?.point || lastPoint === report.point) return;
      lastPoint = report.point;
      if (interactive && lastPoint === expected) {
        clearInterval(watchdog);
        console.error("Preview ready. Close the test window when finished.");
      }
      if (measure) {
        const ms = Math.round(performance.now() - start);
        console.log(JSON.stringify({ ms, pid: app.pid, report }));
      } else if (report.point !== "ok") {
        console.log(label, "-", report.point);
      }
    }
    const watchdog = setInterval(
      () => {
        progress(readReport(path));
        if (performance.now() - lastProgress >= 90_000) app.kill("SIGKILL");
      },
      measure ? 80 : 1000,
    );
    const [code, signal] = await once(app, "exit").finally(() =>
      clearInterval(watchdog),
    );
    const report = readReport(path);
    progress(report);
    if (interrupted || code !== 0 || report?.point !== expected)
      throw Error(
        label +
          " stopped (" +
          (signal ?? code) +
          "). Last checkpoint: " +
          (report?.point || lastPoint || "no report"),
      );
    if (
      report.op !== "testReport" ||
      !Array.isArray(report.milestones) ||
      !report.milestones.length
    )
      throw Error("Invalid test report for " + label);
    if (report.overflow) throw Error("Layout overflow in " + label);
    if (mode === "stitch-canvas")
      console.log("Canvas validation", JSON.stringify(report.result));
    return report.milestones.length;
  } finally {
    server.kill();
    try {
      await stopped;
    } finally {
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
    }
  }
}

// Each mock has state and uses the same local port. Wait for the previous
// scenario, including its cache cleanup, before starting another one.
let total = 0;
const started = performance.now();
for (const mode of selected) {
  const label = mode || "full";
  if (!measure) console.log("Running", label);
  const count = await withTestWorkspace((root, env) => check(mode, root, env));
  if (preview) console.log("Preview closed:", label);
  else if (!measure) console.log(label, "passed -", count, "checkpoints");
  total += count;
}
if (!measure && !preview)
  console.log(
    selected.length,
    "scenarios passed,",
    total,
    "checkpoints in",
    ((performance.now() - started) / 1000).toFixed(1),
    "seconds",
  );
