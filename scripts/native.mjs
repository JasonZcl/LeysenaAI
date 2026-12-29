import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { delimiter, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildsNsis,
  buildWindowsPackage,
  releaseRustflags,
  runTauri,
} from "./windows-package.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const env = { ...process.env };
const local = resolve(root, ".local-tools");
const vsPath = join(local, "msvc-bin.txt");

// Optional machine-local toolchain. Normal checkouts use the installed SDK and Cargo.
if (process.platform === "win32" && existsSync(vsPath)) {
  const msvc = readFileSync(vsPath, "utf8").trim();
  const sdk = join(local, "sdk");
  const compiler = join(msvc, "cl.exe");
  if (!existsSync(compiler))
    throw new Error("请检查 .local-tools/msvc-bin.txt 中的 MSVC 路径。");
  env.PATH = [
    join(local, "rust", "bin"),
    msvc,
    join(sdk, "bin"),
    process.env.PATH,
  ].join(delimiter);
  env.INCLUDE = [
    join(local, "msvc", "include"),
    ...["ucrt", "shared", "um", "winrt"].map((x) => join(sdk, "include", x)),
  ].join(delimiter);
  env.LIB = [
    join(local, "msvc", "lib", "x64"),
    join(sdk, "lib", "um"),
    join(sdk, "lib", "ucrt"),
  ].join(delimiter);
  env.CARGO_HOME = join(local, "cargo");
  env.CARGO_TARGET_X86_64_PC_WINDOWS_MSVC_LINKER = join(msvc, "link.exe");
  env.CC = env.CXX = compiler;
  env.AR = join(msvc, "lib.exe");
  env.RC = join(sdk, "bin", "rc.exe");
  env.CARGO_PROFILE_DEV_DEBUG ??= "0";
  env.CARGO_BUILD_JOBS ??= "10";
}

const [tool, ...args] = process.argv.slice(2);
if (
  process.platform === "win32" &&
  ((tool === "tauri" &&
    (buildsNsis(args) || (args[0] === "build" && args[1] === "--no-bundle"))) ||
    (tool === "cargo" && args[0] === "test" && args.includes("--release")))
) {
  env.CARGO_ENCODED_RUSTFLAGS = releaseRustflags(root, env);
}
// Smoke tests embed their own frontend. Running them must never replace the
// normal dist/ or leave a later release build pointing at the test driver.
if (
  tool === "cargo" &&
  args.some(
    (arg, i) =>
      args[i - 1] === "--features" && arg.split(/[,\s]+/).includes("smoke"),
  )
) {
  const config = JSON.parse(env.TAURI_CONFIG || "{}");
  config.build = { ...config.build, frontendDist: "target/smoke/frontend" };
  env.TAURI_CONFIG = JSON.stringify(config);
}
const cli = createRequire(import.meta.url).resolve("@tauri-apps/cli/tauri.js");
if (tool !== "tauri" && tool !== "cargo")
  throw new Error("Expected tauri or cargo");
if (tool === "tauri" && buildsNsis(args)) {
  process.exitCode = await buildWindowsPackage(args, (params) =>
    runTauri(cli, params, { cwd: root, env }),
  );
} else {
  const r = spawnSync(
    tool === "tauri" ? process.execPath : "cargo",
    tool === "tauri" ? [cli, ...args] : args,
    { cwd: root, env, stdio: "inherit" },
  );
  if (r.error) throw r.error;
  process.exitCode = r.status ?? 1;
}
