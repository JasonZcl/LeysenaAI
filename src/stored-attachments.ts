import { uiText } from "./language.ts";
import type { Attachment, Picture } from "./core.ts";

export type StoredAttachments = {
  files: string | null;
  images: string | null;
};

type DecodedItems<T> = {
  // Summary links and thumbnails use positions in the original array.
  slots: (T | null)[];
  // Drafts and full previews only receive usable entries.
  items: T[];
  incomplete: boolean;
};

function decodeItems<T>(
  raw: unknown,
  decode: (entry: Record<string, unknown>) => T | null,
): DecodedItems<T> {
  const empty = (incomplete: boolean): DecodedItems<T> => ({
    slots: [],
    items: [],
    incomplete,
  });
  if (raw == null) return empty(false);
  if (typeof raw !== "string") return empty(true);
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return empty(true);
  }
  if (value === null) return empty(false);
  if (!Array.isArray(value)) return empty(true);
  const slots = value.map((entry: unknown) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry))
      return null;
    return decode(entry as Record<string, unknown>);
  });
  const items = slots.filter((entry): entry is T => entry !== null);
  return { slots, items, incomplete: items.length !== slots.length };
}

export function storedFileLabel(raw: unknown): string {
  if (typeof raw !== "string") return uiText("附件");
  try {
    const names: unknown = JSON.parse(raw);
    if (!Array.isArray(names)) return uiText("附件");
    return (
      names
        .filter(
          (name): name is string =>
            typeof name === "string" && name.trim().length > 0,
        )
        .join(" · ") || uiText("附件")
    );
  } catch {
    return uiText("附件");
  }
}

export function storedFiles(raw: unknown): DecodedItems<Attachment> {
  return decodeItems<Attachment>(raw, ({ id, name, text }) => {
    if (typeof name !== "string" || !name.trim() || typeof text !== "string")
      return null;
    return typeof id === "string" && id.trim()
      ? { id, name, text }
      : { name, text };
  });
}

export function storedPictures(raw: unknown): DecodedItems<Picture> {
  return decodeItems<Picture>(raw, ({ name, mediaType, data }) => {
    if (
      (mediaType !== "image/png" && mediaType !== "image/jpeg") ||
      typeof data !== "string" ||
      !data.trim() ||
      data.length > 4_194_304
    )
      return null;
    return {
      name:
        typeof name === "string" && name.trim() ? name : uiText("未命名图片"),
      mediaType,
      data,
    };
  });
}

export type GeneratedPicture = Picture & {
  extension: "png" | "jpg" | "webp";
};

// Generated pictures have a separate 20 MiB limit and can include WebP.
// Match the signatures accepted by the backend without decoding the entire file.
export function storedGeneratedPictures(
  raw: unknown,
): DecodedItems<GeneratedPicture> {
  return decodeItems<GeneratedPicture>(raw, ({ name, mediaType, data }) => {
    const limit = 20 * 1024 * 1024;
    if (
      typeof data !== "string" ||
      !data.length ||
      data.length > Math.ceil(limit / 3) * 4 ||
      data.length % 4 !== 0 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(data)
    )
      return null;
    const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
    if ((data.length / 4) * 3 - padding > limit) return null;
    let header: string;
    try {
      header = atob(data.slice(0, 16));
    } catch {
      return null;
    }
    let extension: GeneratedPicture["extension"];
    if (mediaType === "image/png" && header.startsWith("\x89PNG\r\n\x1a\n"))
      extension = "png";
    else if (mediaType === "image/jpeg" && header.startsWith("\xff\xd8\xff"))
      extension = "jpg";
    else if (
      mediaType === "image/webp" &&
      header.startsWith("RIFF") &&
      header.slice(8, 12) === "WEBP"
    )
      extension = "webp";
    else return null;
    return {
      name:
        typeof name === "string" && name.trim()
          ? name
          : `LeysenaAI.${extension}`,
      mediaType,
      data,
      extension,
    };
  });
}

