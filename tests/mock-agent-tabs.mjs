// Simulate one model conversation without server-side state. Results must
// describe two independent same-origin pages, including after a denied switch.
const origin = "http://127.0.0.1:42971";
const steps = [
  { op: "open", url: origin + "/browser-check?case=review-only" },
  { op: "snapshot" },
  { op: "fill", id: 1, text: "Leysena 浏览验证" },
  { op: "snapshot" },
  { op: "open", url: origin + "/browser-check?case=manual" },
  { op: "snapshot" },
  { op: "tabs" },
  { op: "switch", tabId: 1 },
  { op: "snapshot" },
  { op: "switch", tabId: 2 }, // rejected in the approval harness
  { op: "tabs" },
  { op: "close", tabId: 2 },
  { op: "tabs" },
  { op: "close" },
];

function matchesResult(n, result) {
  if (n === 10) return result.denied === true;
  if (!result.ok) return false;
  const { op } = steps[n - 1];
  if (op === "snapshot") {
    const expected = n === 4 || n === 9 ? "已收到输入事件" : "等待填写";
    return (
      result.untrusted === true &&
      result.origin === origin &&
      result.tabId === (n === 6 ? 2 : 1) &&
      (n !== 6 ||
        process.platform !== "win32" ||
        result.text.includes("同组浏览")) &&
      result.text.includes(expected) &&
      !/fixture-|Leysena 浏览验证|验证码/.test(JSON.stringify(result)) &&
      result.elements.some(
        (e) => e.id === 1 && e.editable && e.label === "测试关键词",
      )
    );
  }
  if (result.requested !== op) return false;
  if (op === "tabs") {
    const ids = n === 13 ? [1] : [1, 2];
    const active = n === 7 ? 2 : 1;
    return (
      result.activeTabId === active &&
      result.tabs.length === ids.length &&
      ids.every((id) =>
        result.tabs.some(
          (t) =>
            t.tabId === id &&
            t.origin === origin &&
            t.active === (id === active),
        ),
      )
    );
  }
  if (op === "close")
    return (
      result.tabId === (n === 12 ? 2 : 1) &&
      result.activeTabId === (n === 12 ? 1 : null)
    );
  return result.tabId === (n === 5 ? 2 : 1);
}

export function mockAgentTabs(data, res) {
  const messages = data.messages;
  const count = messages.filter((m) => m.role === "assistant").length;
  const finish = (message) => ({ action: "finish", message });
  let reply;
  try {
    const current = messages.at(-1).content;
    const valid =
      messages[0].content.includes(
        "本轮为浏览器模式，只允许 browser 和 finish",
      ) &&
      (!count ||
        matchesResult(count, JSON.parse(current.slice(current.indexOf("{")))));
    if (!valid) throw Error("unexpected operation");
    const next = steps[count];
    reply = next
      ? { action: "browser", title: "独立浏览器多页验证 · " + next.op, ...next }
      : finish("独立浏览器多页验证通过");
  } catch {
    reply = finish("独立浏览器多页验证失败，第 " + count + " 步结果异常");
  }
  const content = JSON.stringify(reply);
  const event = JSON.stringify({
    choices: [{ delta: { content }, finish_reason: "stop" }],
  });
  // Return immediately, including after open, to exercise initial page readiness.
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  res.end("data: " + event + "\n\ndata: [DONE]\n\n");
}
