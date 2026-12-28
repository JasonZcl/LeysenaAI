(() => {
  "use strict";
  const get = (id) => document.getElementById(id);
  const data = JSON.parse(get("data").textContent);
  get("data").remove();
  const sort = new Intl.Collator(undefined, { numeric: true });
  data.pages.sort((a, b) => sort.compare(a.name, b.name));
  let pages = data.pages;
  const images = data.pages.filter((p) => p.image).length;
  let section = "screens";
  let board = images >= 4;
  const modes = ["image", "html", "source"];
  let current = 0;
  let mode = images ? "image" : "html";
  let matches = [];
  let savedY = 0;
  const surface = get("surface");
  const cards = get("pages");
  const activeBoard = () =>
    board && section !== "guide" && matches.length && !get("overview").hidden;
  let offsetX = 0,
    offsetY = 0,
    scale = 1;
  const paint = () => {
    const edge = 48;
    offsetX = Math.max(
      edge - cards.offsetWidth * scale,
      Math.min(offsetX, surface.clientWidth - edge),
    );
    offsetY = Math.max(
      edge - cards.offsetHeight * scale,
      Math.min(offsetY, surface.clientHeight - edge),
    );
    cards.style.transform =
      "translate(" + offsetX + "px," + offsetY + "px) scale(" + scale + ")";
    get("zoom").textContent = Math.round(scale * 100) + "%";
  };
  const fit = () => {
    if (!activeBoard() || !surface.clientHeight || !surface.clientWidth) return;
    const width = surface.clientWidth,
      height = Math.max(100, surface.clientHeight - 58);
    const columns = Math.min(
      matches.length,
      Math.max(
        1,
        Math.round(Math.sqrt((matches.length * width * 1.75) / height)),
      ),
    );
    cards.style.gridTemplateColumns = "repeat(" + columns + ",224px)";
    scale = Math.max(
      0.06,
      Math.min(
        1,
        (width - 32) / cards.offsetWidth,
        (height - 26) / cards.offsetHeight,
      ),
    );
    offsetX = (width - cards.offsetWidth * scale) / 2;
    offsetY = (height - cards.offsetHeight * scale) / 2;
    paint();
  };
  const zoom = (
    factor,
    x = surface.clientWidth / 2,
    y = surface.clientHeight / 2,
  ) => {
    if (!activeBoard()) return;
    const next = Math.min(3, Math.max(0.06, scale * factor));
    offsetX = x - ((x - offsetX) * next) / scale;
    offsetY = y - ((y - offsetY) * next) / scale;
    scale = next;
    paint();
  };
  get("fit").onclick = fit;
  get("plus").onclick = () => zoom(1.25);
  get("minus").onclick = () => zoom(0.8);
  surface.addEventListener(
    "wheel",
    (e) => {
      if (!activeBoard() || !e.deltaY) return;
      e.preventDefault();
      const rect = surface.getBoundingClientRect();
      zoom(
        Math.exp(-Math.sign(e.deltaY) * 0.19),
        e.clientX - rect.left,
        e.clientY - rect.top,
      );
    },
    { passive: false },
  );
  let pointer;
  surface.onpointerdown = (e) => {
    if (
      !activeBoard() ||
      !e.isPrimary ||
      e.button !== 0 ||
      e.target.closest("#boardTools")
    )
      return;
    pointer = {
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      left: offsetX,
      top: offsetY,
    };
  };
  surface.onpointermove = (e) => {
    if (pointer?.id !== e.pointerId || !e.buttons) return;
    const x = e.clientX - pointer.x,
      y = e.clientY - pointer.y;
    if (!pointer.moved && Math.hypot(x, y) < 5) return;
    if (!pointer.moved) surface.setPointerCapture(e.pointerId);
    pointer.moved = true;
    offsetX = pointer.left + x;
    offsetY = pointer.top + y;
    paint();
  };
  surface.onpointerup =
    surface.onpointercancel =
    surface.onlostpointercapture =
      (e) => {
        if (pointer?.id === e.pointerId) pointer = undefined;
      };
  window.addEventListener("resize", fit);
  const image = (p) => {
    const el = document.createElement("img");
    el.alt = p.title || p.name;
    el.src = "data:image/png;base64," + p.image;
    return el;
  };
  const render = () => {
    const page = pages[current];
    if (!page.body && page.image) mode = "image";
    if (!page.image && mode === "image") mode = "html";
    for (const id of modes)
      get(id).setAttribute("aria-pressed", String(id === mode));
    const index = matches.indexOf(current);
    get("name").textContent = page.title || page.name;
    get("name").title = page.name;
    get("image").hidden = !page.image;
    get("html").hidden = get("source").hidden = !page.body;
    get("size").hidden = mode !== "image";
    get("size").textContent = "原始大小";
    get("status").textContent =
      mode === "image" ? "设计原图" : mode === "html" ? "静态渲染" : "原始文件";
    get("position").textContent = index + 1 + " / " + matches.length;
    get("prev").disabled = index <= 0;
    get("next").disabled = index >= matches.length - 1;
    const stage = get("stage");
    stage.replaceChildren();
    stage.scrollTop = stage.scrollLeft = 0;
    if (mode === "image") {
      stage.appendChild(image(page));
    } else if (mode === "source") {
      const pre = document.createElement("pre");
      pre.textContent = page.body;
      stage.appendChild(pre);
    } else {
      const frame = document.createElement("iframe");
      frame.setAttribute("sandbox", "");
      frame.referrerPolicy = "no-referrer";
      frame.title = page.title || page.name;
      frame.srcdoc =
        "<!doctype html><meta charset=\"utf-8\"><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-src 'none'\">" +
        page.body;
      stage.appendChild(frame);
    }
  };
  const show = (index) => {
    if (!get("overview").hidden) savedY = window.scrollY;
    current = index;
    get("overview").hidden = true;
    get("detail").hidden = false;
    render();
  };
  const grid = () => {
    const query = get("search").value.toLowerCase().trim();
    matches = [];
    const guide = section === "guide";
    const ref = section === "references";
    for (const key of ["screens", "references", "guide"])
      get(key).setAttribute("aria-pressed", String(section === key));
    get("layout").setAttribute("aria-pressed", String(board));
    get("layoutLabel").textContent = board ? "卡片" : "画布";
    get("layout").hidden = guide;
    get("overview").dataset.board = String(board && !guide);
    get("search").hidden = guide;
    get("notes").hidden = !guide;
    get("boardTools").hidden = guide || !board;
    cards.replaceChildren();
    cards.style.removeProperty("transform");
    cards.style.removeProperty("grid-template-columns");
    cards.hidden = guide;
    get("empty").hidden = true;
    if (guide) {
      get("count").textContent = "设计规范";
      return;
    }
    pages = ref ? data.references : data.pages;
    pages.forEach((page, index) => {
      if (!(page.name + " " + (page.title || "")).toLowerCase().includes(query)) return;
      matches.push(index);
      const card = document.createElement("button");
      card.className = "card";
      card.title = page.name;
      const thumb = document.createElement("div");
      if (page.image) {
        const img = image(page);
        img.loading = board ? "eager" : "lazy";
        img.draggable = false;
        thumb.appendChild(img);
      } else thumb.textContent = String(index + 1).padStart(2, "0");
      const label = document.createElement("b");
      label.textContent =
        page.title || (ref ? "参考图 " + (index + 1) : page.name);
      const sub = document.createElement("small");
      sub.textContent = String(index + 1).padStart(2, "0") + " · " + page.name;
      card.append(thumb, label, sub);
      card.onclick = () => show(index);
      get("pages").appendChild(card);
    });
    get("empty").hidden = !!matches.length;
    get("count").textContent =
      (query ? matches.length + " / " : "") +
      pages.length +
      (ref ? " 张参考图" : " 个页面");
    get("boardTools").hidden = !activeBoard();
    if (activeBoard()) fit();
  };
  get("screens").textContent = "页面 " + data.pages.length;
  get("references").textContent = "参考图 " + data.references.length;
  get("references").hidden = !data.references.length;
  get("guide").hidden = !data.notes.length;
  for (const note of data.notes) {
    const heading = document.createElement("h2");
    heading.textContent = note.name;
    const pre = document.createElement("pre");
    pre.textContent = note.text;
    get("notes").append(heading, pre);
  }
  for (const key of ["screens", "references", "guide"])
    get(key).onclick = () => {
      if (section === key) return;
      section = key;
      get("search").value = "";
      grid();
      window.scrollTo(0, 0);
    };
  get("layout").onclick = () => {
    board = !board;
    grid();
    window.scrollTo(0, 0);
  };
  get("search").oninput = grid;
  get("back").onclick = () => {
    get("stage").replaceChildren();
    get("detail").hidden = true;
    get("overview").hidden = false;
    window.scrollTo(0, savedY);
    get("pages").children[matches.indexOf(current)]?.focus({
      preventScroll: true,
    });
  };
  get("prev").onclick = () => show(matches[matches.indexOf(current) - 1]);
  get("next").onclick = () => show(matches[matches.indexOf(current) + 1]);
  get("size").onclick = () => {
    const wide = get("stage").querySelector("img")?.classList.toggle("wide");
    get("size").textContent = wide ? "适应宽度" : "原始大小";
  };
  for (const id of modes)
    get(id).onclick = () => {
      mode = id;
      render();
    };
  document.addEventListener("keydown", (e) => {
    if (
      get("detail").hidden ||
      e.altKey ||
      e.ctrlKey ||
      e.metaKey ||
      e.isComposing
    )
      return;
    if (e.key === "ArrowLeft") get("prev").click();
    if (e.key === "ArrowRight") get("next").click();
    if (e.key === "Escape") get("back").click();
  });
  grid();
  if (pages.length === 1 && !data.references.length && !data.notes.length)
    show(0);
})();
