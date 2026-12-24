type Syntax = "keyword" | "literal" | "type" | "call" | "string" | "comment";
export type CodeToken = string | { syntax: Syntax; text: string };

const keywords = new Set(
  (
    "abstract as async await break case catch class const continue crate def default " +
    "do else elif enum except export extends extern finally fn for from func " +
    "function if impl implements import in instanceof interface is let match mod " +
    "move mut new of package pass private protected pub public raise readonly " +
    "ref return static struct switch throw trait try type typeof unsafe use var " +
    "where while with yield"
  ).split(" "),
);
const literals = new Set(
  "true false True False null undefined None self this".split(" "),
);
const types = new Set(
  "any bool boolean char double float int isize never number object str string unknown usize void".split(
    " ",
  ),
);

// Tokenize only displayed lines. Unstyled ranges are kept intact so React
// renders the original text, including whitespace and any HTML, verbatim.
export function codeHighlighter(path: string) {
  const ext = path.split(".").at(-1)?.toLowerCase() ?? "";
  const plain = /^(txt|log|csv|md|mdx|rst)$/.test(ext);
  const hashes = /^(py|rb|sh|zsh|ps1|yaml|yml|toml|ini|conf)$/.test(ext);
  const sql = ext === "sql";
  const markup = /^(html?|xml|svg|vue|svelte)$/.test(ext);
  const pattern =
    /"(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?|\x60(?:[^\x60\\]|\\.)*\x60?|<!--|\/\/|\/\*|--|#|\b(?:0x[\da-fA-F_]+|0b[01_]+|\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?)\b|[a-zA-Z_$][\w$]*/g;
  let closing = "";
  let remaining = 12000;

  return (line: string, reset = false): CodeToken[] => {
    if (reset) closing = "";
    if (plain || remaining <= 0 || line.length > 4096) return [line];
    const parts: CodeToken[] = [];
    let cursor = 0;
    function token(start: number, end: number, syntax: Syntax) {
      if (cursor < start) parts.push(line.slice(cursor, start));
      parts.push({ syntax, text: line.slice(start, end) });
      cursor = end;
      remaining--;
    }
    function block(start: number, body: number) {
      const close = line.indexOf(closing, body);
      const end = close < 0 ? line.length : close + closing.length;
      if (close >= 0) closing = "";
      token(start, end, "comment");
      pattern.lastIndex = end;
    }
    pattern.lastIndex = 0;
    if (closing) block(0, 0);
    let match;
    while (remaining > 0 && (match = pattern.exec(line))) {
      const value = match[0],
        start = match.index,
        end = pattern.lastIndex;
      if (
        (value === "//" && !hashes && !sql) ||
        (value === "#" && hashes) ||
        (value === "--" && sql)
      ) {
        token(start, line.length, "comment");
        break;
      }
      if ((value === "/*" && !hashes) || (value === "<!--" && markup)) {
        closing = value === "/*" ? "*/" : "-->";
        block(start, end);
      } else if (/^["'\x60]/.test(value)) token(start, end, "string");
      else if (/^\d/.test(value) || literals.has(value))
        token(start, end, "literal");
      else if (keywords.has(value)) token(start, end, "keyword");
      else if (/^\s*\(/.test(line.slice(end))) token(start, end, "call");
      else if (
        /^[A-Z]|^[iuf](?:8|16|32|64|128)$/.test(value) ||
        types.has(value)
      )
        token(start, end, "type");
    }
    if (cursor < line.length) parts.push(line.slice(cursor));
    return parts;
  };
}
