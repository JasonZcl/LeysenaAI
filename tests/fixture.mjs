import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
// Reproducible size and schema for testing the WPF importer without any user data.
const dir = resolve(process.argv[2] || "sample-workspace");
await mkdir(dir);
for (const k of ["Library", "Conversations"]) await mkdir(join(dir, k));
const sample =
  "项目会议记录。本周的工作包括整理资料、预览数据和测试对话流程。下周安排验证。\n";
const make = (n) => sample.repeat(Math.ceil(n / sample.length)).slice(0, n);
const put = (k, x) =>
  writeFile(
    join(dir, k, x.id.replaceAll("-", "") + ".json"),
    "\uFEFF" +
      JSON.stringify(x, null, 2).replace(
        /[\u0080-\uffff]/g,
        (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"),
      ),
    { flag: "wx" },
  );
const start = Date.now();
for (let i = 0; i < 1000; i++) {
  const updatedAt = new Date(start - i * 60000).toISOString();
  await put("Conversations", {
    id: randomUUID(),
    title: "办公会话 " + i,
    updatedAt,
    messages: Array.from({ length: 40 }, (_, j) => ({
      text: make(j % 2 === 0 ? 128 : 896),
      isUser: j % 2 === 0,
      createdAt: updatedAt,
      modelLabel: j % 2 ? "测试模型" : "",
      state: 0,
      attachments: [],
      images: [],
      steps: [],
    })),
  });
}
for (let i = 0; i < 200; i++)
  await put("Library", {
    id: randomUUID(),
    name: "记录 " + i + ".md",
    text: make(24000),
    importedAt: new Date(start - i * 1000).toISOString(),
  });
console.log(dir);
