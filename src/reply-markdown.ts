import type { Parent, Root } from "mdast";

// Some model replies place a space inside a bold label or omit the space
// after its closing punctuation. CommonMark then leaves both delimiters in
// the paragraph. Repair only leading plain-text labels in rendered replies.
export function remarkReplyLabels() {
  return (root: Root, file: { value: unknown }) => {
    const source = String(file.value);
    function visit(parent: Parent) {
      if (parent.type === "paragraph") {
        const first = parent.children[0];
        if (first?.type !== "text") return;
        const match = /^\*\*([^*\r\n]{1,48}[：:])[ \t]*\*\*/.exec(first.value);
        const offset = first.position?.start.offset;
        if (!match || offset == null || !source.startsWith(match[0], offset))
          return;
        first.value = first.value.slice(match[0].length);
        parent.children.unshift({
          type: "strong",
          children: [{ type: "text", value: match[1] }],
        });
        return;
      }
      for (const child of parent.children)
        if ("children" in child) visit(child);
    }
    visit(root);
  };
}
