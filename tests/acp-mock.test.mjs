import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, realpathSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, toNamespacedPath } from "node:path";
import { spawnSync } from "node:child_process";

const source = readFileSync(new URL("./mock-acp.cjs", import.meta.url), "utf8");
function session(directory, servers = [], requests = [], client = "qwen") {
  const cwd = mkdtempSync(join(tmpdir(), "leysena-acp-mock-"));
  const env = { ...process.env };
  delete env.OPENAI_API_KEY;
  delete env.GEMINI_API_KEY;
  try {
    return spawnSync(
      process.execPath,
      ["--input-type=commonjs", "-e", source, "--", client],
      {
        cwd,
        env,
        encoding: "utf8",
        timeout: 5000,
        input: [
          { id: 0, method: "initialize", params: { protocolVersion: 1, clientCapabilities: { session: { configOptions: { boolean: {} } } } } },
          { id: 1, method: "session/new", params: { cwd: directory(cwd), mcpServers: servers } },
          ...requests.map((request, index) => ({ id: index + 2, ...request })),
        ].map((request) => JSON.stringify({ jsonrpc: "2.0", ...request }) + "\n").join(""),
      },
    );
  } finally {
    rmdirSync(cwd);
  }
}
const replies = (result) => {
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim().split("\n").map((line) => JSON.parse(line));
};
const setOption = (configId, value, type) => ({
  method: "session/set_config_option",
  params: { sessionId: "session", configId, value, ...(type ? { type } : {}) },
});
const prompt = {
  method: "session/prompt",
  params: { sessionId: "session", prompt: [{ type: "text", text: "客户端测试 客户端参数验证" }] },
};

test("ACP smoke accepts the canonical Windows namespace form of its isolated cwd", () => {
  const result = session((cwd) => toNamespacedPath(realpathSync.native(cwd)));
  const reply = replies(result).find((item) => item.id === 1);
  assert.equal(reply.result.sessionId, "session");
  assert.equal(reply.result.configOptions[0].currentValue, "qwen-default");
});

test("ACP smoke still rejects a different working directory", () => {
  assert.equal(session((cwd) => dirname(cwd)).status, 4);
});

test("ACP smoke still rejects configured MCP servers", () => {
  assert.equal(session((cwd) => cwd, [{ name: "unexpected" }]).status, 4);
});

test("ACP config options follow the selected model and preserve permission mode", () => {
  const events = replies(session((cwd) => cwd, [], [
    setOption("model", "qwen-alt"),
    setOption("reasoning", "high"),
    setOption("fast_mode", true, "boolean"),
    setOption("model", "qwen-default"),
    setOption("reasoning", "high"),
  ]));
  const config = (id) => events.find((item) => item.id === id).result.configOptions;
  assert.deepEqual(config(1).map((option) => option.category), ["model", "mode"]);
  assert.deepEqual(config(2).map((option) => option.category), ["model", "mode", "thought_level", "speed"]);
  assert.equal(config(3).find((option) => option.category === "thought_level").currentValue, "high");
  assert.equal(config(4).find((option) => option.category === "speed").currentValue, true);
  assert.deepEqual(config(5).map((option) => option.category), ["model", "mode"]);
  assert.equal(config(5).find((option) => option.category === "mode").currentValue, "plan");
  assert.equal(events.find((item) => item.id === 6).error.code, -32602);
});

test("ACP boolean speed and thought level are applied before prompting", () => {
  const events = replies(session((cwd) => cwd, [], [
    setOption("model", "qwen-alt"),
    setOption("reasoning", "high"),
    setOption("fast_mode", true, "boolean"),
    prompt,
  ]));
  assert.equal(events.find((item) => item.id === 5).result.stopReason, "end_turn");
  assert.equal(events.find((item) => item.method === "session/update").params.update.content.text, "ACP 模拟回复");
});

test("ACP select speed preserves the provider option ID", () => {
  const events = replies(session((cwd) => cwd, [], [
    setOption("model", "kimi-alt"),
    setOption("reasoning", "high"),
    setOption("service_tier", "priority"),
    prompt,
  ], "kimi"));
  assert.equal(events.find((item) => item.id === 4).result.configOptions.find((option) => option.category === "speed").currentValue, "priority");
  assert.equal(events.find((item) => item.id === 5).result.stopReason, "end_turn");
});

test("ACP rejects unsupported values, untyped booleans, and permission changes", () => {
  const events = replies(session((cwd) => cwd, [], [
    setOption("model", "qwen-alt"),
    setOption("reasoning", "ultra"),
    setOption("fast_mode", true),
    setOption("mode", "auto"),
    setOption("fast_mode", false, "boolean"),
  ]));
  for (const id of [3, 4, 5]) assert.equal(events.find((item) => item.id === id).error.code, -32602);
  const config = events.find((item) => item.id === 6).result.configOptions;
  assert.equal(config.find((option) => option.category === "mode").currentValue, "plan");
  assert.equal(config.find((option) => option.category === "thought_level").currentValue, "low");
});
