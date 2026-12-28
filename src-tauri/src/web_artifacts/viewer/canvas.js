// Shared data and controls. The reader is bundled into one hashed, offline script.
const get = (id) => document.getElementById(id);
const element = (tag, text, style) => {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (style) node.className = style;
  return node;
};
const click = (id, action) => get(id).addEventListener("click", action);
const pressed = (node, on) => node.setAttribute("aria-pressed", String(on));
const px = (n) => n + "px";
const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
const pad = (n) => String(n).padStart(2, "0");
const png = (b) => "data:image/png;base64," + b;
const thumb = (item) => {
  const img = element("img");
  img.alt = "";
  img.draggable = false;
  img.src = png(item.data.image);
  return img;
};
const paths = {
  grid: "M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z",
  menu: "M4 6h16M4 12h16M4 18h16",
  search: "M18 10.5a7.5 7.5 0 1 0-15 0 7.5 7.5 0 1 0 15 0Zm-2 5.5 5 5",
  play: "M6 4a1 1 0 0 1 1.5-.87l13 8a1 1 0 0 1 0 1.74l-13 8A1 1 0 0 1 6 20Z",
  cursor: "m4 3 16 9-7.2 1.1-3.5 7.1Z",
  hand: "M8 12V5a1.5 1.5 0 0 1 3 0v6-8a1.5 1.5 0 0 1 3 0v8-6a1.5 1.5 0 0 1 3 0v7-4a1.5 1.5 0 0 1 3 0v7a7 7 0 0 1-7 7c-3.2 0-5-1.4-6.4-4l-3.4-6a1.7 1.7 0 0 1 2.9-1.7L8 13Z",
  map: "M3 6 9 3l6 3 6-3v15l-6 3-6-3-6 3ZM9 3v15m6-12v15",
  help: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM9 9a3 3 0 1 1 4 2.8c-.8.3-1 1-1 1.7M12 17v.2",
  plus: "M5 12h14M12 5v14",
  minus: "M5 12h14",
  fit: "M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5",
  close: "M6 6l12 12M18 6 6 18",
  left: "m15 5-7 7 7 7",
  right: "m9 5 7 7-7 7",
  undo: "M9 5 3 11l6 6M3 11h12a5 5 0 0 1 5 5v3",
};
for (const i of document.querySelectorAll("[data-icon]")) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  const path = document.createElementNS(ns, "path");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  path.setAttribute("d", paths[i.dataset.icon]);
  svg.append(path);
  i.append(svg);
}
const data = JSON.parse(get("data").textContent);
get("data").remove();
const layout = data.layout;
if (!layout?.style) {
  get("play").querySelector("span").textContent = "浏览页面";
  get("play").title = "浏览页面（Enter）";
  data.pages.sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { numeric: true }),
  );
}
const source = new Map(
  [...data.pages, ...data.references, ...data.notes].map((entry) => [
    entry.name,
    entry,
  ]),
);
const groups = layout ? layout.groups : [];
const colors = [
  "#94b3ff",
  "#c7a4f1",
  "#62d0bb",
  "#f1b16f",
  "#9dbcee",
  "#e595b3",
  "#93bf71",
];
const color = (index) => colors[index % colors.length];
const typeName = { page: "页面", image: "参考图", design: "设计规范" };
const displayName = (entry) =>
  entry.title?.trim() || entry.name.split("/").at(-2) || entry.name;
