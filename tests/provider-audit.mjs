// Replays protocol fixtures through the real Rust adapters. No vendor calls,
// real credentials, saved profiles, or live user workspace are required.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { allConnections } from "../src/compatibility.ts";
import { providers } from "../src/providers.ts";

import {
  initialImage,
  plannedSearchRestriction,
  nativeCompute,
  toolVendor,
  toolRestriction,
} from "../src/tool-services.ts";
import directory from "../src-tauri/tool-providers.json" with { type: "json" };

const png = "iVBORw0KGgo="; // only the PNG signature, enough to test dispatch
const tests = new Map();
const scheduleProfiles = allConnections().map(({ name, login, profile }) => ({
  id: login === "chatgpt" ? "login-chatgpt" : name.replaceAll("/", "-"),
  url: profile.url || "https://custom.invalid/v1",
  protocol: profile.protocol,
  model: "base",
  member: profile.member,
}));
let plans;
// Exercise alternate base URLs and protocol choices separately from the
// presets. These examples never become saved connections.
const routes = [
  ...providers,
  {
    id: "qwen-space",
    url: "https://fixture.cn-beijing.maas.aliyuncs.com/compatible-mode/v1",
    protocol: "chat",
  },
  { id: "grok-alt", url: "https://api.grok.com/v1", protocol: "chat" },
  { id: "deepseek-flash", url: "https://api.deepseek.com", protocol: "chat" },
  ...Object.entries(directory.endpoints).flatMap(([vendor, bases]) =>
    bases
      .slice(1)
      .filter((url) => url !== "https://api.grok.com/v1")
      .map((url, i) => ({
        id: vendor + "-alias-" + i,
        url,
        protocol: providers.find((p) => p.id === vendor).protocol,
      })),
  ),
  ...directory.qwenRegions.slice(1).map((region, i) => ({
    id: "qwen-space-" + i,
    url: "https://fixture." + region + ".maas.aliyuncs.com/compatible-mode/v1",
    protocol: "chat",
  })),
  ...["gemini", "claude", "responses"].map((protocol) => ({
    id: "custom-" + protocol,
    protocol,
  })),
];
const groups = routes.map(({ id, url, protocol }) => {
  const cases = [];
  const service = {
    id,
    url: url || "https://custom.invalid/v1",
    protocol,
    model: "probe",
  };
  const vendor = toolVendor(service.url) || id;
  function add(type, tool, images, override, query) {
    const tag = id + "-" + type;
    const model =
      override ||
      (tool === "image" ? initialImage(service, !!images) : undefined);
    cases.push({ tag, tool, images, model, query });
    tests.set(tag, {
      id,
      vendor,
      protocol,
      type,
      tool,
      images,
      service: { ...service, model: model || service.model },
      requests: [],
    });
  }
  add("list", "catalog");
  add("sse", "text", 1);
  add("json", "text");
  add("cut", "text");
  add("search", "search");
  add("plain", "search");
  add("compute", "compute");
  add("auto", "auto");
  add("draw", "image");
  add("edit", "image", 1);
  if (id === "openai") {
    add("citation-only", "compute");
    add("compute-only", "search");
    add("unfinished", "compute");
    add("failed", "compute");
    add("failed-status", "search");
    add("failed-auto", "auto");
    add("tool-output-error", "compute");
    add("filtered", "search");
    add("busy", "search");
    add("with-source", "search");
    add("auto-both", "auto");
    add("foreign-file", "search");
    add("error-status", "search");
    add("rejected-image", "image");
  }
  if (id === "claude") {
    add("tool-error", "search");
    add("missing-result", "auto");
    add("nested-error", "search");
  }
  if (id === "gemini") {
    add("failed-code", "compute");
    add("unexecuted", "auto");
    add("filtered-image", "image");
  }
  if (id === "minimax") {
    add("gateway-timeout", "image");
    add("broken-json", "image");
  }
  if (id === "siliconflow") {
    add("multi", "image", 3);
    add("over-limit", "image", 4);
  }
  if (id === "grok") {
    add("multi", "image", 4);
    add("over-limit", "image", 5);
  }
  if (id === "tencent") {
    for (const [version, model] of [
      ["3", "hy-image-v3"],
      ["preview", "hy-image-v3.5-preview"],
    ]) {
      add("draw-" + version, "image", 0, model);
      add("edit-" + version, "image", 3, model);
    }
    add("over-limit", "image", 4, "hy-image-v3");
    add("unsafe-result", "image");
  }
  if (id === "qwen") {
    add("omni", "compute", 0, "qwen3.8-omni-flash");
    add("omni-auto", "auto", 0, "qwen3.8-omni-flash");
  }
  if (id === "kimi") {
    add("over-query", "search", 0, undefined, "字".repeat(241));
    add("edited-query", "search", 1, undefined, "  新检索词  ");
  }
  if (id === "mistral") {
    add("missing-time", "compute");
    add("bad-id", "image");
    add("failed-draw", "image");
  }
  if (id === "glm") add("no-results", "search");
  if (["tencent", "bytedance", "qwen"].includes(id)) {
    add("count-only", "search");
    add("not-called", "search");
  }
  if (id === "openai") add("rejected-source", "search");
  // These checks use the original HTTPS URL. The tool adapter switches
  // protocols, while a bound model catalog is specific to its source protocol.
  if (["qwen", "grok", "deepseek"].includes(id))
    add("control", "validate-responses");
  return {
    id,
    protocol,
    url: url || "https://custom.invalid/v1",
    model:
      id === "deepseek"
        ? "deepseek-v4-pro"
        : id === "deepseek-flash"
          ? id
          : "probe",
    cases,
  };
});

