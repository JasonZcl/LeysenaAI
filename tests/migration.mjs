import { spawn } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import { withTestWorkspace } from "./test-workspace.mjs";

// The native launcher may still have Cargo children writing into the sandbox.
// On interruption let the active command close before reclaiming its files.
let interrupted = false;
function cancel() {
  interrupted = true;
}

async function run(env, ...args) {
  if (interrupted) throw Error("Migration test interrupted");
  const child = spawn(process.execPath, args, {
    cwd: new URL("../", import.meta.url),
    env,
    windowsHide: true,
    stdio: ["ignore", "pipe", "inherit"],
  });
  let output = "";
  child.stdout.setEncoding("utf8").on("data", (text) => {
    process.stdout.write(text);
    output += text;
  });
  const [code, signal] = await once(child, "close");
  if (interrupted) throw Error("Migration test interrupted");
  if (code !== 0) throw Error(args[0] + " stopped with " + (signal ?? code));
  return output;
}

process.once("SIGINT", cancel);
process.once("SIGTERM", cancel);
try {
  // Never consume a developer's existing LEYSENA_FIXTURE or delete its data.
  await withTestWorkspace(async (root, env) => {
    env.LEYSENA_FIXTURE = join(root, "input");
    await run(env, "tests/fixture.mjs", env.LEYSENA_FIXTURE);
    const result = await run(
      env,
      "scripts/native.mjs",
      "cargo",
      "test",
      "--locked",
      "--release",
      "--features",
      "custom-protocol",
      "--manifest-path",
      "src-tauri/Cargo.toml",
      "checks::synthetic_import_and_first_page",
      "--",
      "--ignored",
      "--exact",
      "--nocapture",
    );
    // Cargo can exit successfully when a renamed test no longer matches.
    if (!result.includes("test result: ok. 1 passed;"))
      throw Error("The migration benchmark did not run exactly once");
  });
} finally {
  process.off("SIGINT", cancel);
  process.off("SIGTERM", cancel);
}
