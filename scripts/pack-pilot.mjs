// Build a private handoff from a strict file list. Never walk release/,
// user workspaces, design archives, diagnostics, or stale output folders.
import { createHash } from "node:crypto";
import { readFile, writeFile, lstat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import JSZip from "jszip";
import meta from "../package.json" with { type: "json" };
import desktop from "../src-tauri/tauri.conf.json" with { type: "json" };
import { pages } from "../website/render.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const version = meta.version;
const prefix = "LeysenaAI_" + version + "_x64";
const setup = prefix + "-setup.exe";
const target = resolve(root, "release", prefix + "-pilot.zip");
const includeGuide = process.argv.includes("--include-guide");
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
if (!/^\d+\.\d+\.\d+$/.test(version) || desktop.version !== version)
  throw Error("Inconsistent release version");
const base = await lstat(resolve(root, "release"));
if (!base.isDirectory() || base.isSymbolicLink())
  throw Error("Unexpected release directory");
async function read(name) {
  const path = resolve(root, name);
  const stat = await lstat(path);
  if (!stat.isFile() || stat.isSymbolicLink() || !stat.size)
    throw Error("Unexpected file " + name);
  return readFile(path);
}
const source = "src-tauri/target/release/bundle/nsis/" + setup;
const exe = await read(source);
if (
  exe.subarray(0, 2).toString() !== "MZ" ||
  !exe.includes("NullsoftInst") ||
  !exe.includes(Buffer.from(version, "utf16le"))
)
  throw Error(
    "Build the matching Windows NSIS installer with npm run package first.",
  );
const files = new Map([[setup, exe]]);
const guide = "LeysenaAI-" + version + "-Guide.pdf";
if (includeGuide) {
  const pdf = await read(
    "outputs/pilot-" +
      version +
      "/output/pdf/LeysenaAI-" +
      version +
      "-邀请试用指南.pdf",
  );
  if (!pdf.subarray(0, 5).equals(Buffer.from("%PDF-")))
    throw Error("Expected a PDF guide");
  files.set(guide, pdf);
}
for (const [name, html] of pages()) {
  if (!/^(en\/)?(index|compatibility|privacy|help)\.html$/.test(name))
    throw Error("Unexpected help page");
  files.set("site/" + name, Buffer.from(html));
}
for (const name of ["styles.css", "interactions.js", "logo.png"])
  files.set(
    "site/" + name,
    await read((name === "logo.png" ? "public/" : "website/") + name),
  );
const notes = [
  "LeysenaAI " + version + "   /   Windows x64",
  "",
  "邀请试用",
  "请先解压到新目录，向邀请人独立核对安装包来源与 SHA-256。已有旧版时，请先备份数据并退出。",
  "本版未签名。若系统阻止运行或校验值不符，请停止并联系邀请人，保留系统防护。",
  "安装需要 Microsoft Edge WebView2，可选择简体中文或英文。",
  "打开 site/index.html 查看离线帮助、功能对照与隐私说明。",
  "仅检查网络时，请选择连接自检。测试 API 连接、发送消息和使用工具可能产生费用。",
  "请使用虚构资料。不要发送密钥、完整对话、工作区备份或含隐私的截图。",
  "",
  "Invited pilot",
  "Extract to a new folder. Verify the installer source and hash with your host separately.",
  "Before upgrading, back up your data and exit the app. Microsoft Edge WebView2 is required.",
  "This build is unsigned. If blocked or the hash differs, stop and contact your host. Keep system protections on.",
  "Open site/en/index.html for offline help, feature support and privacy details.",
  "Use Check network for a probe. Testing an API connection, sending messages or using tools may incur charges.",
  "Use fictional data. Never share keys, full chats, backups or screenshots with private information.",
  "",
  setup,
  "SHA-256   " + hash(exe),
  ...(includeGuide ? ["", "简体中文 / English   " + guide] : []),
  "",
];
files.set("README.txt", Buffer.from(notes.join("\r\n")));
files.set(
  "SHA256SUMS.txt",
  Buffer.from(
    [...files].map(([name, data]) => hash(data) + "  " + name + "\n").join(""),
  ),
);
const zip = new JSZip();
const date = (await lstat(resolve(root, source))).mtime;
for (const [name, data] of files)
  zip.file(name, data, {
    date,
    createFolders: false,
    compression: name === setup ? "STORE" : "DEFLATE",
  });
const result = await zip.generateAsync({ type: "nodebuffer" });
const check = await JSZip.loadAsync(result, { checkCRC32: true });
if (Object.keys(check.files).length !== files.size)
  throw Error("Unexpected bundle contents");
for (const [name, data] of files)
  if (!(await check.file(name).async("nodebuffer")).equals(data))
    throw Error("Mismatch in " + name);
try {
  await writeFile(target, result, { flag: "wx" });
} catch (error) {
  if (error.code !== "EEXIST" || !(await read(target)).equals(result))
    throw error;
}
console.log(target);
console.log("Installer SHA-256", hash(exe));
console.log("Pilot ZIP SHA-256", hash(result));
