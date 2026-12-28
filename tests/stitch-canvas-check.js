// Runs inside the actual offline reader in a smoke build. No model, network,
// developer ZIP, workspace path or downloaded script is involved.
(() => {
  if (window.__qaResult) return window.__qaResult;
  if (window.__checkingCanvas) return null;
  window.__checkingCanvas = true;
  const get = (id) => document.getElementById(id);
  const all = (selector, root = document) => [
    ...root.querySelectorAll(selector),
  ];
  const click = (id) => get(id).click();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const seen = {
    pages: 0,
    photos: 0,
    flows: 0,
    guides: 0,
    links: 0,
    keyLinks: 0,
    controls: 0,
    illustrations: 0,
    fonts: 0,
    compared: 0,
    checked: 0,
  };
  const ok = (value, label) => {
    if (!value)
      throw Error(
        label + " at page " + (get("position")?.textContent || "overview"),
      );
    seen.checked++;
  };
  async function live() {
    const f = get("stage").querySelector("iframe");
    ok(
      f?.getAttribute("sandbox") === "allow-same-origin",
      "unexpected iframe policy",
    );
    const deadline = performance.now() + 5500;
    while (!f.dataset.ready && performance.now() < deadline) await sleep(15);
    const d = f.contentDocument;
    ok(
      f.dataset.ready &&
        d?.body?.textContent.trim() &&
        d.readyState === "complete",
      "page loaded",
    );
    ok(
      !d.querySelector(
        "script,object,embed,iframe,form,[href],[onclick],[onerror],[onload],[srcset]",
      ),
      "active markup",
    );
    return d;
  }
  function contained(node) {
    const b = node.getBoundingClientRect();
    return (
      b.width > 1 &&
      b.height > 1 &&
      b.left >= -1 &&
      b.right <= innerWidth + 1 &&
      b.top >= -1 &&
      b.bottom <= innerHeight + 1
    );
  }
  function overlaps(a, b) {
    a = a.getBoundingClientRect();
    b = b.getBoundingClientRect();
    return (
      a.top < b.bottom - 1 &&
      a.bottom > b.top + 1 &&
      a.left < b.right - 1 &&
      a.right > b.left + 1
    );
  }
  function open(node) {
    node.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    ok(!get("detail").hidden && get("overview").hidden, "detail failed");
  }
  async function run() {
    ok(get("overview")?.dataset.canvas === "2", "canvas format");
    click("allTypes");
    const cards = all("#pages .card").sort(
      (a, b) => Number(a.dataset.no) - Number(b.dataset.no),
    );
    const refs = all('#pages .tile[data-kind="image"]');
    const guides = all('#pages .tile[data-kind="design"]');
    const images = all("#pages img");
    await Promise.all(images.map((i) => i.decode()));
    ok(
      images.length === cards.length + refs.length &&
        images.every((i) => i.naturalWidth > 0 && i.naturalHeight > 0),
      "image decoding",
    );
    ok(all("#pages .tile").every(contained), "fit complete board");
    ok(
      all("#captions .flow:not([hidden])").every(
        (label) => !all(".tile").some((tile) => overlaps(label, tile)),
      ),
      "label overlaps a tile",
    );
    click("grid");
    ok(
      !get("gridView").hidden &&
        all("#gridView button").length ===
          cards.length + refs.length + guides.length,
      "grouped cards",
    );
    all("#gridView button")[0].click();
    ok(!get("detail").hidden, "grid opens page");
    click("back");
    ok(!get("gridView").hidden, "return to cards");
    click("grid");
    ok(
      get("gridView").hidden && all("#pages .selected").length === 1,
      "grid selection returns to camera",
    );
    click("fit");
    const start = get("pages").style.transform;
    get("surface").dispatchEvent(
      new WheelEvent("wheel", {
        deltaY: -127,
        clientX: 210,
        clientY: 310,
        bubbles: true,
      }),
    );
    ok(start !== get("pages").style.transform, "wheel zoom");
    click("fit");
    ok(start === get("pages").style.transform, "reset camera");
    click("mapToggle");
    ok(!get("map").hidden, "navigation map");
    click("mapToggle");
    for (const b of all("#flows button").slice(1)) {
      b.click();
      ok(
        all(".card").length > 0 && b.getAttribute("aria-pressed") === "true",
        "flow filter",
      );
      seen.flows++;
    }
    click("fit");
    click("find");
    get("search").value = cards[0].title;
    get("search").dispatchEvent(new Event("input"));
    ok(
      all(".card").includes(cards[0]) && get("results").childElementCount > 0,
      "search current page",
    );
    click("closeMenu");
    click("fit");
    for (const item of refs) {
      open(item);
      const im = get("stage").querySelector("img");
      await im.decode();
      ok(im.naturalWidth > 0 && contained(im), "reference");
      seen.photos++;
      click("back");
    }
    for (const note of guides) {
      open(note);
      ok(
        get("notes").querySelector("pre")?.textContent &&
          !get("notes").querySelector("iframe,script"),
        "guide text",
      );
      seen.guides++;
      click("back");
    }
    for (const tile of cards) {
      tile.click();
      ok(tile.classList.contains("selected"), "single click");
      open(tile);
      if (get("live").getAttribute("aria-pressed") !== "true") click("live");
      const d = await live();
      ok(
        !overlaps(get("position").parentElement, get("modes")),
        "toolbar overlap",
      );
      const number = tile.dataset.no;
      ok(get("position").textContent.startsWith(number + " / "), "page order");
      ok(d.body.offsetWidth > 10 && d.body.offsetHeight > 10, "blank body");
      await d.fonts.ready;
      const symbols = d.querySelector(".material-symbols-outlined");
      if (symbols) {
        const family = d.defaultView.getComputedStyle(symbols).fontFamily;
        ok(
          family.includes("Material Symbols") &&
            Array.from(d.fonts).some(
              (f) =>
                f.family.includes("Material Symbols") && f.status === "loaded",
            ),
          "icon font",
        );
        seen.fonts++;
      }
      for (const i of d.images) {
        await i.decode();
        ok(
          i.src.startsWith("data:image/png") && i.naturalHeight > 1,
          "local media",
        );
        seen.illustrations++;
      }
      const controls = all("[data-to]", d).map((el) => el.dataset.to);
      const nav = all("#destinations button").map((el) => el.dataset.to);
      ok(
        nav.every((t) => controls.includes(t)) &&
          controls.every((t) => nav.includes(t)),
        "missing destinations",
      );
      const disclosure = d.querySelector("button.item-detail-toggle");
      if (disclosure) {
        const before = disclosure.getAttribute("aria-expanded");
        disclosure.click();
        ok(before !== disclosure.getAttribute("aria-expanded"), "disclosure");
        disclosure.click();
        seen.controls++;
      }
      for (const [k, target] of controls.entries()) {
        const source = get("stage").querySelector("iframe").contentDocument;
        all("[data-to]", source)[k].click();
        ok(
          get("position").textContent.startsWith(target + " / ") &&
            !get("previousLink").hidden,
          "link " + target,
        );
        await live();
        click("previousLink");
        ok(get("position").textContent.startsWith(number + " / "), "return");
        await live();
        seen.links++;
      }
      const keys = all(
        'article[data-to][tabindex="0"]',
        get("stage").querySelector("iframe").contentDocument,
      ).map((el) => el.dataset.to);
      for (const [index, target] of keys.entries()) {
        const from = get("stage").querySelector("iframe").contentDocument;
        const entry = all('article[data-to][tabindex="0"]', from)[index];
        entry.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Enter",
            bubbles: true,
            cancelable: true,
          }),
        );
        ok(
          get("position").textContent.startsWith(target + " / "),
          "keyboard link " + target,
        );
        await live();
        click("previousLink");
        await live();
        seen.keyLinks++;
      }
      click("compare");
      await live();
      const original = get("stage").querySelector("img");
      await original.decode();
      ok(
        original.naturalWidth > 0 &&
          all("#stage figure").length === 2 &&
          contained(original),
        "original comparison",
      );
      seen.compared++;
      click("source");
      ok(
        get("notes").querySelector("pre")?.textContent.length > 0 &&
          !get("notes").querySelector("script"),
        "inert source",
      );
      click("html");
      ok(
        get("stage").querySelector("iframe")?.getAttribute("sandbox") === "",
        "static sandbox",
      );
      click("back");
      seen.pages++;
    }
    click("fit");
    ok(
      !get("overview").hidden &&
        get("detail").hidden &&
        !get("stage").children.length,
      "clean close",
    );
    return seen;
  }
  run()
    .then((r) => (window.__qaResult = r))
    .catch((e) => (window.__qaResult = { error: String(e), ...seen }));
  return null;
})();
