// Camera coordinates are CSS pixels. Keep captions readable at fit-to-screen.
const surface = get("surface");
const board = get("pages");
const gridView = get("gridView");
let gridMode = false;
function categoryRows() {
  return [
    ...groups.map((_, n) => pages.filter((i) => i.group === n)),
    photos,
    notes,
  ]
    .map((list) => list.filter((item) => visible.includes(item)))
    .filter((list) => list.length);
}
function showGrid() {
  gridView.replaceChildren();
  gridView.scrollTop = 0;
  if (!visible.length) gridView.append(element("p", "没有匹配的内容"));
  for (const row of categoryRows()) {
    const heading = element("h3", groupName(row[0]));
    heading.append(element("small", row.length));
    if (row[0].group >= 0)
      heading.style.setProperty("--flow", color(row[0].group));
    const section = element("div");
    for (const item of row) {
      const card = element("button");
      card.title = item.name;
      card.dataset.index = item.index;
      card.setAttribute("aria-current", String(selection === item));
      const art = element("span", null, "art");
      art.append(item.data.image ? thumb(item) : element("span", "Aa  0123"));
      const caption = element("span", null, "caption");
      if (item.no) caption.append(element("small", pad(item.no)));
      caption.append(document.createTextNode(item.name));
      card.append(art, caption);
      card.onclick = () => {
        selectGrid(item);
        openItem(item);
      };
      section.append(card);
    }
    gridView.append(heading, section);
  }
}
function selectGrid(item) {
  select(item);
  for (const b of gridView.querySelectorAll("button")) {
    const active = b.dataset.index === String(item.index);
    b.setAttribute("aria-current", String(active));
    if (active) b.scrollIntoView({ block: "nearest" });
  }
}
click("grid", () => {
  gridMode = !gridMode;
  get("overview").classList.toggle("grid", gridMode);
  gridView.hidden = !gridMode;
  pressed(get("grid"), gridMode);
  get("grid").setAttribute("aria-label", gridMode ? "全景画布" : "卡片浏览");
  if (gridMode) {
    showGrid();
    if (selection) selectGrid(selection);
  } else {
    gridView.replaceChildren();
    if (selection && visible.includes(selection)) focusItem(selection, false);
    else paint();
  }
});
const camera = { x: 0, y: 0, s: 1 };
let visible = items,
  selection = null,
  frameTarget = null,
  animation = 0,
  filter = "",
  flow = -1;
