import type { Parent, RootContent } from "mdast";

export function webUrl(raw: string): string | undefined {
  if (!/^https?:\/\/[^/?#]/i.test(raw) || /[\s\\\x00-\x1f\x7f]/.test(raw))
    return;
  try {
    // Markdown percent-encodes the brackets of IPv6 literals, even in hosts.
    const url = new URL(
      raw.replace(/^(https?:\/\/)%5B([\da-f:.]+)%5D/i, "$1[$2]"),
    );
    const host = url.hostname.replace(/\.+$/, "");
    if (
      !host ||
      url.username ||
      url.password ||
      ["tauri.localhost", "ipc.localhost", "asset.localhost"].includes(host) ||
      (url.port === "1420" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(host))
    )
      return;
    return url.href;
  } catch {
    // Malformed links stay readable as ordinary text.
  }
}

// Only the address bar accepts a host without a scheme. Keep explicit URLs
// intact, including HTTPS on a local development server.
export function browserAddress(input: string): string | undefined {
  const raw = input.trim();
  if (/^[a-z][\w+.-]*:(?!\d+(?:[/?#]|$))/i.test(raw)) return webUrl(raw);
  const url = webUrl("https://" + raw);
  if (!url) return;
  const host = new URL(url).hostname.replace(/\.+$/, "");
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    /^127\.\d+\.\d+\.\d+$/.test(host) ||
    host === "[::1]" ||
    host === "0.0.0.0"
  )
    return webUrl("http://" + raw);
  return url;
}

// Keep balanced parentheses in paths and the brackets around IPv6 hosts.
function bareLabel(body: string, start: number) {
  let parens = 0,
    brackets = 0,
    end = start;
  while (end < body.length) {
    const char = body[end];
    if (/[\s<>"'`，。！？、；：（）【】《》「」“”‘’…]/.test(char)) break;
    if (
      (char === "," || char === ";") &&
      /^(?:https?:\/\/|www\.)/i.test(body.slice(end + 1))
    )
      break;
    if (char === "(") parens++;
    if (char === "[") brackets++;
    if (char === ")" && --parens < 0) break;
    if (char === "]" && --brackets < 0) break;
    end++;
  }
  while (end > start && /[.,!?:;*]/.test(body[end - 1])) end--;
  return body.slice(start, end);
}

export function splitWebLinks(body: string) {
  const parts: (string | { label: string; url: string })[] = [];
  const pattern = /https?:\/\/|www\./gi;
  let end = 0;
  for (let match; (match = pattern.exec(body));) {
    const start = match.index;
    if (start && /[a-z0-9_@/.]/i.test(body[start - 1])) continue;
    const label = bareLabel(body, start);
    pattern.lastIndex = start + label.length;
    if (label.length <= match[0].length) continue;
    const url = webUrl(/^www\./i.test(label) ? "https://" + label : label);
    if (!url) continue;
    if (start > end) parts.push(body.slice(end, start));
    parts.push({ label, url });
    end = start + label.length;
  }
  if (end < body.length) parts.push(body.slice(end));
  return parts;
}

// GFM includes Chinese punctuation in bare links and misses IPv6 literals.
// Only re-split plain text and literal links. Keep explicit Markdown link
// destinations, angle-bracket autolinks, reference labels and code intact.
export function remarkWebLinks() {
  function visit(parent: Parent) {
    parent.children = parent.children.flatMap<RootContent>((node) => {
      let text: string;
      if (node.type === "text") text = node.value;
      else if (node.type === "link") {
        const first = node.children[0];
        if (
          first?.type !== "text" ||
          !node.position ||
          node.position.start.offset !== first.position?.start.offset
        )
          return node;
        text = first.value;
      } else {
        if ("children" in node && node.type !== "linkReference") visit(node);
        return node;
      }
      if (!/(?:https?:\/\/|www\.)/i.test(text)) return node;
      return splitWebLinks(text).map<RootContent>((part) =>
        typeof part === "string"
          ? { type: "text", value: part }
          : {
              type: "link",
              url: part.url,
              children: [{ type: "text", value: part.label }],
            },
      );
    });
  }
  return visit;
}
