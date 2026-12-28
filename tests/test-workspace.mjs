import { randomUUID } from "node:crypto";
import {
  lstat,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

// Never search the system temp directory for old runs. Only the closure that
// created this directory has the identity and nonce required to remove it.
export async function withTestWorkspace(
  run,
  { keep = process.env.LEYSENA_KEEP_TEST_WORKSPACE === "1" } = {},
) {
  const parent = await realpath(tmpdir());
  const root = await mkdtemp(join(parent, "leysena-check-"));
  const created = await lstat(root, { bigint: true });
  const marker = join(root, ".leysena-test");
  const nonce = randomUUID();
  await writeFile(marker, nonce, { flag: "wx" });

  let failed = false;
  try {
    return await run(root, {
      ...process.env,
      TEMP: root,
      TMP: root,
      TMPDIR: root,
    });
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    if (keep) {
      console.error("Retained test workspace:", root);
    } else {
      try {
        const current = await lstat(root, { bigint: true });
        if (
          dirname(root) !== parent ||
          !current.isDirectory() ||
          current.dev !== created.dev ||
          current.ino !== created.ino ||
          (await realpath(root)) !== root ||
          !(await lstat(marker)).isFile() ||
          (await readFile(marker, "utf8")) !== nonce
        ) {
          throw Error("Test workspace identity changed");
        }
        await checkTree(root);
        // WebView2 may release its profile a moment after the app exits.
        await rm(root, { recursive: true, maxRetries: 8, retryDelay: 100 });
      } catch (error) {
        console.error(
          "Could not safely clean test workspace:",
          root,
          error.message,
        );
        if (!failed) throw error;
      }
    }
  }
}

// A link or junction created by a test must never lead cleanup into a project,
// another test, or the user's browser profile.
async function checkTree(dir) {
  for (const item of await readdir(dir, { withFileTypes: true })) {
    if (item.isDirectory()) await checkTree(join(dir, item.name));
    else if (!item.isFile())
      throw Error("Unexpected link or special file in test workspace");
  }
}
