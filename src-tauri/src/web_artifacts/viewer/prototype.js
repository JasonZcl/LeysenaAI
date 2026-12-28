// Interpret only literal local destinations. No site script, inline handler,
// iframe, external resource, form submission or link survives in the reader.
const aliases = new Map();
function alias(key, page) {
  if (!key) return;
  key = key.toLowerCase();
  aliases.set(key, aliases.has(key) && aliases.get(key) !== page ? null : page);
}
for (const page of pages) {
  alias(page.alias, page);
  const folder = page.path.split("/").at(-2);
  alias(folder + "/code.html", page);
  alias(folder + ".html", page);
}
function localLinks(value) {
  const list = [];
  for (const m of value.matchAll(
    /(?:^|[\s"'=(])(?:\.\.?\/)*(?:[\w-]+\/)*([\w-]+\.html)(?=[?#"'\s)]|$)/gi,
  )) {
    const key = m[0]
      .replace(/^[\s"'=(]/, "")
      .split("/")
      .slice(-2)
      .join("/")
      .toLowerCase();
    const dest = aliases.get(key) || aliases.get(m[1].toLowerCase());
    if (dest) list.push(dest);
  }
  return list;
}
const targets = new Map(
  pages.map((p) => [
    p,
    [...new Set(localLinks(p.data.body.replace(/&#39;|&apos;|&quot;/g, "'")))],
  ]),
);
function handlers(body) {
  const calls = new Map();
  for (const part of body.matchAll(
    /<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi,
  )) {
    const blocks = part[1].split(/\bfunction\s+([\w$]+)\s*\(/);
    for (let k = 1; k < blocks.length; k += 2) {
      const links = new Set(localLinks(blocks[k + 1]));
      if (links.size === 1) calls.set(blocks[k], [...links][0]);
    }
  }
  return calls;
}
const allowedTags = new Set(
  "main section article header footer aside nav div span p label em i b strong u sup sub br hr a abbr mark small time code pre h1 h2 h3 h4 h5 h6 ul ol li dl dt dd button select optgroup option textarea input img figure figcaption blockquote fieldset legend table thead tbody tr th td tfoot colgroup col caption details summary progress output".split(
    " ",
  ),
);
const allowedAttributes = new Set(
  "class id role lang dir title alt for placeholder disabled checked readonly value selected multiple required min max step maxlength rows cols colspan rowspan width height open hidden tabindex style".split(
    " ",
  ),
);
const omitted = new Set(
  "script style title link meta iframe frame template noscript video audio object embed applet head svg math canvas".split(
    " ",
  ),
);
function prototypeMarkup(page, interactive) {
  const body = page.data.body;
  // A detached template is inert, including images and frames. Rebuild every
  // node using a small HTML vocabulary and serialize the clean tree only.
  const raw = element("template");
  raw.innerHTML = body;
  const calls = handlers(body);
  const clean = element("body");
  const bodyClass = body.match(/<body\b[^>]*?\sclass\s*=\s*(["'])([^"']*)\1/i);
  if (bodyClass) clean.className = bodyClass[2];
  const controls = new Map();
  let count = 0;
  function copy(node, parent, depth) {
    if (depth > 160 || ++count > 42000) return;
    if (node.nodeType === Node.TEXT_NODE) {
      parent.append(document.createTextNode(node.nodeValue));
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE || omitted.has(node.localName))
      return;
    let out = parent;
    if (allowedTags.has(node.localName)) {
      out = element(node.localName);
      for (const { name, value } of node.attributes) {
        if (
          allowedAttributes.has(name) ||
          /^aria-[a-z-]+$/.test(name) ||
          /^data-(?:selected|zone|qty|label-qty|expected|actual|max|status|target|design-text-token|component-(?:type|variant|id))$/.test(
            name,
          )
        )
          out.setAttribute(name, value);
      }
      if (node.localName === "button") out.type = "button";
      if (node.localName === "input") {
        const type = node.getAttribute("type") || "text";
        if (
          !/^(?:text|search|button|range|number|radio|checkbox|date|time|tel)$/i.test(
            type,
          )
        )
          return;
        out.type = type;
        out.autocomplete = "off";
      }
      if (node.localName === "img") {
        const path = (node.getAttribute("src") || "").replace(/^\.\//, "");
        const id = page.data.media?.[path];
        if (Number.isInteger(id) && data.photos?.[id])
          out.src = png(data.photos[id]);
      }
      if (interactive) {
        const command = node.getAttribute("onclick") || "";
        const href = node.getAttribute("href") || "";
        const call = command
          .replace(
            /(?:event\.)?(?:stopPropagation|preventDefault)\(\)\s*;?\s*/g,
            "",
          )
          .match(/^\s*([\w$]+)\s*\(([^)]*)\)/);
        const fn = call?.[1] || "";
        const args = call?.[2] || "";
        const route =
          localLinks(href)[0] || localLinks(command)[0] || calls.get(fn);
        if (route || fn || href || command) {
          const id = String(controls.size);
          controls.set(id, { route, fn, args });
          out.dataset.control = id;
          if (route) {
            out.dataset.to = route.no;
            out.title = "跳转到 " + route.name;
          }
          if (node.localName === "a") out.tabIndex = 0;
        }
      }
      parent.append(out);
    }
    for (const child of node.childNodes) copy(child, out, depth + 1);
  }
  for (const child of raw.content.childNodes) copy(child, clean, 0);
  const css = [...raw.content.querySelectorAll("style")]
    .map((s) => s.textContent)
    .join("\n");
  const base =
    layout?.style ||
    "body{font:14px/1.55 system-ui,sans-serif;margin:16px;color:#111827}img{max-width:100%}button{margin:4px;padding:6px 10px}.hidden{display:none}";
  const style = (
    base +
    "\n" +
    css +
    "\n[data-control]{cursor:pointer}html{scrollbar-width:none}::-webkit-scrollbar{display:none}"
  ).replace(/</g, "\\3c ");
  const policy =
    "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; frame-src 'none'; form-action 'none'; base-uri 'none'";
  const source =
    '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="' +
    policy +
    '"><style>' +
    style +
    "</style></head>" +
    clean.outerHTML +
    "</html>";
  return { source, controls };
}
function mountPrototype(page, interactive) {
  const frame = element("iframe");
  const { source, controls } = prototypeMarkup(page, interactive);
  frame.title = page.name + (interactive ? " · 交互预览" : " · 静态预览");
  frame.setAttribute("sandbox", interactive ? "allow-same-origin" : "");
  frame.setAttribute("referrerpolicy", "no-referrer");
  if (interactive)
    frame.addEventListener("load", () => {
      const doc = frame.contentDocument;
      if (!doc || !doc.body) return;
      frame.dataset.ready = "true";
      doc.addEventListener("submit", (event) => event.preventDefault());
      doc.addEventListener("click", (event) => {
        const button = event.target.closest("[data-control]");
        if (!button) return;
        const action = controls.get(button.dataset.control);
        if (!action) return;
        event.preventDefault();
        if (action.route) navigate(action.route);
        else localControl(doc, button, action);
      });
      doc.addEventListener("keydown", (e) => {
        if (e.key === "Escape" || (e.altKey && e.key === "ArrowLeft")) {
          e.preventDefault();
          if (trail.length) goBack();
          else closeDetail();
          return;
        }
        if (e.target.matches("input,textarea,select")) return;
        if (
          (e.key === "Enter" || e.key === " ") &&
          e.target.matches("[data-control]:not(button)")
        ) {
          e.preventDefault();
          e.target.click();
        } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
          e.preventDefault();
          step(e.key === "ArrowLeft" ? -1 : 1);
        }
      });
    });
  frame.srcdoc = source;
  return frame;
}
// Small, deterministic affordances for common generated components.
// Never execute code read from onclick attributes or simulate a business result.
function localControl(doc, button, { fn, args }) {
  const id = (s) => doc.getElementById(s);
  const key = args.match(/["']([\w-]+)["']/)?.[1];
  const show = (node, on, display = "flex") => {
    if (!node) return;
    node.hidden = !on;
    node.classList.toggle("hidden", !on);
    node.style.setProperty("display", on ? display : "none", "important");
  };
  const toggleSelected = (node, selected) => {
    node.dataset.selected = String(selected);
    node.setAttribute("aria-pressed", String(selected));
    node.style.outline = selected ? "2px solid #4267cb" : "";
    const icon = Array.from(
      node.querySelectorAll(".material-symbols-outlined"),
    ).find((i) => i.textContent.trim().startsWith("check_box"));
    if (icon)
      icon.textContent = selected ? "check_box" : "check_box_outline_blank";
  };
  if (button.getAttribute("role") === "tab" || /^switch\w*Tab$/.test(fn)) {
    for (const tab of doc.querySelectorAll('[role="tab"]')) {
      const active = tab === button;
      tab.setAttribute("aria-selected", String(active));
      tab.tabIndex = active ? 0 : -1;
      tab.style.backgroundColor = active ? "white" : "transparent";
      tab.style.opacity = active ? "1" : ".65";
      const name = tab.id.replace(/^tab-/, "");
      show(
        id(tab.getAttribute("aria-controls") || "panel-" + name),
        active,
        "block",
      );
      show(id("footer-" + name), active);
    }
    return;
  }
  if (/^toggle\w*Detail$/.test(fn)) {
    const box =
      button
        .closest("article,section,li")
        ?.querySelector(".item-detail-body") ||
      id(button.getAttribute("aria-controls"));
    if (box) {
      const expanded = button.getAttribute("aria-expanded") !== "true";
      show(box, expanded, "grid");
      button.setAttribute("aria-expanded", String(expanded));
      const label = button.querySelector(".item-detail-toggle-label");
      const icon = button.querySelector(".item-detail-toggle-icon");
      if (label) label.textContent = expanded ? "收起" : "展开";
      if (icon) icon.textContent = expanded ? "expand_less" : "expand_more";
      return;
    }
  }
  if (/^toggle\w*SelectAll$/.test(fn) && key) {
    const container =
      button.closest("section") || id("zone-" + key) || id("bind-zone-" + key);
    const list = [...(container?.querySelectorAll("[data-selected]") || [])];
    const selectAny = list.some((item) => item.dataset.selected !== "true");
    for (const row of list) toggleSelected(row, selectAny);
    if (list.length) return;
  }
  if (/^toggle\w*Select$/.test(fn)) {
    toggleSelected(button, button.dataset.selected !== "true");
    return;
  }
  if (/^step\w*Qty$/.test(fn)) {
    const value = [...button.parentElement.children].find(
      (el) =>
        el.matches("input[type=number],input[type=text]") ||
        /^\d+$/.test(el.textContent.trim()),
    );
    if (value) {
      const field = value.tagName === "INPUT";
      const prev = Number(field ? value.value : value.textContent);
      const next = clamp(
        prev + (args.includes("-") ? -1 : 1),
        Number(value.min || 0),
        Number(value.max || 99999),
      );
      if (field) value.value = next;
      else value.textContent = String(next);
      return;
    }
  }
  if (/^toggle\w*Collapse$/.test(fn) || button.hasAttribute("aria-expanded")) {
    const zone =
      id(button.getAttribute("aria-controls")) ||
      id("zone-" + key + "-list") ||
      id("bind-zone-" + key + "-list");
    if (zone) {
      const expanded = zone.hidden || zone.classList.contains("hidden");
      show(zone, expanded, "flex");
      button.setAttribute("aria-expanded", String(expanded));
      const chevron = id("chevron-" + key);
      if (chevron)
        chevron.textContent = expanded ? "expand_less" : "expand_more";
      return;
    }
  }
  if (/^(?:open|close)\w+(Modal|Sheet|Dialog)$/.test(fn)) {
    const name = fn
      .replace(/^(?:open|close)/, "")
      .replace(/[A-Z]/g, (v) => "-" + v.toLowerCase())
      .slice(1);
    const panel =
      id(name) ||
      button.closest('[role="dialog"]') ||
      [...doc.querySelectorAll('[role="dialog"]')].find((el) =>
        el.id.endsWith(name),
      );
    if (panel) {
      show(panel, fn.startsWith("open"));
      return;
    }
  }
  notice("此操作依赖原页面脚本，预览中未执行");
}
