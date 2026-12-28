// Only embedded by the desktop smoke build, in a temporary cwd.
const source = process.argv.at(-1);
const { realpathSync, existsSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
// Each ACP request starts a fresh client. Model a successful login across
// those processes, scoped to this desktop test's temporary workspace.
const desktop = join(
  require("node:os").tmpdir(),
  "leysena-smoke-" + process.ppid,
);
const loginFlag =
  source === "gemini" && existsSync(join(desktop, "workspace.lock"))
    ? join(desktop, "mock-gemini-login")
    : undefined;
if (
  !["gemini", "qwen", "kimi", "mistral"].includes(source) ||
  process.env.OPENAI_API_KEY ||
  process.env.GEMINI_API_KEY
)
  process.exit(2);
let ready = source !== "gemini" || (loginFlag && existsSync(loginFlag)),
  model = source + "-default",
  effort = "low",
  speed = false,
  booleanSupported = false;
const emit = (v) => console.log(JSON.stringify({ jsonrpc: "2.0", ...v }));
const options = () => [
  {
    id: "model",
    category: "model",
    type: "select",
    currentValue: model,
    options: [
      { value: source + "-default", name: "Default model" },
      { value: source + "-alt", name: "Advanced model" },
    ],
  },
  // An agent permission mode must never become a reasoning or speed control.
  {
    id: "mode",
    category: "mode",
    type: "select",
    currentValue: "plan",
    options: [{ value: "plan" }, { value: "auto" }],
  },
  ...(model.endsWith("-alt")
    ? [
        {
          id: "reasoning",
          category: "thought_level",
          type: "select",
          currentValue: effort,
          options: [{ value: "low" }, { value: "high" }],
        },
        booleanSupported && source === "qwen"
          ? {
              id: "fast_mode",
              category: "speed",
              type: "boolean",
              currentValue: speed,
            }
          : {
              id: "service_tier",
              category: "speed",
              type: "select",
              currentValue: speed ? "priority" : "standard",
              options: [
                { value: "standard", name: "Standard" },
                { value: "priority", name: "Priority" },
              ],
            },
      ]
    : []),
];
require("node:readline")
  .createInterface({ input: process.stdin })
  .on("line", (l) => {
    const { method, params, id } = JSON.parse(l);
    const result = (r) => emit({ id, result: r });
    switch (method) {
      case "initialize":
        booleanSupported = !!params.clientCapabilities?.session?.configOptions?.boolean;
        return result({
          protocolVersion: 1,
          authMethods: [{ id: "oauth-personal" }],
        });
      case "authenticate":
        if (params.methodId !== "oauth-personal") process.exit(3);
        if (loginFlag && !existsSync(loginFlag))
          writeFileSync(loginFlag, "", { flag: "wx" });
        ready = true;
        return result({});
      case "session/new":
        if (!ready)
          return emit({
            id,
            error: { code: -32000, message: "login required" },
          });
        // Rust canonicalize uses the Windows \\?\ prefix; Node cwd does not.
        if (
          params.mcpServers.length ||
          realpathSync.native(params.cwd) !== realpathSync.native(process.cwd())
        )
          process.exit(4);
        return result({ sessionId: "session", configOptions: options() });
      case "session/set_config_option":
        if (params.sessionId !== "session") process.exit(4);
        if (params.configId === "model" && [source + "-default", source + "-alt"].includes(params.value)) {
          model = params.value;
          effort = "low";
          speed = false;
        } else if (model.endsWith("-alt") && params.configId === "reasoning" && ["low", "high"].includes(params.value)) {
          effort = params.value;
        } else if (model.endsWith("-alt") && booleanSupported && source === "qwen" && params.configId === "fast_mode" && params.type === "boolean" && typeof params.value === "boolean") {
          speed = params.value;
        } else if (model.endsWith("-alt") && !(booleanSupported && source === "qwen") && params.configId === "service_tier" && ["standard", "priority"].includes(params.value)) {
          speed = params.value === "priority";
        } else {
          return emit({ id, error: { code: -32602, message: "unsupported option" } });
        }
        return result({ configOptions: options() });
      case "session/prompt":
        if (
          model !== source + "-alt" ||
          !params.prompt[0].text.includes("客户端测试")
        )
          process.exit(5);
        if (
          params.prompt[0].text.includes("客户端参数验证") &&
          (effort !== "high" || !speed)
        )
          process.exit(7);
        if (
          params.prompt[0].text.includes("客户端测试外部搜索") &&
          !params.prompt[0].text.includes("检索完成")
        )
          process.exit(8);
        emit({
          method: "session/update",
          params: {
            sessionId: "session",
            update: {
              sessionUpdate: "agent_message_chunk",
              content: { type: "text", text: "ACP 模拟回复" },
            },
          },
        });
        return result({ stopReason: "end_turn" });
      default:
        process.exit(6);
    }
  });
