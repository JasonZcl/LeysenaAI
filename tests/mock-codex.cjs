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
// Only recovery tests opt in. A retry can launch a fresh process for the same profile.
const scenarioFile = path.join(root, "mock-recovery");
const scenario = fs.existsSync(scenarioFile)
  ? fs.readFileSync(scenarioFile, "utf8")
  : "";
let threadId = "isolated-chat";
const networkError =
  "error sending request for url (https://mock.invalid/?access_token=mock-secret)";
let selectedModel = "";
const emit = (message) => console.log(JSON.stringify(message));
const notify = (method, params) => emit({ method, params });
require("node:readline")
  .createInterface({ input: process.stdin })
  .on("line", (line) => {
    const { id, method, params } = JSON.parse(line);
    const result = (data) => emit({ id, result: data });
    if (scenario) {
      fs.appendFileSync(path.join(root, "mock-methods"), `${method}\n`);
      if (scenario === `hang-${method}`) return;
      const fail = (message) => emit({ id, error: { code: -32603, message } });
      if (method === "account/read") {
        if (params.refreshToken !== false) process.exit(12);
        if (scenario === "unauthorized")
          return fail("401 Unauthorized: Bearer mock-secret");
        if (
          scenario === "routing" &&
          fs.mkdirSync(path.join(root, "mock-route"), { recursive: true })
        )
          return fail("workspace routing discovery failed");
        if (scenario === "hang") return;
        // mkdir returns a path only to the process that created the directory.
        if (
          scenario === "offline" ||
          (scenario === "transient" &&
            fs.mkdirSync(path.join(root, "mock-first-read"), {
              recursive: true,
            }))
        )
          return fail(networkError);
      }
      if (method === "turn/start" && scenario === "turn-failed")
        return fail(networkError);
    }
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
        if (scenario === "login-early") {
          fs.writeFileSync(marker, "mock");
          notify("account/login/completed", {
            loginId: "test-flow",
            success: true,
          });
          return result({ type: "chatgpt", loginId: "test-flow" });
        }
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
      case "account/rateLimits/read":
        return result({
          rateLimits: {
            primary: {
              usedPercent: 12,
              windowDurationMins: 300,
              resetsAt: Math.floor(Date.now() / 1000) + 3600,
            },
            secondary: {
              usedPercent: 2,
              windowDurationMins: 10080,
              resetsAt: Math.floor(Date.now() / 1000) + 86400,
            },
          },
          rateLimitResetCredits: { availableCount: 0 },
        });
      case "model/list":
        return result(
          params.cursor
            ? {
                data: [
                  {
                    model: "default-model",
                    displayName: "默认测试模型",
                    isDefault: true,
                    defaultReasoningEffort: "medium",
                    supportedReasoningEfforts: [
                      { reasoningEffort: "medium", description: "标准思考" },
                    ],
                    serviceTiers: [
                      { id: "default", name: "标准", description: "默认速度" },
                    ],
                    defaultServiceTier: "default",
                  },
                ],
              }
            : {
                data: [
                  { model: "unlisted", hidden: true, isDefault: true },
                  {
                    model: "model-a",
                    displayName: "可切换测试模型",
                    description: "用于验证会话独立模型选项",
                    defaultReasoningEffort: "low",
                    supportedReasoningEfforts: ["low", "high", "ultra"].map(
                      (reasoningEffort) => ({
                        reasoningEffort,
                        description:
                          reasoningEffort === "low"
                            ? "Quick responses for straightforward tasks."
                            : "Maximum reasoning with automatic task delegation and careful review of complex requests.",
                      }),
                    ),
                    serviceTiers: [
                      { id: "default", name: "标准", description: "默认速度" },
                      {
                        id: "fast",
                        name: "Fast",
                        description: "Faster responses.",
                      },
                    ],
                    additionalSpeedTiers: ["fast", "Fast"],
                    defaultServiceTier: "default",
                  },
                ],
                nextCursor: "page2",
              },
        );
      case "thread/start":
        if (
          !["default-model", "model-a"].includes(params.model) ||
          params.ephemeral !== true ||
          params.sandbox !== "read-only"
        )
          process.exit(4);
        selectedModel = params.model;
        if (scenario) threadId = `isolated-${process.pid}-${id}`;
        return result({ thread: { id: threadId } });
      case "thread/unsubscribe":
        if (params.threadId !== threadId) process.exit(13);
        return result({ status: "unsubscribed" });
      case "turn/start":
        if (scenario && params.threadId !== threadId) process.exit(11);
        if (!params.input[0].text.includes("登录草稿")) process.exit(5);
        if (params.model !== selectedModel) process.exit(6);
        if (
          selectedModel === "default-model" &&
          (params.effort !== "medium" || params.serviceTier !== "default")
        )
          process.exit(7);
        if (
          selectedModel === "model-a" &&
          (!["low", "high", "ultra"].includes(params.effort) ||
            !["default", "fast"].includes(params.serviceTier))
        )
          process.exit(8);
        if (
          params.input.at(-1)?.text?.includes("模型参数验证") &&
          (params.model !== "model-a" ||
            params.effort !== "high" ||
            params.serviceTier !== "fast")
        )
          process.exit(9);
        if (
          params.input.at(-1)?.text?.includes("默认参数验证") &&
          (params.model !== "default-model" ||
            params.effort !== "medium" ||
            params.serviceTier !== "default")
        )
          process.exit(10);
        if (scenario.startsWith("events-")) {
          const turnId = "turn-1";
          const ack = () => result({ turn: { id: turnId } });
          const status = (id = turnId, items = []) =>
            notify("turn/completed", {
              threadId,
              turn: { id, status: "completed", items },
            });
          const message = (id, phase, text) => ({
            type: "agentMessage",
            id,
            phase,
            text,
          });
          const item = (method, item) =>
            notify("item/" + method, { threadId, turnId, item });
          const delta = (itemId, delta, turn = turnId) =>
            notify("item/agentMessage/delta", {
              threadId,
              turnId: turn,
              itemId,
              delta,
            });
          const text = params.input[0].text;
          const final = message("answer", "final_answer", text);
          const failTurn = (willRetry, turn = turnId) =>
            notify("error", {
              threadId,
              turnId: turn,
              willRetry,
              error: {
                message: "mock-secret https://example.invalid/access_token",
                codexErrorInfo: "usageLimitExceeded",
              },
            });
          if (scenario === "events-final-error") {
            failTurn(false);
            return ack();
          }
          if (scenario === "events-early") {
            delta("answer", text);
            status();
            ack();
            // Terminate a broken client quickly if it discards the early events.
            return status("another-turn");
          }
          ack();
          if (scenario === "events-completed-only") {
            item("completed", final);
            return status();
          }
          if (scenario === "events-snapshot") return status(turnId, [final]);
          if (scenario === "events-late-phase") {
            item("started", message("progress", null, ""));
            delta("progress", "不完整的中间消息");
            item(
              "completed",
              message("progress", "partial_answer", "不完整的中间消息"),
            );
            return status(turnId, [final]);
          }
          if (scenario === "events-retry") {
            failTurn(false, "another-turn");
            failTurn(true);
          }
          if (scenario === "events-commentary") {
            item("started", message("progress", "commentary", ""));
            delta("progress", "临时进度");
            item("completed", message("progress", "commentary", "临时进度"));
            item("started", message("answer", "final_answer", ""));
            delta("answer", text.slice(0, 2));
            item("completed", final);
            return status(turnId, [final]);
          }
          if (scenario === "events-other-turn") {
            delta("other", "不相关的回复", "another-turn");
            status("another-turn");
          }
          delta("answer", text);
          item("completed", final);
          return status(turnId, [final]);
        }
        result({ turn: { id: "turn-1" } });
        notify("item/agentMessage/delta", {
          threadId,
          delta: scenario ? params.input[0].text : "会员通道验证成功",
        });
        return notify("turn/completed", {
          threadId,
          turn: { status: "completed" },
        });
      default:
        emit({ id, error: { message: "unexpected method" } });
    }
  });