const chat = {
  choices: [{ message: { content: "正文" }, finish_reason: "stop" }],
};
const answer = {
  type: "message",
  role: "assistant",
  status: "completed",
  content: [{ type: "output_text", text: "正文" }],
};
const code = {
  type: "code_interpreter_call",
  status: "completed",
  container_id: "box",
};
const search = { type: "web_search_call", status: "completed" };
const outputs = (...items) => ({
  status: "completed",
  output: [...items, answer],
});
const candidate = (part) => ({
  candidates: [
    { finishReason: "STOP", content: { parts: [part, { text: "正文" }] } },
  ],
});
const claude = (part) => ({
  content: [part, { type: "text", text: "正文" }],
  stop_reason: "end_turn",
});
const frames = {
  chat: [
    { choices: [{ delta: { content: "正文" }, finish_reason: "stop" }] },
    { choices: [], usage: { prompt_tokens: 7, completion_tokens: 2 } },
    "[DONE]",
  ],
  responses: [
    {
      type: "response.output_text.delta",
      output_index: 0,
      content_index: 0,
      delta: "正文",
    },
    {
      type: "response.completed",
      response: { ...outputs(), usage: { input_tokens: 7, output_tokens: 2 } },
    },
  ],
  gemini: [
    {
      ...candidate({ text: "思考", thought: true }),
      usageMetadata: { promptTokenCount: 7, candidatesTokenCount: 2 },
    },
  ],
  claude: [
    { type: "message_start", message: { usage: { input_tokens: 7 } } },
    {
      type: "content_block_delta",
      delta: { type: "text_delta", text: "正文" },
    },
    {
      type: "message_delta",
      delta: { stop_reason: "end_turn" },
      usage: { output_tokens: 2 },
    },
    { type: "message_stop" },
  ],
};
function fixture({ id, vendor, protocol, type, tool }, path) {
  switch (type) {
    case "list":
      return protocol === "gemini"
        ? { models: [{ name: "models/probe" }] }
        : { data: [{ id: "probe" }, { id: "disabled", active: false }] };
    case "sse":
      return frames[protocol];
    case "cut":
      return [
        {
          chat: { choices: [{ delta: { content: "正文" } }] },
          claude: frames.claude[1],
          gemini: { candidates: [{ content: { parts: [{ text: "正文" }] } }] },
          responses: frames.responses[0],
        }[protocol],
      ];
    case "citation-only":
      return outputs({
        type: "message",
        content: [
          {
            type: "output_text",
            text: "引用",
            annotations: [
              { type: "url_citation", url: "https://example.org/" },
            ],
          },
        ],
      });
    case "compute-only":
      return outputs(code);
    case "unfinished":
      return outputs({ ...code, status: "in_progress" });
    case "failed":
      return outputs({ ...code, status: "failed" });
    case "failed-status":
      return { ...outputs(search), status: "failed" };
    case "error-status":
      return { ...outputs(search), status: "error" };
    case "rejected-image":
      return { status: "failed", data: [{ b64_json: png }] };
    case "filtered-image":
      return {
        candidates: [
          {
            ...candidate({ inlineData: { mimeType: "image/png", data: png } })
              .candidates[0],
            finishReason: "SAFETY",
          },
        ],
      };
    case "missing-result":
      return claude({ type: "server_tool_use", name: "web_search", id: "s1" });
    case "nested-error":
      return claude({
        type: "web_search_tool_result",
        content: [
          {
            type: "web_search_result",
            url: "https://example.org/rejected",
            is_error: true,
          },
        ],
      });
    case "unexecuted":
      return candidate({ executableCode: { language: "PYTHON", code: "1+1" } });
    case "auto-both":
    case "foreign-file": {
      const message = {
        ...answer,
        content: [
          {
            ...answer.content[0],
            annotations: [
              {
                type: "container_file_citation",
                container_id: "box",
                file_id: "file-id",
                filename: "report.csv",
              },
            ],
          },
        ],
      };
      return {
        status: "completed",
        output:
          type === "auto-both" ? [search, code, message] : [search, message],
      };
    }
    case "busy":
      return { ...outputs(search), status: "in_progress" };
    case "failed-auto":
      return outputs(search, { ...code, status: "failed" });
    case "filtered":
      return {
        ...outputs(search),
        choices: [{ finish_reason: "content_filter" }],
      };
    case "tool-output-error":
      return outputs({
        ...code,
        outputs: [{ type: "error", message: "timeout" }],
      });
    case "with-source":
      return outputs({
        ...search,
        action: { sources: [{ url: "https://example.org/confirmed" }] },
      });
    case "unsafe-result":
      return {
        choices: [
          {
            delta: {
              assembled_history: [
                { image: { url: "data:image/png;base64," + png } },
              ],
            },
          },
        ],
      };
    case "missing-time":
      return {
        outputs: [
          { type: "tool.execution", name: "code_interpreter" },
          { type: "message.output", content: "正文" },
        ],
      };
    case "tool-error":
      return claude({
        type: "web_search_tool_result",
        content: {
          type: "web_search_tool_result_error",
          error_code: "max_uses_exceeded",
        },
      });
    case "failed-code":
      return candidate({
        codeExecutionResult: { outcome: "OUTCOME_FAILED", output: "exception" },
      });
    case "rejected-source":
      return {
        ...chat,
        search_results: [
          { url: "https://example.org/rejected", status: "failed" },
        ],
      };
    case "count-only":
    case "not-called": {
      const count = type === "count-only" ? 1 : 0;
      const usage =
        id === "qwen"
          ? { x_tools: { search: { count } } }
          : {
              tool_usage: {
                [id === "tencent" ? "web_search_call" : "web_search"]: count,
              },
            };
      return { ...chat, usage };
    }
    case "no-results":
      return { ...chat, web_search: [] };
    case "json":
    case "plain":
    case "auto":
      if (path.endsWith("/responses")) return outputs();
      if (protocol === "gemini") return candidate({ text: "" });
      if (protocol === "claude") return claude({ type: "text", text: "" });
      if (path.endsWith("/conversations"))
        return { outputs: [{ type: "message.output", content: "正文" }] };
      return chat;
  }
  if (tool === "image" && id === "mistral") {
    return {
      outputs: [
        {
          type: "tool.execution",
          name: "image_generation",
          completed_at: type === "failed-draw" ? null : "2026-12-28T00:00:00Z",
        },
        {
          type: "message.output",
          content: [
            {
              type: "tool_file",
              tool: "image_generation",
              file_id: type === "bad-id" ? "../escape" : "img-001",
              file_type: "png",
            },
          ],
        },
      ],
    };
  }
  if (tool === "image" && id === "tencent") {
    const url = "data:image/png;base64," + png;
    return path.endsWith("/v3-generation")
      ? { data: [{ url }] }
      : { choices: [{ delta: { image: { url } }, finish_reason: "stop" }] };
  }
  if (tool === "image" && id === "siliconflow")
    return { images: [{ url: "data:image/png;base64," + png }] };
  if (tool === "image")
    return protocol === "gemini"
      ? candidate({ inlineData: { mimeType: "image/png", data: png } })
      : { data: [{ b64_json: png }] };
  const computing = tool === "compute";
  if (path.endsWith("/responses")) return outputs(computing ? code : search);
  if (protocol === "gemini")
    return computing
      ? candidate({
          codeExecutionResult: { outcome: "OUTCOME_OK", output: "2" },
        })
      : {
          candidates: [
            {
              ...candidate({ text: "" }).candidates[0],
              groundingMetadata: {
                groundingChunks: [{ web: { uri: "https://example.org/" } }],
              },
            },
          ],
        };
  if (protocol === "claude")
    return claude(
      computing
        ? {
            type: "bash_code_execution_tool_result",
            content: { type: "bash_code_execution_result", return_code: 0 },
          }
        : {
            type: "web_search_tool_result",
            content: [
              { type: "web_search_result", url: "https://example.org/" },
            ],
          },
    );
  if (path.endsWith("/tools/search_pro"))
    return {
      search_results: [
        {
          title: "正文",
          chunks: [{ text: "片段" }],
          url: "https://example.org/",
        },
      ],
    };
  if (vendor === "glm")
    return {
      ...chat,
      web_search: [{ title: "GLM", link: "https://example.org/glm" }],
    };
  if (vendor === "qwen")
    return {
      ...chat,
      search_info: {
        search_results: [{ title: "Qwen", url: "https://example.org/qwen" }],
      },
    };
  if (vendor === "tencent")
    return {
      choices: [
        {
          message: {
            content: "正文",
            search_results: [{ url: "https://example.org/tencent" }],
          },
          finish_reason: "stop",
        },
      ],
    };
  if (id === "mistral")
    return {
      outputs: [
        {
          type: "tool.execution",
          name: computing ? "code_interpreter" : "web_search",
          completed_at: "2026-12-28T00:00:00Z",
        },
        {
          type: "message.output",
          content: computing
            ? [
                { type: "text", text: "正文" },
                {
                  type: "tool_file",
                  tool: "code_interpreter",
                  file_name: "report",
                  file_type: "csv",
                  file_id: "file-id",
                },
              ]
            : "正文",
        },
      ],
    };
  return {
    ...chat,
    choices: [
      {
        ...chat.choices[0],
        message: {
          content: "正文",
          annotations: [{ type: "url_citation", url: "https://example.org/" }],
        },
      },
    ],
  };
}

