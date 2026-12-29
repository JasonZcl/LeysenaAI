export type UpdateMode = "off" | "check" | "download";
export function updateMode(raw: unknown): UpdateMode {
  return raw === "check" || raw === "download" ? raw : "off";
}
export function updateDue(mode: UpdateMode, last: string | null, now: number) {
  const stamp = Number(last);
  return (
    mode !== "off" &&
    (!last ||
      !Number.isFinite(stamp) ||
      stamp <= 0 ||
      stamp > now ||
      now - stamp >= 86_400_000)
  );
}