function dimensions(b64) {
  const s = atob(b64.slice(0, 32));
  const b = new DataView(Uint8Array.from(s, (c) => c.charCodeAt(0)).buffer);
  return { w: b.getUint32(16), h: b.getUint32(20) };
}
function designField(entry, key) {
  const line = entry.text.split(/\r?\n/).find((v) =>
    v
      .trimStart()
      .toLowerCase()
      .startsWith(key + ":"),
  );
  return (
    line
      ?.split(":")
      .slice(1)
      .join(":")
      .trim()
      .replace(/^["']|["']$/g, "") || ""
  );
}
function autoBoard() {
  // Keep related screens side by side when the export has a repeated title prefix.
  const labels = data.pages.map((p) =>
    displayName(p)
      .split(/\s+[·|—/–-]\s+|[:：]/)[0]
      .trim(),
  );
  const valid = labels.filter(
    (s, i) =>
      s &&
      s !== displayName(data.pages[i]) &&
      s.length <= 20 &&
      labels.indexOf(s) !== i,
  );
  const repeated = new Set(valid);
  const rows = new Map();
  const labelsUsed = new Map();
  const result = [];
  data.pages.forEach((entry, i) => {
    const name = displayName(entry);
    const group =
      repeated.has(labels[i]) && repeated.size > 1 ? labels[i] : "页面";
    if (!rows.has(group)) {
      groups.push(group);
      rows.set(group, []);
    }
    const count = 1 + (labelsUsed.get(name) || 0);
    labelsUsed.set(name, count);
    rows.get(group).push({
      kind: "page",
      group: groups.indexOf(group),
      no: i + 1,
      name: count > 1 ? name + " " + count : name,
      path: entry.name,
    });
  });
  if (data.references.length)
    rows.set(
      Symbol(),
      data.references.map((p, i) => ({
        kind: "image",
        name: "参考图 " + pad(i + 1),
        group: -1,
        no: 0,
        path: p.name,
      })),
    );
  if (data.notes.length)
    rows.set(
      Symbol(),
      data.notes.map((p) => ({
        kind: "design",
        name: designField(p, "name") || p.name.split("/").pop(),
        group: -1,
        no: 0,
        path: p.name,
      })),
    );
  const columns = clamp(Math.ceil(Math.sqrt(data.pages.length * 2.45)), 2, 10);
  let y = 0;
  const blocks = [];
  for (const row of rows.values()) {
    for (let i = 0; i < row.length; i += columns) {
      const line = row.slice(i, i + columns);
      let x = 0,
        h = 0;
      for (const item of line) {
        const entry = source.get(item.path);
        const d = entry.image ? dimensions(entry.image) : { w: 720, h: 960 };
        if (d.w < 32 || d.h < 32) Object.assign(d, { w: 390, h: 844 });
        const scale = Math.min(
          1,
          (item.kind === "page" ? 640 : 860) / d.w,
          1500 / d.h,
        );
        Object.assign(item, {
          x,
          y,
          w: Math.round(d.w * scale),
          h: Math.round(d.h * scale),
        });
        h = Math.max(h, item.h);
        x += item.w + 100;
        result.push(item);
      }
      blocks.push({ line, width: x - 100 });
      y += h + 190;
    }
    y += 160;
  }
  const width = Math.max(...blocks.map((r) => r.width));
  for (const row of blocks)
    for (const item of row.line) item.x += Math.round((width - row.width) / 2);
  return result;
}
const items = (layout ? layout.items : autoBoard()).map((item, index) => ({
  ...item,
  index,
  data: source.get(item.path),
}));
const ofKind = (kind) => items.filter((item) => item.kind === kind);
const pages = ofKind("page").sort((a, b) => a.no - b.no);
const photos = ofKind("image");
const notes = ofKind("design");
const ordered = [...pages, ...photos, ...notes];
const groupName = (item) => groups[item.group] || typeName[item.kind];
const title =
  layout?.title ||
  (notes.length &&
    designField(notes[0].data, "name").replace(
      /\s*[-·]?\s*Design System$/i,
      "",
    )) ||
  pages[0].path.split("/")[0].replace(/[_-]/g, " ") ||
  "Stitch";
document.title = title + " · 全景画布";
get("title").textContent = title;
get("summary").textContent = [
  pages.length + " 个页面",
  photos.length && photos.length + " 张参考图",
  notes.length && "设计规范",
]
  .filter(Boolean)
  .join("  ·  ");
get("layoutLabel").textContent = layout
  ? "参考画布原始位置 · 内容来自本次导出"
  : "自动布局 · 源码包未提供画布坐标";
get("about").textContent =
  get("layoutLabel").textContent +
  "。预览支持本地跳转和基础控件，页面内的脚本已禁用。";
get("licenses").hidden = !layout?.licenses;
function guideCard(item) {
  const card = element("div", null, "guideCard");
  const d = item.data;
  const heading = designField(d, "name") || item.name;
  const desc =
    designField(d, "description") ||
    d.text.split("\n").find((l) => l.length > 10) ||
    "";
  card.append(
    element("h2", heading.slice(0, 80)),
    element("p", desc.slice(0, 140)),
  );
  const colors = new Map();
  for (const m of d.text.matchAll(
    /^\s*([a-zA-Z][\w-]*):\s*["']?(#[\da-fA-F]{6})\b/gm,
  ))
    if (!colors.has(m[1])) colors.set(m[1], m[2]);
  const keys = new Set([
    "primary",
    "accent",
    "success",
    "warning",
    "secondary",
    "error",
    "background",
    "on-surface",
    ...colors.keys(),
  ]);
  const swatches = element("div", null, "swatches");
  for (const key of keys) {
    const value = colors.get(key);
    if (!value) continue;
    const block = element("div", null, "swatch");
    const sample = element("div");
    sample.style.background = value;
    block.append(sample, element("span", key), element("small", value));
    swatches.append(block);
    if (swatches.childElementCount === 8) break;
  }
  if (swatches.childElementCount) card.append(swatches);
  const sample = element("div", "Aa  0123", "sample");
  sample.append(element("small", "标题与正文 · Typography"));
  const demo = element("div", null, "demo");
  demo.append(element("span", "确认"), element("span", "取消"));
  card.style.setProperty("--brand", colors.get("primary") || "#375edb");
  card.append(sample, demo);
  return card;
}
let noticeTimer;
function notice(message) {
  clearTimeout(noticeTimer);
  get("notice").textContent = message;
  get("notice").hidden = false;
  noticeTimer = setTimeout(() => (get("notice").hidden = true), 2400);
}
