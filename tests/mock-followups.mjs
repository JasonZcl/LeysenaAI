// Synchronous barriers make it possible to exercise the real WebView, SQLite
// transaction and asynchronous runner without relying on a provider's speed.
const waiting = new Map();
const counts = new Map();
function reply(res, content) {
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  res.end(
    "data: " +
      JSON.stringify({
        choices: [{ delta: { content }, finish_reason: "stop" }],
        usage: { prompt_tokens: 8, completion_tokens: 5 },
      }) +
      "\n\ndata: [DONE]\n\n",
  );
}
export function followupProbe(name, res) {
  const [command, key] = name.split("/");
  const active = waiting.get(key);
  if (command === "release" && active) {
    waiting.delete(key);
    reply(active, "已完成 " + key);
  }
  const once = ["A", "B", "C"].every((k) => counts.get(k) === 1);
  res.writeHead(
    (command === "ordered" ? once && !counts.has("X") : active) ? 200 : 409,
  );
  res.end();
}
export function mockFollowups(data, res) {
  const latest = data.messages.at(-1).content;
  const before = data.messages.slice(1, -1).map((m) => m.content);
  counts.set(latest, 1 + (counts.get(latest) || 0));
  if (["A", "D", "E", "F", "H", "Q"].includes(latest)) {
    waiting.set(latest, res);
    res.on("close", () => {
      if (waiting.get(latest) === res) waiting.delete(latest);
    });
    return;
  }
  if (latest === "B" && before.join("|") === "A|已完成 A")
    return reply(res, "已完成 B");
  if (latest === "C" && before.join("|") === "A|已完成 A|B|已完成 B")
    return reply(res, "已完成 C");
  if (
    latest === "G" &&
    before.some((s) => s.endsWith("\nE")) &&
    !before.includes("X")
  )
    return reply(res, "改为处理 G");
  if (latest === "FAIL") {
    res.writeHead(400, { "Content-Type": "application/json" });
    return res.end('{"error":{"message":"synthetic invalid request"}}');
  }
  return reply(res, "顺序异常 " + latest);
}
