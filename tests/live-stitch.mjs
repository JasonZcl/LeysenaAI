// Explicit, real download using the composer and Chrome export button.
// Not part of automated suites. No mock server or local archive input.
import { lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { basename, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { withTestWorkspace } from "./test-workspace.mjs";

const args = process.argv.slice(2);
const debug = args.at(-1) === "--debug";
if (debug) args.pop();
// An optional validated, data-only profile can be supplied to a clean test
// workspace. It has no pages, scripts, source checkout or archive path.
const layoutPath =
  args.at(-2) === "--layout-profile" ? args.splice(-2, 2)[1] : undefined;
let layout;
if (layoutPath) {
  const stat = await lstat(layoutPath);
  if (
    !stat.isFile() ||
    stat.size > 8 * 1024 * 1024 ||
    !isAbsolute(layoutPath) ||
    !/^[a-f0-9]{64}\.json$/.test(basename(layoutPath))
  )
    throw Error("Expected an exported layout profile.");
  layout = await readFile(layoutPath);
  const meta = JSON.parse(layout.toString("utf8"));
  if (
    !Array.isArray(meta.items) ||
    !meta.items.length ||
    Object.keys(meta).sort().join(",") !==
      "groups,items,licenses,style,title" ||
    meta.items.some(
      (row) =>
        Object.keys(row).sort().join(",") !==
        "alias,group,h,kind,name,no,path,w,x,y",
    )
  )
    throw Error("Only data-only layout profiles are accepted.");
}
const directory =
  args.at(-2) === "--downloads" ? args.splice(-2, 2)[1] : undefined;
if (directory && !isAbsolute(directory))
  throw Error("Specify the full Chrome download directory");
const match =
  /^https:\/\/stitch\.google\.com\/projects\/([0-9]{1,32})\/?$/.exec(
    args[0] || "",
  );
if (
  process.platform !== "win32" ||
  !match ||
  args.length > 2 ||
  (args.length === 2 && !/^[1-9]\d{0,3}$/.test(args[1]))
) {
  throw Error(
    "Usage on Windows: node tests/live-stitch.mjs https://stitch.google.com/projects/NUMBER [expected-pages] [--downloads DIR] [--layout-profile PROFILE.json] [--debug]",
  );
}

const binary = fileURLToPath(
  new URL(
    debug
      ? "../src-tauri/target/debug/leysenaai.exe"
      : "../src-tauri/target/smoke/release/leysenaai.exe",
    import.meta.url,
  ),
);
const bytes = await readFile(binary);
for (const marker of [
  "LEYSENA_LIVE_PROJECT",
  "leysena-smoke-",
  "LEYSENA_SMOKE_INTERACTIVE",
  "shell-webview",
]) {
  if (!bytes.includes(marker))
    throw Error("Rebuild the isolated smoke application first.");
}
const started = Date.now();
await withTestWorkspace(async (root, env) => {
  for (const key of Object.keys(env)) {
    if (/^(LEYSENA_TEST_|WEBVIEW2_)/i.test(key)) delete env[key];
  }
  env.LEYSENA_SMOKE_PREVIEW = "stitch-live";
  env.LEYSENA_LIVE_PROJECT = match[1];
  delete env.LEYSENA_LIVE_DIRECTORY;
  if (directory) env.LEYSENA_LIVE_DIRECTORY = directory;
  env.LEYSENA_SMOKE_INTERACTIVE = "0";
  env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS =
    "--disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows";
  console.log(
    "Real Chrome export, existing tab only. Started",
    new Date(started).toISOString(),
  );
  const app = spawn(binary, [], {
    env,
    stdio: ["ignore", "inherit", "inherit"],
    windowsHide: true,
    timeout: 465000,
  });
  const ended = once(app, "exit");
  if (layout && app.pid) {
    try {
      const cache = join(root, "leysena-smoke-" + app.pid, "stitch-layouts");
      await mkdir(cache, { recursive: true });
      await writeFile(join(cache, basename(layoutPath)), layout, {
        flag: "wx",
      });
    } catch (error) {
      app.kill("SIGKILL");
      await ended;
      throw error;
    }
  }
  const [code] = await ended;
  const report = JSON.parse(
    await readFile(
      join(root, "leysena-smoke-" + app.pid, "report.json"),
      "utf8",
    ),
  );
  if (code !== 0 || report.point !== "ok")
    throw Error("Export failed. " + report.point);
  const result = report.result;
  console.log(
    JSON.stringify({
      started: new Date(started).toISOString(),
      finished: new Date().toISOString(),
      milestones: report.milestones,
      ...result,
    }),
  );
  if (
    !result.ok ||
    !result.pageCount ||
    !result.offline ||
    (layout && !result.mapped) ||
    !report.milestones?.includes("stitch-live-single-tab") ||
    result.loaded !== result.pageCount ||
    (args[1] && result.pageCount !== Number(args[1]))
  )
    throw Error("Page count or browser verification failed");
});
