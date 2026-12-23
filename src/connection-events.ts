export type ConnectionChange = { id?: string };

// Only successful connection mutations invalidate account-scoped read caches.
// Never include credentials, billing records, or account details in the event.
export function connectionChange(
  op: string,
  params: Record<string, unknown>,
  result: unknown,
): ConnectionChange | undefined {
  const id = (value: unknown) =>
    typeof value === "string" && value ? value : undefined;
  if (
    ["saveProfile", "removeProfile", "saveAccount", "signInChatGPT"].includes(
      op,
    )
  ) {
    const saved =
      result && typeof result === "object" && "id" in result
        ? result.id
        : result;
    return { id: id(saved) || id(params.id) };
  }
  if (["login", "memberLogout"].includes(op))
    return { id: id(params.localProfile) };
  if (
    op === "savePref" &&
    ["billing", "services", "proxy"].includes(String(params.id))
  )
    return {};
  if (op === "import" && result != null) return {};
}

export function connectionEvent(name: string, detail: ConnectionChange = {}) {
  if (typeof window !== "undefined")
    window.dispatchEvent(new CustomEvent(name, { detail }));
}
