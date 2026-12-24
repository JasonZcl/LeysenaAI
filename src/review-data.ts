export type ReviewScope = "workspace" | "conversation";
export type ReviewFile = {
  path: string;
  oldPath?: string;
  status?: string;
  added?: number | null;
  removed?: number | null;
};
export type GitSummary = {
  branch: string;
  upstream?: string | null;
  files: ReviewFile[];
  truncated: boolean;
};

export function reviewCounts(files: ReviewFile[], truncated = false) {
  let added = 0,
    removed = 0,
    counted = 0;
  for (const file of files) {
    if (file.added == null || file.removed == null) continue;
    added += file.added;
    removed += file.removed;
    counted++;
  }
  return counted
    ? { added, removed, partial: truncated || counted < files.length }
    : null;
}

export function changeLabel(status?: string) {
  if (!status) return "";
  const tag = status.trim();
  if (tag === "??" || tag === "A" || tag === "AM") return "新增";
  if (tag.includes("U") || tag === "AA" || tag === "DD") return "冲突";
  if (tag.includes("R")) return "重命名";
  if (tag.includes("C")) return "复制";
  if (tag.endsWith("D")) return "删除";
  return "修改";
}

export function filterFiles(files: ReviewFile[], query: string) {
  const name = query.trim().replaceAll("\\", "/").toLowerCase();
  if (!name) return files;
  return files.filter(
    (item) =>
      item.path.toLowerCase().includes(name) ||
      item.oldPath?.toLowerCase().includes(name),
  );
}
