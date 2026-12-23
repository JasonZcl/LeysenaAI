import { test } from "node:test";
import assert from "node:assert/strict";
import { scheduleDraft } from "../src/timing.ts";
import { scheduleIntent, bindingJobs } from "../src/intent.ts";
import {
  automaticCandidate,
  wantsCode,
  codeMode,
  wantsPage,
  declinesWeb,
  followup,
} from "../src/actions.ts";
const now = new Date(2026, 11, 17, 7);
test("Recognize supported project, build and module filenames as code requests", () => {
  for (const name of [
    "App.csproj",
    "App.slnx",
    "main.fs",
    "App.fsproj",
    "main.vb",
    "App.vbproj",
    "Directory.Build.props",
    "Build.targets",
    "types/api.pyi",
    "scripts/setup.cjs",
    "scripts/setup.mjs",
    "Dockerfile",
    "Makefile",
  ]) {
    assert.equal(wantsCode("修改 " + name), true, name);
  }
  assert.equal(wantsCode("帮我整理今天的会议纪要"), false);
});
const draft = (body) =>
  scheduleDraft(
    {
      body,
      files: [{ id: "ref" }, { name: "local" }],
      images: [],
      workflow: null,
    },
    "p",
    "c",
    now,
  );
test("WPF schedule clock samples and calendar rules", () => {
  for (const [s, time] of [
    ["每天中午一点", "13:00"],
    ["每天中午十二点半", "12:30"],
    ["每天早上八点零五分", "08:05"],
    ["每天凌晨零点零三分", "00:03"],
    ["每天下午三点十五分", "15:15"],
    ["每周一下午三点", "15:00"],
    ["每周一到五下午三点半", "15:30"],
    ["每周二九点", "09:00"],
    ["每周五09:05", "09:05"],
    ["每天八点半", "08:30"],
    ["每天 08:05 ", "08:05"],
    ["明晚八点", "20:00"],
  ]) {
    const b = s + "提醒我";
    assert.equal(scheduleIntent(b), "new", s);
    assert.equal(new Date(draft(b).at).toTimeString().slice(0, 5), time, s);
  }
  assert.equal(draft("明晚八点提醒我").at, +new Date(2026, 11, 18, 20));
  assert.equal(draft("每周一到五下午三点半提醒我").repeat, "weekdays");
  assert.equal(new Date(draft("每周二九点提醒我").at).getDay(), 2);
  assert.equal(
    draft("创建定时任务 2027-01-05 09:00 发送年报").at,
    +new Date(2027, 0, 5, 9),
  );
  assert.equal(draft("每两小时生成简报").minutes, 120);
});
test("Clarify invalid times and preserve only selected library documents", () => {
  for (const s of [
    "创建定时任务 提醒我",
    "每天25:60提醒我",
    "创建定时任务 2027-02-29 13:30 年报",
    "今天六点提醒我",
  ])
    assert.equal(draft(s).at, 0, s);
  assert.equal(scheduleIntent("每天喝多少水比较合适？"), null);
  assert.equal(scheduleIntent("有哪些定时任务？"), "list");
  assert.equal(scheduleIntent("每天八点上班有什么好处"), null);
  assert.equal(draft("每周上午九点汇报").at, 0);
  assert.equal(
    draft("每天上午十二点〇三分通知我").at,
    +new Date(2026, 11, 18, 0, 3),
  );
  assert.equal(
    scheduleIntent("请将定时任务「股票」的结果转发到本对话"),
    "bind",
  );
  assert.equal(scheduleIntent("每天九点发送到本对话"), "new");
  const job = draft("每天九点生成 Excel 采购表");
  assert.equal(job.workflow, 6);
  assert.equal(job.docs, '["ref"]');
  assert.equal(job.delivery, "c");
});
test("Explicit read-only and no-web requests take priority", () => {
  for (const body of [
    "只检查代码，不要写回",
    "不要修复代码",
    "不允许自动修改代码",
    "只读分析如何修复",
    "修改建议，别改代码",
    "do not edit any code",
  ])
    assert.equal(codeMode(body), "inspect");
  assert.equal(codeMode("先预览修改差异"), "preview");
  assert.equal(codeMode("修复代码中的错误"), "apply");
  assert.equal(followup("继续"), true);
  for (const body of ["不要读取网页", "禁止联网", "不要访问", "don't fetch"]) {
    const q = body + " https://example.invalid/";
    assert.equal(declinesWeb(q), true);
    assert.equal(wantsPage(q), false);
  }
  assert.equal(wantsPage("请总结网页 https://example.invalid/"), true);
});

test("recommendations filter credential components before short lists and model ranking", () => {
  for (const path of [
    "secrets.json",
    "deploy/secrets.prod.yaml",
    "service-account.json",
    "config/client_secret_dev.json",
    "appsettings.Production.json",
    "credentials/team.json",
    "local.settings.json",
    "API-Key.txt",
    "config\\Tokens\\main.ts",
  ])
    assert.equal(automaticCandidate(path), false, path);
  for (const path of [
    "src/TokenParser.cs",
    "src/SettingsView.xaml",
    "api/Secretariat.cs",
  ])
    assert.equal(automaticCandidate(path), true, path);
});
test("preview and code continuation do not silently authorize edits", () => {
  for (const s of [
    "只生成一个改动",
    "只出方案，修复这个函数",
    "仅生成一个方案",
    "请给出优化建议",
  ])
    assert.equal(codeMode(s), "preview", s);
  assert.equal(codeMode("只出方案，不要改动代码"), "inspect");
  for (const s of ["按这个方案做", "开始修改", "直接应用"])
    assert.ok(followup(s), s);
  for (const s of ["编译失败", "检查这个函数", "修复组件", "修改模块"])
    assert.ok(wantsCode(s), s);
});
test("binding picks exact names, explicit all or an unambiguous single plan", () => {
  const jobs = ["股票", "股票周报", "每日简报", "全部"].map((name) => ({
    name,
  }));
  for (const [s, n] of [
    ["请将定时任务「股票」的结果转发到本对话", 0],
    ["把股票周报绑定到这个会话", 1],
    ["把每日简报绑定到这个会话", 2],
    ["把「全部」任务绑定到本对话", 3],
  ]) {
    assert.equal(scheduleIntent(s, jobs), "bind", s);
    assert.deepEqual(bindingJobs(jobs, s), [jobs[n]], s);
  }
  const generic = "帮我把之前的定时任务绑定到这个会话里面";
  assert.equal(scheduleIntent(generic), "bind");
  assert.deepEqual(bindingJobs(jobs, generic), []);
  assert.deepEqual(bindingJobs([jobs[0]], generic), [jobs[0]]);
  assert.deepEqual(bindingJobs(jobs, "把所有定时任务都绑定到当前会话"), jobs);
  assert.deepEqual(
    bindingJobs([jobs[0]], "把定时任务「天气」绑定到当前对话"),
    [],
  );
  assert.deepEqual(
    bindingJobs([...jobs, jobs[2]], "把每日简报绑定到当前对话"),
    [],
  );
  for (const s of [
    "不要把定时任务绑定到当前会话",
    "如何把定时任务绑定到当前会话？",
    "把定时任务解绑",
    "把每日简报模板绑定到这个会话",
  ])
    assert.equal(scheduleIntent(s, jobs), null, s);
});
