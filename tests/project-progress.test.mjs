import test from "node:test";
import assert from "node:assert/strict";
import {
  displayProjectPath,
  elapsedTime,
  projectRefresh,
  projectStatus,
  projectStepProblem,
} from "../src/project-progress.ts";

test("project status coalesces concurrent child events and drains the last update", async () => {
  const reads = [];
  const refresh = projectRefresh(
    () => new Promise((resolve) => reads.push(resolve)),
  );
  const initial = refresh.request();
  for (let n = 0; n < 1000; n++) assert.equal(refresh.request(), initial);
  assert.equal(reads.length, 1);
  assert.equal(refresh.idle(), false);
  reads[0]();
  await Promise.resolve();
  assert.equal(reads.length, 2);
  reads[1]();
  await initial;
  assert.equal(refresh.idle(), true);
  const last = refresh.request();
  refresh.request();
  refresh.dispose();
  reads[2]();
  await last;
  await refresh.request();
  assert.equal(reads.length, 3);
});

const request = {
  phase: "waiting",
  call: 16,
  elapsedMs: 194125,
  receivedChars: 0,
  retry: false,
  paused: false,
};

test("turn time is readable across minutes, hours and clock corrections", () => {
  assert.equal(elapsedTime(-100), "0 秒");
  assert.equal(elapsedTime(59_999), "59 秒");
  assert.equal(elapsedTime(1_071_788), "17 分 51 秒");
  assert.equal(elapsedTime(3_665_000), "1 小时 1 分 5 秒");
});

test("project paths display drive and UNC paths without changing normal paths", () => {
  assert.equal(
    displayProjectPath("\\\\?\\E:\\work\\demo\\app"),
    "E:\\work\\demo\\app",
  );
  assert.equal(displayProjectPath("\\\\?\\c:\\项目"), "c:\\项目");
  for (const unc of ["UNC", "unc"]) {
    assert.equal(
      displayProjectPath("\\\\?\\" + unc + "\\server\\共享\\src"),
      "\\\\server\\共享\\src",
    );
  }
  for (const path of [
    "",
    "C:\\Users\\user",
    "\\\\server\\share",
    "/home/me/project",
    "src/AppSettings.tsx",
  ]) {
    assert.equal(displayProjectPath(path), path);
  }
});

test("waiting for a call is distinct from a completed tool step", () => {
  const status = projectStatus(request, { state: "done", tool: "read_file" });
  assert.match(status.label, /等待模型/);
  assert.deepEqual(status.metrics, [
    "第 16 次调用",
    "本次已用 3 分 14 秒",
    "已接收 0 字符",
  ]);
  assert.match(status.hint, /停止生成/);
  assert.equal(projectStatus({ ...request, elapsedMs: 29999 }).hint, undefined);
  assert.match(
    projectStatus({ ...request, elapsedMs: 30000 }).hint,
    /暂未返回/,
  );
});

test("live counts use model text only and retries stay visible while receiving", () => {
  const partial = { ...request, phase: "receiving", receivedChars: 12345 };
  const status = projectStatus(partial);
  assert.match(status.label, /接收模型回复/);
  assert.equal(status.metrics[2], "已接收 12,345 字符");
  assert.equal(status.hint, undefined);
  assert.match(
    projectStatus({ ...request, phase: "retry", retry: true }).label,
    /请求模型更正/,
  );
  assert.match(
    projectStatus({ ...partial, retry: true }).label,
    /接收格式更正/,
  );
  assert.match(
    projectStatus({ ...partial, paused: true }).label,
    /暂停后续步骤/,
  );
});

test("preparation, approval, command execution and pauses override call activity", () => {
  const processing = { ...request, phase: "processing" };
  assert.match(projectStatus({ ...processing, call: 0 }).label, /准备项目/);
  assert.match(projectStatus(processing).label, /处理模型回复/);
  const command = { tool: "run_command", state: "running" };
  const paused = { ...processing, paused: true };
  assert.match(projectStatus(processing, command).label, /执行命令/);
  assert.match(projectStatus(paused, command).label, /命令仍在运行/);
  assert.match(
    projectStatus(paused, { ...command, state: "waiting" }).label,
    /等待你批准/,
  );
  assert.match(
    projectStatus(paused, { ...command, state: "approved" }).label,
    /等待继续/,
  );
  assert.equal(projectStatus(processing, command).metrics, undefined);
  assert.equal(projectStatus(paused).hint, undefined);
});

test("collapsed failures show one reason and never dump command output", () => {
  assert.equal(projectStepProblem({ error: "文件已修改\n详情" }), "文件已修改");
  assert.equal(
    projectStepProblem({ exit_code: 13, output: "log" }),
    "命令退出码 13",
  );
  assert.match(projectStepProblem({ timed_out: true, exit_code: 1 }), /超时/);
  for (const output of [
    null,
    { error: '{"internal":true}' },
    { output: "log only" },
  ]) {
    assert.equal(projectStepProblem(output), "展开查看失败原因");
  }
});

test("quiet streams show actual inactivity without confusing pauses or active tools", () => {
  const reading = {
    ...request,
    phase: "receiving",
    receivedChars: 1000,
    elapsedMs: 122000,
    idleMs: 73000,
  };
  assert.match(projectStatus(reading).hint, /1 分 13 秒/);
  assert.equal(projectStatus({ ...reading, idleMs: 29999 }).hint, undefined);
  assert.equal(projectStatus({ ...reading, paused: true }).hint, undefined);
  assert.equal(
    projectStatus(reading, { tool: "browser", state: "waiting" }).hint,
    undefined,
  );
  assert.match(
    projectStatus({ ...reading, idleMs: 20, repeatedReads: true }).hint,
    /相同结果/,
  );
});