const bounds = (list) => {
  const x = Math.min(...list.map((i) => i.x)),
    y = Math.min(...list.map((i) => i.y));
  const w = Math.max(...list.map((i) => i.x + i.w)) - x,
    h = Math.max(...list.map((i) => i.y + i.h)) - y;
  return { x, y, w, h };
};
function viewport() {
  const top = get("flows").getBoundingClientRect().bottom + 33;
  const bottom = get("tools").getBoundingClientRect().top - 22;
  const left = innerWidth < 620 ? 20 : 42;
  return {
    x: left,
    y: top,
    w: Math.max(innerWidth - left * 2, 60),
    h: Math.max(bottom - top, 60),
  };
}
function target(list, limit = 2) {
  const box = bounds(list),
    v = viewport();
  const s = clamp(Math.min(v.w / box.w, v.h / box.h), 0.0001, limit);
  return {
    x: v.x + (v.w - s * box.w) / 2 - box.x * s,
    y: v.y + (v.h - s * box.h) / 2 - box.y * s,
    s,
  };
}
let labels = [];
function prepareCaptions() {
  get("captions").replaceChildren();
  labels = [];
  for (const [n, name] of groups.entries()) {
    const row = visible.filter((i) => i.group === n);
    if (!row.length || groups.length === 1) continue;
    const r = bounds(row);
    const above = Math.max(
      -Infinity,
      ...visible
        .filter((i) => i.y + i.h <= r.y && i.x < r.x + r.w && i.x + i.w > r.x)
        .map((i) => i.y + i.h),
    );
    const label = element("div", null, "label flow");
    label.style.setProperty("--flow", color(n));
    label.append(
      element("i"),
      element("span", name),
      element("small", pad(row.length)),
    );
    get("captions").append(label);
    const rowLeft = Math.min(
      ...visible.filter((i) => i.y === r.y).map((i) => i.x),
    );
    labels.push({
      r,
      label,
      gap: r.y - above,
      rowLeft,
      count: name.length,
      cellWidth: Math.min(...row.map((i) => i.w)),
    });
  }
  for (const item of visible) {
    const label = element("div", null, "label");
    if (item.no) label.append(element("em", pad(item.no)));
    label.append(element("span", item.name));
    get("captions").append(label);
    labels.push({ r: item, label, item });
  }
}
function paint() {
  const { x, y, s } = camera;
  board.style.transform =
    "translate(" + x + "px, " + y + "px) scale(" + s + ")";
  board.style.setProperty("--stroke", px(2 / s));
  board.style.setProperty("--gap", px(2 / s));
  const dot = 16 * Math.pow(2, ((Math.log2(s) % 1) + 1) % 1);
  surface.style.setProperty("--dot", px(dot));
  surface.style.setProperty("--dx", px(x % dot));
  surface.style.setProperty("--dy", px(y % dot));
  get("zoom").textContent =
    Number((s * 100).toFixed(s < 0.01 ? 2 : s < 0.2 ? 1 : 0)) + "%";
  const placed = [];
  for (const { r, label, item, gap, rowLeft, count, cellWidth } of labels) {
    let left = x + r.x * s,
      top = y + r.y * s - 25;
    const w = r.w * s;
    const compact = innerWidth < 620;
    if (item) {
      label.hidden =
        w < 102 ||
        left > innerWidth - 45 ||
        left < 0 ||
        top < 0 ||
        top > innerHeight;
      if (label.hidden) continue;
      label.classList.toggle("active", item === selection);
      label.style.width = px(w);
    } else {
      const line = compact ? 14 : 18;
      const reserved = cellWidth * s >= 102 ? 25 : 0;
      const space = gap * s - reserved;
      const width = compact ? 12 + count * 12 : 34 + count * 14;
      if (space >= line + 1) {
        left += w / 2;
        top += 25 - reserved - Math.min(25, (space + line) / 2);
      } else {
        // A narrow gap on the original board cannot fit a title. Put it
        // beside the entire row, including references on its leading edge.
        left = x + rowLeft * s - width / 2 - 7;
        top += 26;
      }
      const taken = placed.some(
        ([cx, cy]) => Math.abs(cx - left) < width && Math.abs(cy - top) < 18,
      );
      label.hidden =
        left < 12 ||
        left > innerWidth - 12 ||
        taken ||
        top < 0 ||
        top > innerHeight;
      if (label.hidden) continue;
      label.style.maxWidth = px(Math.max(width, w));
      placed.push([left, top]);
    }
    label.style.left = px(left);
    label.style.top = px(top);
  }
  drawMap();
}
function move(to, smooth = false) {
  cancelAnimationFrame(animation);
  const start = performance.now(),
    before = { ...camera };
  if (!smooth || matchMedia("(prefers-reduced-motion: reduce)").matches) {
    Object.assign(camera, to);
    paint();
    return;
  }
  function run(time) {
    const t = clamp((time - start) / 290, 0, 1);
    const k = 1 - Math.pow(1 - t, 3);
    for (const f of ["s", "x", "y"])
      camera[f] = before[f] + (to[f] - before[f]) * k;
    paint();
    if (t < 1) animation = requestAnimationFrame(run);
  }
  animation = requestAnimationFrame(run);
}
function frame(list, smooth = false) {
  if (!list.length) return;
  frameTarget = list;
  move(target(list), smooth);
}
function zoom(scale, x = innerWidth / 2, y = innerHeight / 2) {
  frameTarget = null;
  const s = clamp(scale, 0.0001, 5);
  move({
    s,
    x: x + ((camera.x - x) * s) / camera.s,
    y: y + ((camera.y - y) * s) / camera.s,
  });
}
function select(item) {
  selection?.tile.classList.remove("selected");
  selection = item;
  selection?.tile.classList.add("selected");
}
function focusItem(item, smooth = true) {
  if (!item) return;
  closeMenu();
  if (gridMode) {
    selectGrid(item);
    gridView.focus({ preventScroll: true });
    return;
  }
  select(item);
  frame([item], smooth);
  surface.focus({ preventScroll: true });
}
function reset(smooth = false) {
  select(null);
  if (flow !== -1 || filter || get("search").value) setView("", "", -1, smooth);
  else frame(visible, smooth);
}
function changeFlow(index) {
  closeMenu();
  setView("", "", index, true);
}
function setView(kind = "", query = "", group = -1, smooth = false) {
  flow = group;
  filter = kind;
  get("search").value = query;
  const words = query.trim().toLowerCase().split(/\s+/);
  visible = items.filter((item) => {
    if ((kind && kind !== item.kind) || (flow >= 0 && item.group !== flow))
      return false;
    const name = [
      item.name,
      item.path,
      item.alias,
      pad(item.no),
      groupName(item),
      item.data.title,
    ]
      .join(" ")
      .toLowerCase();
    return words.every((word) => name.includes(word));
  });
  if (!visible.includes(selection)) select(null);
  board.replaceChildren(...visible.map((i) => i.tile));
  get("empty").hidden = visible.length > 0;
  get("play").disabled = !visible.length;
  for (const [index, node] of [...get("flows").children].entries()) {
    pressed(node, flow === index - 1 && (index > 0 || (!kind && !query)));
  }
  for (const [id, k] of Object.entries(filters))
    pressed(get(id), kind === k && flow === -1);
  prepareCaptions();
  showList();
  if (gridMode) showGrid();
  if (!visible.length) {
    paint();
    return;
  }
  frame(visible, smooth);
}
function showList() {
  const results = get("results");
  results.replaceChildren();
  get("count").textContent = visible.length + " / " + items.length;
  for (const row of categoryRows()) {
    results.append(element("h3", groupName(row[0]) + "  ·  " + row.length));
    for (const item of row) {
      const entry = element("button");
      entry.title = item.name;
      entry.setAttribute("aria-current", String(item === selection));
      if (item.data.image) entry.append(thumb(item));
      entry.append(element("span", item.name));
      if (item.no) entry.append(element("small", pad(item.no)));
      entry.onclick = () =>
        item.kind === "design" ? openItem(item) : focusItem(item);
      results.append(entry);
    }
  }
  if (!visible.length) results.append(element("p", "没有匹配的内容"));
}
function closeMenu() {
  get("shade").hidden = get("directory").hidden = true;
  get("menu").setAttribute("aria-expanded", "false");
}
function openMenu(search = false) {
  get("tips").hidden = true;
  get("shade").hidden = get("directory").hidden = false;
  get("menu").setAttribute("aria-expanded", "true");
  if (flow !== -1) setView();
  else showList();
  if (search) {
    get("search").focus();
    get("search").select();
  } else get("closeMenu").focus();
}
const filters = {
  allTypes: "",
  screens: "page",
  references: "image",
  guide: "design",
};
for (const [id, kind] of Object.entries(filters))
  click(id, () => {
    if (kind === "design" && notes.length === 1) openItem(notes[0]);
    else setView(kind);
  });