export type AnalysisDownload = {
  name: string;
  cached: boolean;
  // The archive operation compares the complete original entry at its ordinal.
  source: Record<string, unknown>;
  request: {
    id: string;
    container: string;
    file: string;
    origin?: string;
    cached: boolean;
  };
};

export function storedDownloads(
  raw: unknown,
  profile: unknown,
): DecodedItems<AnalysisDownload> {
  return decodeItems<AnalysisDownload>(raw, (source) => {
    const { name, container, file, origin, cached } = source;
    const id = source.id === undefined ? profile : source.id;
    if (
      typeof name !== "string" ||
      !name.trim() ||
      typeof id !== "string" ||
      !id.trim() ||
      typeof container !== "string" ||
      !/^[A-Za-z0-9_-]+$/.test(container) ||
      typeof file !== "string" ||
      !/^[A-Za-z0-9_-]+$/.test(file) ||
      (cached !== undefined && typeof cached !== "boolean") ||
      (origin !== undefined &&
        (typeof origin !== "string" ||
          !origin.trim() ||
          source.id === undefined))
    )
      return null;
    return {
      name,
      cached: cached === true,
      source,
      // Never spread arbitrary persisted fields into a download request.
      request: {
        id,
        container,
        file,
        ...(typeof origin === "string" ? { origin } : {}),
        cached: cached === true,
      },
    };
  });
}

// A cache-only read returns null only when the cache entry is absent.
// Database errors must propagate without authorizing a remote request.
export async function readAnalysisFile(
  file: AnalysisDownload,
  download: (request: AnalysisDownload["request"]) => Promise<string | null>,
  approveRemote: () => Promise<boolean>,
  stopped: () => boolean = () => false,
): Promise<string | null> {
  if (stopped()) return null;
  const local = await download({ ...file.request, cached: true });
  if (stopped()) return null;
  if (local !== null) return local;
  if (!(await approveRemote()) || stopped()) return null;
  const remote = await download({ ...file.request, cached: false });
  if (stopped()) return null;
  if (remote === null) throw Error(uiText("未能下载分析文件，请稍后重试。"));
  return remote;
}

// Keep direct exports and independent archives aligned with the native format list.
const analysisFormats = new Set([
  "md",
  "txt",
  "csv",
  "xlsx",
  "docx",
  "pptx",
  "png",
  "jpg",
  "webp",
  "pdf",
  "json",
  "zip",
  "tsv",
]);

export function analysisFileInfo(filename: string) {
  const leaf = filename.split(/[\\/]/).pop() || "";
  const suffix = leaf.match(/\.([a-z0-9]+)$/i)?.[1].toLowerCase();
  const ext = suffix && analysisFormats.has(suffix) ? suffix : null;
  const safe = leaf
    .replace(/[\u0000-\u001f\u007f:*?"<>|]/g, "_")
    .replace(/[. ]+$/, "");
  const zipName = Array.from(safe).slice(-140).join("") || uiText("分析文件");
  const name =
    (ext ? safe.replace(/\.[^.]+$/, "") : safe).trim() || uiText("分析文件");
  return {
    name,
    ext,
    zipName,
    canArchive: ext !== null && new TextEncoder().encode(leaf).length <= 512,
  };
}

export async function analysisExport(filename: string, encoded: string) {
  const { name, ext, zipName } = analysisFileInfo(filename);
  if (ext) return { name, ext, encoded };
  const { default: Zip } = await import("jszip");
  const zip = new Zip();
  zip.file("1-" + zipName, encoded, { base64: true });
  return {
    name,
    ext: "zip",
    encoded: await zip.generateAsync({ type: "base64" }),
  };
}

export function restoreAttachments(row: StoredAttachments) {
  const files = storedFiles(row.files);
  const images = storedPictures(row.images);
  return {
    files: files.items,
    images: images.items,
    incomplete: files.incomplete || images.incomplete,
  };
}
