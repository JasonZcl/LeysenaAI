export type ActiveChat = {
  id: string;
  mid: number;
  folder: string | null;
  secondary: string | null;
  waiting: number;
  stopping: number;
};

// A collapsed project or group shows the most actionable state among its chats.
const priority = { held: 0, stopping: 1, running: 2, paused: 3, waiting: 4 };
export type HeldChat = Pick<ActiveChat, "id" | "folder" | "secondary">;
export type ChatState = keyof typeof priority;

export function sidebarActivity(
  active: ActiveChat[] = [],
  paused: string[] = [],
  held: HeldChat[] = [],
) {
  const pausedIds = new Set(paused);
  const chats = new Map<string, ChatState>();
  const folders = new Map<string, ChatState>();
  for (const row of held) {
    chats.set(row.id, "held");
    if (row.folder) folders.set(row.folder, "held");
    if (row.secondary) folders.set(row.secondary, "held");
  }
  for (const row of active) {
    const state = row.stopping
      ? "stopping"
      : row.waiting
        ? "waiting"
        : pausedIds.has(row.id)
          ? "paused"
          : "running";
    chats.set(row.id, state);
    for (const id of [row.folder, row.secondary]) {
      if (!id) continue;
      const current = folders.get(id);
      if (!current || priority[state] > priority[current])
        folders.set(id, state);
    }
  }
  return { chats, folders };
}

export function folderPreview<T extends { pinned: number; id: string }>(
  rows: T[],
  activity: ReadonlyMap<string, ChatState>,
) {
  const unpinned = rows.filter((c) => !c.pinned);
  return [
    ...rows.filter((c) => c.pinned),
    ...unpinned.filter((c, i) => i < 5 || activity.has(c.id)),
  ];
}
