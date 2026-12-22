// Embedded only in the smoke build. Keep all simulated session state inside its temporary workspace.
const fs = require("node:fs");
const path = require("node:path");
const root = process.env.CODEX_HOME || "";
if (
  !root.includes("leysena-smoke-") ||
  !root.includes("MemberProfiles") ||
  process.env.OPENAI_API_KEY ||
  process.env.CODEX_API_KEY
)
  process.exit(2);
const marker = path.join(root, "mock-session");
const emit = (message) => console.log(JSON.stringify(message));
const notify = (method, params) => emit({ method, params });
require("node:readline")
  .createInterface({ input: process.stdin })
  .on("line", (line) => {
    const { id, method, params } = JSON.parse(line);
    const result = (data) => emit({ id, result: data });
    switch (method) {
      case "initialize":
        return result({});
      case "initialized":
        return;
      case "account/read":
        return result({
          account: fs.existsSync(marker)
            ? {
                type: "chatgpt",
                email: "test@example.invalid",
                planType: "plus",
              }
            : null,
        });
      case "account/login/start":
        if (params.type !== "chatgpt") process.exit(3);
        result({
          type: "chatgpt",
          authUrl: "https://auth.openai.com/leysena-smoke",
          loginId: "test-flow",
        });
        notify("account/login/completed", { loginId: "stale", success: false });
        return setTimeout(() => {
          fs.writeFileSync(marker, "mock");
          notify("account/login/completed", {
            loginId: "test-flow",
            success: true,
          });
        }, 420);
      case "model/list":
        return result(
          params.cursor
            ? { data: [{ model: "default-model", isDefault: true }] }
            : {
                data: [
                  { model: "unlisted", hidden: true, isDefault: true },
                  { model: "model-a" },
                ],
                nextCursor: "page2",
              },
        );
      case "thread/start":
        if (
          params.model !== "default-model" ||
          params.ephemeral !== true ||
          params.sandbox !== "read-only"
        )
          process.exit(4);
        return result({ thread: { id: "isolated-chat" } });
      case "turn/start":
        if (!params.input[0].text.includes("登录草稿")) process.exit(5);
        result({ turn: { id: "turn-1" } });
        notify("item/agentMessage/delta", {
          threadId: "isolated-chat",
          delta: "会员通道验证成功",
        });
        return notify("turn/completed", {
          threadId: "isolated-chat",
          turn: { status: "completed" },
        });
      default:
        emit({ id, error: { message: "unexpected method" } });
    }
  });