// This endpoint never forwards traffic. Even a new preset gets a local fixture.
const server = createServer(async (req, res) => {
  try {
    const test = tests.get(req.headers["x-ley-probe"]);
    assert.ok(test);
    const url = new URL(req.url);
    const chunks = [];
    for await (const piece of req) chunks.push(piece);
    const raw = Buffer.concat(chunks).toString();
    const body = raw.startsWith("{") ? JSON.parse(raw) : {};
    test.requests.push({
      raw,
      body,
      headers: req.headers,
      path: url.pathname,
      method: req.method,
    });
    if (
      test.id === "mistral" &&
      req.method === "GET" &&
      test.tool === "image"
    ) {
      res.writeHead(200, { "Content-Type": "image/png" });
      return res.end(Buffer.from(png, "base64"));
    }
    if (["gateway-timeout", "broken-json"].includes(test.type)) {
      res.writeHead(test.type === "gateway-timeout" ? 504 : 200, {
        "Content-Type": "application/json",
      });
      return res.end("[");
    }
    const data = fixture(test, url.pathname);
    if (Array.isArray(data)) {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      for (const v of data)
        res.write(
          "data: " +
            (typeof v === "string" ? v : JSON.stringify(v)) +
            "\r\n\r\n",
        );
      res.end();
    } else {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(data));
    }
  } catch (err) {
    console.error(err);
    res.writeHead(500);
    res.end();
  }
});

