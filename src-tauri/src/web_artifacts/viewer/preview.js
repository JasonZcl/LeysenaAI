const overview = get("overview"),
  detail = get("detail"),
  stage = get("stage");
const modes = ["live", "image", "compare", "html", "source"];
let current = null,
  mode = "live",
  actual = false,
  trail = [],
  lastCameraSize = [innerWidth, innerHeight];
function detailItems(item) {
  if (item.kind === "design") return notes;
  if (item.kind === "image") return photos;
  return pages;
}
function openItem(item, view) {
  if (!item) return;
  clearTimeout(clickTimer);
  cancelAnimationFrame(animation);
  closeMenu();
  get("tips").hidden = true;
  if (!current) trail = [];
  current = item;
  mode =
    item.kind === "page"
      ? view || (layout?.style ? "live" : "image")
      : item.kind === "image"
        ? "image"
        : "guide";
  actual = false;
  overview.hidden = true;
  detail.hidden = false;
  renderDetail();
  get("back").focus({ preventScroll: true });
}
function closeDetail() {
  current = null;
  trail = [];
  stage.replaceChildren();
  get("notes").replaceChildren();
  detail.hidden = true;
  overview.hidden = false;
  get("notice").hidden = true;
  if (innerWidth !== lastCameraSize[0] || innerHeight !== lastCameraSize[1])
    onResize();
  (gridMode ? gridView : surface).focus({ preventScroll: true });
}
function navigate(item) {
  if (item === current) return;
  trail.push({ item: current, mode });
  if (trail.length > 100) trail.shift();
  openItem(item, mode === "compare" ? "compare" : "live");
}
function goBack() {
  const prev = trail.pop();
  if (prev) openItem(prev.item, prev.mode);
}
function step(delta) {
  if (!current) return;
  const list = detailItems(current);
  const index = (list.indexOf(current) + delta + list.length) % list.length;
  trail = [];
  openItem(list[index], mode);
}
function switchMode(view) {
  if (!current || current.kind !== "page") return;
  if (mode === view) return;
  mode = view;
  actual = false;
  renderDetail();
}
function drawPaper(view, parent) {
  const figure = element("figure");
  const box = element("div", null, "paper");
  const image = view === "image";
  const piece = image
    ? thumb(current)
    : mountPrototype(current, view === "live");
  if (image) piece.alt = current.name;
  if (mode === "compare")
    figure.append(element("figcaption", image ? "设计原图" : "交互预览"));
  box.append(piece);
  figure.append(box);
  parent.append(figure);
}
function resizePapers() {
  if (!current || stage.hidden) return;
  const wrap = stage.firstElementChild;
  const sideBySide = mode === "compare",
    columns = sideBySide ? 2 : 1;
  const padding = parseFloat(getComputedStyle(stage).paddingLeft);
  const gap = sideBySide ? parseFloat(getComputedStyle(wrap).columnGap) : 0;
  const w = Math.max(70, (stage.clientWidth - 2 * padding - gap) / columns);
  const h = Math.max(
    80,
    stage.clientHeight - 2 * padding - (sideBySide ? 31 : 0),
  );
  const native = current.data.image ? dimensions(current.data.image) : current;
  const width =
    current.kind === "image" && native.w > 30 ? native.w : current.w;
  const height =
    current.kind === "image" && native.h > 30 ? native.h : current.h;
  const s = actual ? 1 : Math.min(w / width, h / height, 1.4);
  for (const paper of wrap.querySelectorAll(".paper")) {
    paper.style.width = px(Math.ceil(width * s));
    paper.style.height = px(Math.ceil(height * s));
    const frame = paper.querySelector("iframe");
    if (frame)
      Object.assign(frame.style, {
        width: px(width),
        height: px(height),
        transform: "scale(" + s + ")",
      });
  }
  get("size").textContent = actual ? "适应窗口" : "实际大小";
  get("status").textContent =
    width +
    " × " +
    height +
    "  ·  " +
    Math.round(s * 100) +
    "%" +
    (!layout && current.kind === "page" && mode !== "image"
      ? "  ·  未提供离线主题"
      : "");
}
function renderDetail() {
  const page = current.kind === "page";
  const license = current.kind === "license";
  const group = license ? [current] : detailItems(current);
  const text = current.kind === "design" || license || mode === "source";
  const dest = page ? targets.get(current) : [];
  get("name").textContent = current.name;
  get("name").title = current.name;
  get("position").textContent =
    group.indexOf(current) + 1 + " / " + group.length;
  get("position").parentElement.hidden = group.length < 2;
  get("modes").hidden = !page;
  get("previousLink").hidden = !trail.length;
  get("destinations").hidden = true;
  get("destinations").replaceChildren();
  get("routes").hidden = !dest.length || text || mode === "html";
  get("routes").textContent = "可跳转 " + dest.length;
  for (const item of dest) {
    const b = element("button", pad(item.no) + "  " + item.name);
    b.dataset.to = item.no;
    b.onclick = () => navigate(item);
    get("destinations").append(b);
  }
  for (const id of modes) pressed(get(id), mode === id);
  get("size").hidden = text;
  get("notes").hidden = !text;
  get("notes").replaceChildren();
  stage.hidden = text;
  stage.replaceChildren();
  if (text) {
    if (current.kind === "design") get("notes").append(guideCard(current));
    get("notes").append(
      element("pre", page ? current.data.body : current.data.text),
    );
    get("notes").scrollTop = 0;
    get("status").textContent = page
      ? current.path + "  ·  本次导出原始 HTML"
      : current.path;
    return;
  }
  const wrap = element("div");
  if (mode === "compare") {
    drawPaper("live", wrap);
    drawPaper("image", wrap);
  } else drawPaper(mode, wrap);
  stage.append(wrap);
  stage.scrollTop = 0;
  stage.scrollLeft = 0;
  resizePapers();
}
click("licenses", () =>
  openItem({
    kind: "license",
    name: "字体与样式许可",
    data: { text: layout.licenses },
    path: "离线主题",
  }),
);
click("back", closeDetail);
for (const id of modes) click(id, () => switchMode(id));
click("prev", () => step(-1));
click("next", () => step(1));
click("previousLink", goBack);
click(
  "routes",
  () => (get("destinations").hidden = !get("destinations").hidden),
);
click("size", () => {
  actual = !actual;
  resizePapers();
});
document.addEventListener("pointerdown", (e) => {
  if (!e.target.closest("#routes,#destinations"))
    get("destinations").hidden = true;
  if (!e.target.closest("#help,#tips")) get("tips").hidden = true;
});
function arrow(delta) {
  if (current) {
    step(delta);
    return;
  }
  const list = ordered.filter((i) => visible.includes(i));
  if (!list.length) return;
  const idx = selection ? list.indexOf(selection) : delta > 0 ? -1 : 0;
  focusItem(list[(idx + delta + list.length) % list.length]);
}
function shortcut(e) {
  if (e.defaultPrevented || e.isComposing) return;
  const key = e.key.toLowerCase();
  if (key === "escape") {
    if (!get("destinations").hidden) get("destinations").hidden = true;
    else if (current) closeDetail();
    else if (!get("directory").hidden) closeMenu();
    else if (!get("tips").hidden) get("tips").hidden = true;
    else reset(true);
    e.preventDefault();
    return;
  }
  if (current && key === "arrowleft" && e.altKey) {
    goBack();
    e.preventDefault();
    return;
  }
  if (!current && (e.metaKey || e.ctrlKey) && key === "k") {
    openMenu(true);
    e.preventDefault();
    return;
  }
  if (
    e.target.matches("input,textarea,select") ||
    e.ctrlKey ||
    e.metaKey ||
    e.altKey
  )
    return;
  if (
    (key === "enter" || key === " ") &&
    e.target.closest("button") &&
    e.target.matches(":focus-visible")
  )
    return;
  if (!get("directory").hidden) return;
  if (key === "arrowright" || key === "arrowleft") {
    arrow(key === "arrowright" ? 1 : -1);
    e.preventDefault();
    return;
  }
  if (current) return;
  if (key === "g") {
    get("grid").click();
    e.preventDefault();
    return;
  }
  if (gridMode && !["enter", "/", "f", "0"].includes(key)) return;
  if (key === " ") {
    spaceHeld = true;
    tool(panMode);
  } else if (key === "v") tool(false);
  else if (key === "h") tool(true);
  else if (key === "m") get("mapToggle").click();
  else if (key === "f" || key === "/") openMenu(true);
  else if (key === "?") get("help").click();
  else if (key === "0") reset(true);
  else if (key === "1") zoom(1);
  else if (key === "+" || key === "=") get("plus").click();
  else if (key === "-") get("minus").click();
  else if (key === "enter") get("play").click();
  else return;
  e.preventDefault();
}
function releaseSpace() {
  spaceHeld = false;
  tool(panMode);
}
addEventListener("keydown", shortcut);
addEventListener("keyup", (e) => {
  if (e.key === " ") releaseSpace();
});
addEventListener("blur", releaseSpace);
function onResize() {
  if (current) {
    resizePapers();
    return;
  }
  lastCameraSize = [innerWidth, innerHeight];
  if (frameTarget) frame(frameTarget);
  else paint();
}
addEventListener("resize", onResize);
setView();