get("references").hidden = !photos.length;
get("guide").hidden = !notes.length;
get("search").addEventListener("input", (e) => setView(filter, e.target.value));
get("search").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.isComposing) {
    e.preventDefault();
    e.stopPropagation();
    const first = ordered.find((i) => visible.includes(i));
    if (first) focusItem(first);
  }
});
click("menu", () => openMenu());
click("find", () => openMenu(true));
click("closeMenu", closeMenu);
click("shade", closeMenu);
click("help", () => (get("tips").hidden = !get("tips").hidden));
click("closeHelp", () => (get("tips").hidden = true));
click("play", () =>
  openItem(selection || ordered.find((i) => visible.includes(i))),
);
click("fit", () => reset());
click("zoom", () => zoom(1));
click("plus", () => zoom(camera.s * Math.SQRT2));
click("minus", () => zoom(camera.s / Math.SQRT2));
for (const [index, name] of ["全部", ...groups].entries()) {
  const b = element("button");
  b.append(element("span", name));
  b.title = name;
  b.onclick = () => changeFlow(index - 1);
  get("flows").append(b);
}
get("flows").addEventListener(
  "wheel",
  (e) => {
    e.preventDefault();
    get("flows").scrollLeft += e.deltaX || e.deltaY;
  },
  { passive: false },
);
// Pointer capture ensures the same gestures work on a mouse, pen or touch screen.
let panMode = false,
  spaceHeld = false,
  drag = null,
  pinching = false,
  clickTimer,
  ignoreClick = false;
