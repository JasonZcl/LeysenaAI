// Exercise both opt-in archive and canvas checks with newly generated files.
// Optional desktop mode opens only the resulting local file in a smoke WebView.
// No site session, existing design ZIP or private screenshots are used.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import JSZip from "jszip";
import { withTestWorkspace } from "./test-workspace.mjs";

await withTestWorkspace(async (root, env) => {
  const input = join(root, "screens");
  const output = join(root, "output");
  const layout = join(root, "layout.html");
  const file = join(root, "fixture.zip");
  const total = 29;
  await mkdir(input);
  await mkdir(output);
  const zip = new JSZip();
  const items = [];
  const pixel =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  for (let n = 1; n <= total; n++) {
    const dir = "screen-" + n;
    const next = (n % total) + 1;
    const html =
      '<a href="../go/View' + next + '.html">Test view ' + n + "</a>";
    const body =
      "<!doctype html><html><head><title>" +
      dir +
      "</title></head><body>" +
      html +
      "</body></html>";
    await mkdir(join(input, dir));
    for (const [name, bytes] of [
      ["code.html", body],
      ["screen.png", Buffer.from(pixel, "base64")],
    ]) {
      await writeFile(join(input, dir, name), bytes);
      zip.file(dir + "/" + name, bytes);
    }
    items.push({
      kind: "page",
      name: "Page " + n,
      file: "pages/" + String(n).padStart(2, "0") + "-View" + n + ".html",
      no: n,
      g: Math.floor((n - 1) / 10),
      x: ((n - 1) % 10) * 450,
      y: Math.floor((n - 1) / 10) * 1000,
      w: 390,
      h: 844,
      html,
      png: "data:image/png;base64," + pixel,
    });
  }
  const reference = {
    groups: ["One", "Two", "Three"],
    style: "body{color:navy}",
    items: items.reverse(),
  };
  await writeFile(
    join(input, "index.html"),
    "<!doctype html><body>Fixture</body>",
  );
  await writeFile(
    layout,
    '<title>Fixture · Layout</title><script type="application/json" id="data">' +
      JSON.stringify(reference).replaceAll("<", "\\u003c") +
      "</script>",
  );
  await writeFile(
    file,
    await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }),
  );
  delete env.LEYSENA_TEST_DESIGN_OUTPUT;
  Object.assign(env, {
    LEYSENA_TEST_DESIGN_ZIP: file,
    LEYSENA_TEST_DESIGN_PAGES: String(total),
    LEYSENA_SCREENS: input,
    LEYSENA_LAYOUT: layout,
    LEYSENA_CANVAS_OUT: output,
  });
  const child = spawn(
    process.execPath,
    [
      "scripts/native.mjs",
      "cargo",
      "test",
      "--locked",
      "--release",
      "--features",
      "custom-protocol",
      "--manifest-path",
      "src-tauri/Cargo.toml",
      "web_artifacts::",
      "--",
      "--ignored",
      "--nocapture",
      "--test-threads=1",
    ],
    {
      cwd: new URL("../", import.meta.url),
      env,
      windowsHide: true,
      stdio: ["ignore", "pipe", "inherit"],
    },
  );
  let text = "";
  child.stdout.setEncoding("utf8").on("data", (s) => {
    text += s;
    process.stdout.write(s);
  });
  const [code] = await once(child, "close");
  assert.equal(code, 0);
  assert.match(text, /test result: ok\. 2 passed/);
  assert.match(text, /29 pages checked/);
  assert.match(text, /CANVAS: 29 items, 29 pages/);
  if (process.argv.includes("--desktop")) {
    const desktop = spawn(
      process.execPath,
      ["tests/chat-regression.mjs", "stitch-canvas"],
      {
        cwd: new URL("../", import.meta.url),
        env: {
          ...env,
          LEYSENA_TEST_PREVIEW_FILE: join(output, "全景画布.html"),
        },
        windowsHide: true,
        stdio: ["ignore", "pipe", "inherit"],
      },
    );
    let result = "";
    desktop.stdout.setEncoding("utf8").on("data", (chunk) => {
      process.stdout.write(chunk);
      result += chunk;
    });
    const [exit] = await once(desktop, "close");
    assert.equal(exit, 0);
    const report = JSON.parse(
      result.match(/^Canvas validation (.+)$/m)?.[1] ?? "null",
    );
    assert.equal(report?.pages, total);
    assert.equal(report?.compared, total);
    assert.equal(report?.links, total);
  }
});