async function run() {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const rust = spawn(
      process.execPath,
      [
        "scripts/native.mjs",
        "cargo",
        "test",
        "--locked",
        "--manifest-path",
        "src-tauri/Cargo.toml",
        "checks::provider_audit::wire",
        "--",
        "--exact",
        "--ignored",
        "--nocapture",
      ],
      {
        cwd: fileURLToPath(new URL("../", import.meta.url)),
        env: {
          ...process.env,
          LEYSENA_AUDIT_PORT: String(server.address().port),
          LEYSENA_AUDIT_CASES: JSON.stringify(groups),
          LEYSENA_AUDIT_PROFILES: JSON.stringify(scheduleProfiles),
        },
        stdio: ["ignore", "pipe", "inherit"],
        windowsHide: true,
      },
    );
    let output = "";
    rust.stdout.setEncoding("utf8").on("data", (s) => {
      output += s;
    });
    const [status] = await once(rust, "close");
    assert.equal(status, 0, output);
    plans = JSON.parse(output.match(/LEY_PLANS (\[[^\r\n]+\])/)[1]);
    const planned = new Set();
    for (const { id } of scheduleProfiles)
      for (const service of ["", ...scheduleProfiles.map((p) => p.id)])
        planned.add(JSON.stringify([id, service]));
    assert.equal(plans.length, planned.size);
    for (const row of plans) {
      const main = scheduleProfiles.find((p) => p.id === row.id);
      const target = row.service
        ? scheduleProfiles.find((p) => p.id === row.service)
        : main;
      const tag = JSON.stringify([row.id, row.service]);
      assert.ok(planned.delete(tag), tag);
      const rejected = row.service
        ? !!plannedSearchRestriction(main, target, { service: row.service }, {})
        : main.protocol === "acp";
      assert.equal(!!row.error, rejected, tag + " frontend vs database");
      if (main.protocol === "acp" || target.protocol === "acp")
        assert.match(row.error, /官方客户端/);
      else if (target.member && main !== target)
        assert.match(row.error, /会员/);
      else assert.equal(row.error, null, tag);
    }
    assert.equal(planned.size, 0);
    for (const row of output.matchAll(/LEY_PROBE ([^\r\n]+)/g)) {
      const result = JSON.parse(row[1]);
      const test = tests.get(result.tag);
      assert.ok(test && !test.result, result.tag);
      test.result = result;
    }
  } finally {
    server.close();
  }
}
function tools({ path, body }) {
  if (path.endsWith("/tools/search_pro")) return "search_pro";
  if (body.enable_search) return "enable_search";
  if (body.web_search_options) return "web_search_options";
  return (
    (body.tools || []).map((t) => t.type || Object.keys(t)[0]).join("+") || "-"
  );
}
const summary = [];
const anomalies = [];
const controlConflicts = [];
const unexpectedAttachments = [];
function denial(test) {
  const { vendor, protocol, tool, type, service } = test;
  if (type === "over-limit") return /最多/;
  if (type === "over-query") return /240/;
  if (type.startsWith("omni")) return /云端计算/;
  if (tool === "image") {
    if (["deepseek", "kimi", "claude"].includes(vendor)) return /绘图接口/;
    if (["glm", "mistral"].includes(vendor) && type === "edit") return /文生图/;
  }
  if (["compute", "auto"].includes(tool)) {
    const native =
      protocol !== "chat" ||
      ["qwen", "grok", "openai", "mistral"].includes(vendor);
    assert.equal(nativeCompute(service), native, test.id);
    if (!native) return /云端(代码|计算)/;
  }
}
function validateTool(test, req) {
  const { tool, vendor, images, protocol, type, result, service } = test;
  const { body, path, raw } = req;
  const tag = test.id + "-" + type;
  if (tool === "image") {
    assert.ok(
      !raw.includes("earlier-marker") && !raw.includes("system-marker"),
      tag,
    );
    assert.ok(raw.includes("审查本轮"), tag);
    if (images)
      assert.ok(raw.includes(png) || raw.includes('name="image[]"'), tag);
    if (vendor === "mistral") {
      assert.ok(path.endsWith("/conversations"), tag);
      assert.equal(body.store, false, tag);
      assert.equal(body.stream, false, tag);
      assert.equal(body.inputs, "审查本轮", tag);
      assert.deepEqual(body.tools, [{ type: "image_generation" }], tag);
    } else if (vendor === "siliconflow") {
      assert.ok(path.endsWith("/images/generations"), tag);
      if (images) {
        assert.deepEqual(
          body.images,
          Array(images).fill({ url: "data:image/png;base64," + png }),
          tag,
        );
        for (const field of ["image", "image2", "image3", "image_size"])
          assert.ok(!(field in body), tag);
      } else assert.equal(body.image_size, "1328x1328", tag);
    } else if (vendor === "tencent") {
      const version = service.model;
      const suffix = {
        "hy-image-v3": "v3-generation",
        "hy-image-v3.5": "generation",
        "hy-image-v3.5-preview": "v35-generation",
      }[version];
      assert.equal(path, "/v1/wand/hunyuan-image/" + suffix, tag);
      if (version === "hy-image-v3") {
        assert.equal(body.prompt, "审查本轮", tag);
        assert.equal(body.images?.length || 0, images || 0, tag);
      } else {
        assert.equal(body.messages[0].content.length, (images || 0) + 1, tag);
        if (images)
          assert.equal(
            body.messages[0].content[1].image_url.url,
            "data:image/png;base64," + png,
            tag,
          );
        assert.equal(
          body.task_type,
          version === "hy-image-v3.5"
            ? images
              ? "image2image"
              : "text2image"
            : undefined,
          tag,
        );
      }
    } else if (vendor === "grok" && images) {
      assert.ok(path.endsWith("/images/edits"), tag);
      if (images === 1)
        assert.equal(body.image.url, "data:image/png;base64," + png, tag);
      else assert.equal(body.images.length, images, tag);
    } else if (vendor === "qwen") {
      assert.ok(path.endsWith("/images/generations"), tag);
      if (images) assert.equal(body.image, "data:image/png;base64," + png, tag);
    } else if (vendor === "minimax") {
      assert.ok(
        path.endsWith(images ? "/images/edits" : "/images/generations"),
        tag,
      );
      if (images)
        assert.equal(
          body.images[0].image_url,
          "data:image/png;base64," + png,
          tag,
        );
    } else if (protocol === "gemini") {
      assert.ok(path.endsWith(":generateContent"), tag);
      assert.equal(body.contents.length, 1, tag);
      assert.deepEqual(
        body.generationConfig.responseModalities,
        ["TEXT", "IMAGE"],
        tag,
      );
    }
    return;
  }
  if (vendor === "kimi") {
    assert.ok(path.endsWith("/tools/search_pro"), tag);
    assert.deepEqual(
      body,
      {
        text_query: type === "edited-query" ? "新检索词" : "审查本轮",
        limit: 5,
        timeout_seconds: 30,
      },
      tag,
    );
    assert.ok(
      result.body.includes("片段") &&
        result.body.includes("https://example.org/"),
      tag,
    );
    return;
  }
  assert.ok(!body.stream, tag);
  assert.ok(raw.includes("file-marker") && raw.includes("earlier-marker"), tag);
  const kinds = tools(req);
  if (tool === "auto") {
    assert.match(kinds, /web_search|google_search/, tag);
    assert.match(kinds, /code_execution|code_interpreter/, tag);
    if (type === "auto-both") {
      assert.doesNotMatch(result.body, /未收到工具执行记录/, tag);
      assert.equal(result.downloads, 1, tag);
    } else assert.match(result.body, /未收到工具执行记录/, tag);
  }
  if (type === "foreign-file") assert.equal(result.downloads, 0, tag);
  if (tool === "compute")
    assert.match(kinds, /code_execution|code_interpreter/, tag);
  if (vendor === "qwen" && tool === "search") {
    assert.equal(body.search_options.forced_search, true, tag);
    assert.equal(body.include_tool_usage, true, tag);
  }
  if (
    ["deepseek", "minimax", "grok"].includes(vendor) ||
    (vendor === "qwen" && tool !== "search")
  ) {
    assert.ok(path.endsWith("/responses"), tag);
    if (tool === "search") assert.match(kinds, /web_search/, tag);
    if (vendor === "deepseek")
      assert.doesNotMatch(kinds, /code_interpreter/, tag);
  }
  if (vendor === "mistral") {
    assert.ok(path.endsWith("/conversations"), tag);
    assert.ok(body.instructions.includes("system-marker"), tag);
    assert.equal(body.stream, false, tag);
    assert.equal(body.store, false, tag);
    if (tool === "compute") assert.equal(result.downloads, 1, tag);
    assert.deepEqual(
      body.inputs.map((m) => m.role),
      ["user", "assistant", "user"],
      tag,
    );
  }
  if (type === "with-source")
    assert.match(result.body, /https:\/\/example.org\/confirmed/, tag);
}
function check() {
  for (const [tag, { type, id, tool, protocol, requests, result }] of tests) {
    assert.ok(result, "missing " + tag);
    const req = requests[0];
    if (id === "mistral" && type === "draw") {
      assert.equal(requests.length, 2, tag);
      const download = requests[1];
      assert.equal(download.method, "GET");
      assert.equal(download.path, "/v1/files/img-001/content");
      assert.equal(download.headers.authorization, "Bearer synthetic");
    } else assert.ok(requests.length <= 1, tag);
    summary.push({
      tag,
      tool,
      path: req?.path ?? "",
      requests: requests.length,
      tools: req ? tools(req) : "",
      file: req?.raw.includes("file-marker") ?? false,
      history: req?.raw.includes("earlier-marker") ?? false,
      fields: Object.keys(req?.body ?? {}),
      model: req?.body.model,
      multipart: req?.headers["content-type"]?.includes("multipart") ?? false,
      error: result.error,
    });
    if (req) {
      const h = req.headers;
      if (["ollama", "lmstudio"].includes(id))
        assert.equal(h.authorization, undefined, tag);
      else if (protocol === "claude") {
        assert.equal(h["x-api-key"], "synthetic", tag);
        assert.equal(h["anthropic-version"], "2023-06-01", tag);
      } else if (protocol === "gemini")
        assert.equal(h["x-goog-api-key"], "synthetic", tag);
      else assert.equal(h.authorization, "Bearer synthetic", tag);
    }
    if (type === "control") {
      assert.equal(req, undefined, tag);
      if (result.error) controlConflicts.push(tag);
    } else if (["list", "json", "sse", "cut"].includes(type)) {
      assert.ok(req, tag);
      if (type === "list") {
        assert.equal(req.method, "GET", tag);
        assert.ok(req.path.endsWith("/models"), tag);
        assert.equal(result.body, "probe", tag);
        continue;
      }
      assert.equal(req.method, "POST", tag);
      const paths = {
        chat: "/chat/completions",
        responses: "/responses",
        claude: "/messages",
        gemini: "/models/probe:streamGenerateContent",
      };
      assert.ok(req.path.endsWith(paths[protocol]), tag);
      for (const token of [
        "earlier-marker",
        "system-marker",
        "file-marker",
        "审查本轮",
      ])
        assert.ok(req.raw.includes(token), tag + " " + token);
      if (type === "cut") {
        assert.ok(result.error && !result.complete, tag);
        assert.equal(result.body, "正文", tag);
        continue;
      }
      assert.equal(result.error, null, tag);
      assert.equal(result.body, "正文", tag);
      assert.equal(result.stream, "正文", tag);
      assert.ok(result.complete, tag);
      if (type === "sse") {
        assert.ok(req.raw.includes(png), tag);
        const kind = {
          chat: "image_url",
          responses: "input_image",
          gemini: "inlineData",
          claude: "source",
        }[protocol];
        assert.ok(req.raw.includes('"' + kind + '"'), tag);
        if (protocol === "chat")
          assert.equal(req.body.stream_options?.include_usage, true, tag);
        assert.deepEqual([result.input, result.output], [7, 2], tag);
      }
    } else if (
      [
        "plain",
        "citation-only",
        "compute-only",
        "unfinished",
        "failed",
        "tool-error",
        "failed-code",
        "no-results",
        "not-called",
        "rejected-source",
        "failed-status",
        "error-status",
        "rejected-image",
        "filtered-image",
        "missing-result",
        "nested-error",
        "unexecuted",
        "gateway-timeout",
        "broken-json",
        "filtered",
        "busy",
        "failed-auto",
        "missing-time",
        "tool-output-error",
        "unsafe-result",
        "bad-id",
        "failed-draw",
      ].includes(type)
    ) {
      assert.ok(req, tag);
      if (!result.error) anomalies.push(tag);
      if (["gateway-timeout", "broken-json"].includes(type))
        assert.match(result.error, /可能仍在执行并计费/, tag);
      if (tool !== "image") assert.ok(result.body.includes("正文"), tag);
      assert.equal(result.pictures, 0, tag);
      assert.equal(result.downloads, 0, tag);
      assert.ok(!result.body.includes("https://example.org/rejected"), tag);
    } else if (denial(tests.get(tag))) {
      const test = tests.get(tag);
      assert.ok(!req, tag + " must not start a request");
      assert.match(result.error, denial(test), tag);
      if (!["over-limit", "over-query", "edit"].includes(type))
        assert.ok(toolRestriction(test.service, tool), tag);
    } else {
      const test = tests.get(tag);
      assert.ok(req, tag + " missing request " + result.error);
      assert.equal(toolRestriction(test.service, tool), "", tag);
      assert.equal(result.error, null, tag + " " + (result.error || ""));
      validateTool(test, req);
      if (tool === "image") {
        assert.equal(result.pictures, 1, tag);
        if (req.raw.includes("file-marker")) unexpectedAttachments.push(tag);
        if (type === "edit" || type === "multi")
          assert.ok(
            req.raw.includes(png) || req.raw.includes('name="image[]"'),
            tag,
          );
      } else assert.ok(result.body.includes("正文"), tag);
    }
  }
}
await run();
check();
const invalidPlan = plans.find(
  (row) =>
    row.service === "login-chatgpt" && row.id !== row.service && !row.error,
);
if (process.argv.includes("--json"))
  console.log(
    JSON.stringify(
      { summary, anomalies, controlConflicts, unexpectedAttachments, plans },
      null,
      2,
    ),
  );
else {
  const byTag = new Map(summary.map((r) => [r.tag, r]));
  console.table(
    routes.map(({ id }) => {
      const get = (k) => byTag.get(id + "-" + k);
      return {
        id,
        search: get("search").tools,
        compute: get("compute").tools || "blocked",
        auto: get("auto").tools,
        draw: get("draw").path,
        edit: get("edit").path || "blocked",
      };
    }),
  );
  console.log(
    tests.size +
      " local cases, " +
      summary.reduce((n, r) => n + r.requests, 0) +
      " intercepted requests. Vendor support is not inferred.",
  );
  console.log("Accepted without matching successful tool evidence:", anomalies);
  console.log("Text files included in image requests:", unexpectedAttachments);
  console.log(
    plans.length,
    "in-memory schedule saves,",
    plans.filter((row) => row.error).length,
    "blocked.",
  );
  if (invalidPlan)
    console.log(
      "Member account allowed as an external search service at save time.",
    );
  console.log(
    "Chat controls rejected after switching to Responses:",
    controlConflicts,
  );
}
if (
  (anomalies.length ||
    controlConflicts.length ||
    unexpectedAttachments.length ||
    invalidPlan) &&
  process.argv.includes("--strict")
)
  process.exitCode = 1;
