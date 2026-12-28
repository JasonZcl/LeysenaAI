import type { Appearance } from "./AppSettings";
import type { FollowupMode } from "./followups";

// Preferences are optional. A restricted or full storage area must not
// prevent the application from starting or responding to user actions.
export function preference(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function savePreference(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // React state remains usable for the current session.
  }
}

export function readAppearance(): Appearance {
  const value = preference("appearance");
  if (value === "system" || value === "light" || value === "dark")
    return value;
  // Older releases stored only the dark-mode flag.
  const legacy = preference("dark");
  if (legacy === "true") return "dark";
  if (legacy === "false") return "light";
  return "system";
}

export function readFollowupMode(): FollowupMode {
  return preference("projectFollowup") === "steer" ? "steer" : "queue";
}

export function isDarkAppearance(
  appearance: Appearance,
  systemDark: boolean,
): boolean {
  return appearance === "system" ? systemDark : appearance === "dark";
}

export function readExpandedFolders(): string[] {
  const raw = preference("expandedFolders");
  if (!raw) return [];
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return [];
    return [
      ...new Set(
        value.filter(
          (id): id is string => typeof id === "string" && id.trim().length > 0,
        ),
      ),
    ];
  } catch {
    return [];
  }
}