const pointers = new Map();
function tool(hand) {
  panMode = hand;
  surface.classList.toggle("grab", hand || spaceHeld);
  pressed(get("select"), !hand);
  pressed(get("pan"), hand);
}
click("pan", () => tool(true));
click("select", () => tool(false));
function pair() {
  const [a, b] = pointers.values();
  return {
    x: (a.x + b.x) / 2,
    y: (a.y + b.y) / 2,
    d: Math.max(2, Math.hypot(a.x - b.x, a.y - b.y)),
  };
}
surface.addEventListener("pointerdown", (e) => {
  if (e.button > 1) return;
  ignoreClick = false;
  get("tips").hidden = true;
  cancelAnimationFrame(animation);
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  // Capture on the tile to preserve click / double-click target.
  const node = e.target.closest(".tile") || surface;
  node.setPointerCapture(e.pointerId);
  drag = { x: e.clientX, y: e.clientY, left: camera.x, top: camera.y };
  if (pointers.size === 2) {
    pinching = true;
    clearTimeout(clickTimer);
    ignoreClick = true;
  }
});
surface.addEventListener("pointermove", (e) => {
  if (!pointers.has(e.pointerId)) return;
  const previous = pointers.size === 2 ? pair() : null;
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (previous) {
    const next = pair();
    const s = clamp((camera.s * next.d) / previous.d, 0.0001, 5);
    frameTarget = null;
    move({
      x: next.x + ((camera.x - previous.x) * s) / camera.s,
      y: next.y + ((camera.y - previous.y) * s) / camera.s,
      s,
    });
  } else if (!pinching && drag) {
    const dx = e.clientX - drag.x,
      dy = e.clientY - drag.y;
    if (!ignoreClick && Math.hypot(dx, dy) < 4) return;
    ignoreClick = true;
    clearTimeout(clickTimer);
    surface.classList.add("dragging");
    frameTarget = null;
    move({ x: drag.left + dx, y: drag.top + dy, s: camera.s });
  }
});
function endPointer(e) {
  pointers.delete(e.pointerId);
  if (!pointers.size) {
    pinching = false;
    drag = null;
    surface.classList.remove("dragging");
  }
}
surface.addEventListener("pointerup", endPointer);
surface.addEventListener("pointercancel", endPointer);
surface.addEventListener(
  "wheel",
  (e) => {
    e.preventDefault();
    clearTimeout(clickTimer);
    const delta =
      e.deltaY * (e.deltaMode === 1 ? 14 : e.deltaMode === 2 ? 200 : 1);
    zoom(
      camera.s *
        Math.exp(clamp(-delta * (e.ctrlKey ? 0.009 : 0.002), -0.6, 0.6)),
      e.clientX,
      e.clientY,
    );
  },
  { passive: false },
);
for (const item of items) {
  const tile = element(
    "div",
    null,
    "tile" + (item.kind === "page" ? " card" : ""),
  );
  item.tile = tile;
  tile.dataset.index = item.index;
  tile.dataset.kind = item.kind;
  if (item.no) tile.dataset.no = item.no;
  tile.title = item.name;
  tile.setAttribute("role", "button");
  tile.setAttribute("aria-label", item.name);
  tile.tabIndex = 0;
  Object.assign(tile.style, {
    left: px(item.x),
    top: px(item.y),
    width: px(item.w),
    height: px(item.h),
  });
  tile.append(item.kind === "design" ? guideCard(item) : thumb(item));
  tile.addEventListener("click", (e) => {
    if (panMode || spaceHeld || (e.detail && ignoreClick)) return;
    clearTimeout(clickTimer);
    if (e.detail > 1) return;
    if (
      selection === item &&
      frameTarget?.[0] === item &&
      frameTarget.length === 1
    ) {
      openItem(item);
      return;
    }
    if (!e.detail) focusItem(item, false);
    else clickTimer = setTimeout(() => focusItem(item), 225);
  });
  tile.addEventListener("dblclick", () => {
    if (panMode || spaceHeld || ignoreClick) return;
    clearTimeout(clickTimer);
    openItem(item);
  });
  tile.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      e.stopPropagation();
      openItem(item);
    }
  });
}
surface.addEventListener("click", (e) => {
  if (e.target === surface && !ignoreClick) {
    select(null);
    paint();
  }
});
// Map space is independent from the current filter and zoom.
const mapCanvas = get("map").querySelector("canvas");
const world = bounds(items);
const scaleMap = Math.min(
  (mapCanvas.width - 32) / world.w,
  (mapCanvas.height - 24) / world.h,
);
const originX = (mapCanvas.width - world.w * scaleMap) / 2 - world.x * scaleMap;
const originY =
  (mapCanvas.height - world.h * scaleMap) / 2 - world.y * scaleMap;
