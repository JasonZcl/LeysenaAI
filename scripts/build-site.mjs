import { mkdir, copyFile, writeFile, lstat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { resolve, dirname } from "node:path";
import { pages } from "../website/render.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const target = resolve(root, "release/site");
const output = pages();
for (const dir of [dirname(target), target, resolve(target, "en")]) {
  await mkdir(dir, { recursive: true });
  const info = await lstat(dir);
  if (!info.isDirectory() || info.isSymbolicLink())
    throw Error("Unexpected site output directory " + dir);
}
const assets = [
  "public/logo.png",
  "website/styles.css",
  "website/interactions.js",
];
for (const name of [
  ...output.keys(),
  ...assets.map((s) => s.split("/").pop()),
]) {
  const to = resolve(target, name);
  const info = await lstat(to).catch((e) => {
    if (e.code !== "ENOENT") throw e;
  });
  if (info && (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1))
    throw Error("Unexpected site file " + name);
  if (output.has(name)) await writeFile(to, output.get(name), "utf8");
  else
    await copyFile(
      resolve(
        root,
        assets.find((s) => s.endsWith("/" + name)),
      ),
      to,
    );
}
console.log("Built " + output.size + " offline pages at " + target);
