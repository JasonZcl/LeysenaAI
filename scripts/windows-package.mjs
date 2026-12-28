import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { stripVTControlCharacters } from "node:util";

// Only the default Windows builds can be reproduced by the bundle command
// below. Leave custom targets, features, signing options and dev runs alone.
export function buildsNsis(args, platform = process.platform) {
  return (
    platform === "win32" &&
    args[0] === "build" &&
    (args.length === 1 ||
      (args.length === 3 && args[1] === "--bundles" && args[2] === "nsis"))
  );
}

export async function runTauri(cli, args, options) {
  const child = spawn(process.execPath, [cli, ...args], {
    ...options,
    windowsHide: true,
    stdio: ["inherit", "pipe", "pipe"],
  });
  let tail = "";
  for (const stream of ["stdout", "stderr"]) {
    child[stream].setEncoding("utf8").on("data", (text) => {
      process[stream].write(text);
      tail = (tail + text).slice(-16384);
    });
  }
  const [status] = await once(child, "close");
  return { status, tail: stripVTControlCharacters(tail) };
}

export async function buildWindowsPackage(args, run, wait = delay) {
  // We ship one Windows installer type and have no per-bundle updater.
  // Tauri otherwise rewrites the Cargo executable twice, and can fail to
  // restore the standalone binary while Windows is scanning the new files.
  // Keep both executables byte-identical. Custom builds bypass this helper.
  const preserve = "--no-binary-patching";
  const { status, tail } = await run([...args, preserve]);
  // A transient sharing violation after makensis can leave an incomplete
  // installer. Reuse the finished binary, never infer success from a file.
  const nsis = tail.lastIndexOf("Running makensis to produce ");
  if (
    !status ||
    nsis < 0 ||
    !tail.slice(0, nsis).includes("Built application at:") ||
    !/failed to bundle project:[^\r\n]*\(os error 32\)/.test(tail.slice(nsis))
  ) {
    return status ?? 1;
  }
  console.warn(
    "Windows 报告文件占用，稍后将使用已编译的程序重试一次 NSIS 打包。",
  );
  await wait(1500);
  const retry = await run(["bundle", "--bundles", "nsis", "--ci", preserve]);
  return retry.status ?? 1;
}