function drawMap() {
  if (get("map").hidden) return;
  const ctx = mapCanvas.getContext("2d");
  ctx.clearRect(0, 0, mapCanvas.width, mapCanvas.height);
  for (const i of items) {
    ctx.fillStyle =
      i === selection
        ? "white"
        : !visible.includes(i)
          ? "#383a42"
          : i.group >= 0
            ? color(i.group)
            : "#717682";
    ctx.fillRect(
      originX + i.x * scaleMap,
      originY + i.y * scaleMap,
      i.w * scaleMap,
      i.h * scaleMap,
    );
  }
  const v = viewport();
  const m = scaleMap / camera.s;
  const x = originX + (v.x - camera.x) * m,
    y = originY + (v.y - camera.y) * m;
  ctx.fillStyle = "#c5dfff29";
  ctx.strokeStyle = "#e6eeff";
  ctx.lineWidth = 2;
  ctx.fillRect(x, y, v.w * m, v.h * m);
  ctx.strokeRect(x, y, v.w * m, v.h * m);
}
function mapJump(e) {
  const r = mapCanvas.getBoundingClientRect(),
    v = viewport();
  const x =
    (((e.clientX - r.left) * mapCanvas.width) / r.width - originX) / scaleMap;
  const y =
    (((e.clientY - r.top) * mapCanvas.height) / r.height - originY) / scaleMap;
  frameTarget = null;
  move({
    x: v.x + v.w / 2 - x * camera.s,
    y: v.y + v.h / 2 - y * camera.s,
    s: camera.s,
  });
}
mapCanvas.addEventListener("pointerdown", (e) => {
  mapCanvas.setPointerCapture(e.pointerId);
  mapJump(e);
});
mapCanvas.addEventListener("pointermove", (e) => {
  if (mapCanvas.hasPointerCapture(e.pointerId)) mapJump(e);
});
click("mapToggle", () => {
  get("map").hidden = !get("map").hidden;
  pressed(get("mapToggle"), !get("map").hidden);
  drawMap();
});
