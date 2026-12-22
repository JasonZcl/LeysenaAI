// Only embedded by the desktop smoke build, in a temporary cwd.
const source = process.argv.at(-1);
if (
  !["gemini", "qwen", "kimi", "mistral"].includes(source) ||
  process.env.OPENAI_API_KEY ||
  process.env.GEMINI_API_KEY
)
  process.exit(2);
let ready = source !== "gemini",
  model = source + "-default";
const emit = (v) => console.log(JSON.stringify({ jsonrpc: "2.0", ...v }));
const options = () => [
  {
    id: "model",
    category: "model",
    type: "select",
    currentValue: model,
    options: [{ value: source + "-default" }, { value: source + "-alt" }],
  },
];
require("node:readline")
  .createInterface({ input: process.stdin })
  .on("line", (l) => {
    const { method, params, id } = JSON.parse(l);
    const result = (r) => emit({ id, result: r });
    switch (method) {
      case "initialize":
        return result({
          protocolVersion: 1,
          authMethods: [{ id: "oauth-personal" }],
        });
      case "authenticate":
        if (params.methodId !== "oauth-personal") process.exit(3);
        ready = true;
        return result({});
      case "session/new":
        if (!ready)
          return emit({
            id,
            error: { code: -32000, message: "login required" },
          });
        if (params.mcpServers.length || params.cwd !== process.cwd())
          process.exit(4);
        return result({ sessionId: "session", configOptions: options() });
      case "session/set_config_option":
        model = params.value;
        return result({ configOptions: options() });
      case "session/prompt":
        if (
          model !== source + "-alt" ||
          !params.prompt[0].text.includes("客户端测试")
        )
          process.exit(5);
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
