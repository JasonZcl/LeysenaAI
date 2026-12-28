import type { Parent, RootContent } from "mdast";

// Suggest an explicit local action for a single unambiguous project. This
// never navigates or sends the draft on its own. Only the numeric ID leaves
// the composer, so URL parameters cannot be forwarded to Chrome.
export function stitchProject(body: string): string | undefined {
  if (!body.toLowerCase().includes("stitch.")) return;
  const matches = body.matchAll(
    /(?<![a-z0-9_\/@=.\\])https:\/\/stitch\.(?:google|withgoogle)\.com\/projects\/(\d{1,32})\/?(?![a-z0-9_%@/\\-]|\.[./\\a-z0-9])/gi,
  );
  const projects = new Set<string>();
  for (const match of matches) projects.add(match[1]);
  if (projects.size === 1) return projects.values().next().value;
}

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
  // A pasted address often runs straight into a Chinese instruction. Avoid
  // splitting actual Chinese slugs or words embedded in a query string.
  const label = body.slice(start, end);
  const boundary = label.search(
    /(?<=[\da-z/_-])(?:把(?:这|该|上面)|请(?:帮|把|将|打开|导出|下载)|帮我(?:把|将|打开|导出|下载|保存)|这个(?:地址|网页|链接|页面)|给我(?:导出|下载)|(?:导出|下载)(?:为|成|全部|这个|所有|html))/i,
  );
  return boundary > 0 && !/[?#]/.test(label.slice(0, boundary))
    ? label.slice(0, boundary)
    : label;
}

export function webInstruction(body: string) {
  const parts = splitWebLinks(body);
  return {
    text: parts
      .map((p) => (typeof p === "string" ? p : " URL "))
      .join("")
      .trim(),
    urls: parts.flatMap((p) => (typeof p === "string" ? [] : [p.url])),
    // Separate pasted URLs for the native reader without adding another
    // space each time a prompt is recalled and sent again.
    prompt: parts
      .map((p, i) => {
        if (typeof p === "string") return p;
        const before = parts[i - 1],
          after = parts[i + 1];
        const left = typeof before === "string" && /\S$/.test(before);
        const right = typeof after === "string" && /^\S/.test(after);
        return (left ? " " : "") + p.label + (right ? " " : "");
      })
      .join("")
      .trim(),
  };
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
