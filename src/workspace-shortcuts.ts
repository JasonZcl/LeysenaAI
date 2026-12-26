type Key = Pick<
  KeyboardEvent,
  | "key"
  | "metaKey"
  | "ctrlKey"
  | "shiftKey"
  | "altKey"
  | "isComposing"
  | "keyCode"
  | "defaultPrevented"
>;

export function workspaceShortcut(event: Key) {
  if (
    event.defaultPrevented ||
    event.isComposing ||
    event.keyCode === 229 ||
    event.altKey ||
    !(event.ctrlKey || event.metaKey)
  )
    return;
  const key = event.key.toLowerCase();
  if (event.shiftKey) return key === "p" ? "menu" : undefined;
  switch (key) {
    case "f":
      return "find";
    case "k":
      return "menu";
    case "b":
      return "sidebar";
    case "n":
      return "new";
    case ",":
      return "settings";
    case "l":
      return "address";
    case "t":
      return "browser";
  }
}

export function matchesCommand(query: string, ...fields: string[]) {
  const value = fields.join(" ").toLowerCase();
  return query
    .toLowerCase()
    .trim()
    .split(/\s+/)
    .every((term) => value.includes(term));
}
