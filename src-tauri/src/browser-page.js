// Evaluated once per approved operation, in the dedicated browser window only.
// The host supplies the URL and resolves numeric targets from its last snapshot.
// Never accept model-provided JavaScript, CSS selectors or DOM expressions.
function browserPage(request) {
  "use strict";
  const fail = (error) => ({ ok: false, error });
  const current = () =>
    window === window.top &&
    (location.protocol === "https:" || location.protocol === "http:") &&
    location.href === request.url;
  if (!current()) return fail("page_changed");

  const page = String(performance.timeOrigin);
  const op = request.op;
  if (op === "back" || op === "forward") {
    if (op === "back") history.back();
    else history.forward();
    return { ok: true, requested: op };
  }
  if (op === "reload") {
    location.reload();
    return { ok: true, requested: op };
  }
  if (!document.body || document.readyState === "loading") {
    return fail("page_loading");
  }

  const width = window.innerWidth;
  const height = window.innerHeight;
  if (op === "scroll") {
    if (request.direction !== "up" && request.direction !== "down") {
      return fail("invalid_direction");
    }
    const sign = request.direction === "down" ? 1 : -1;
    // Prefer the central scrollable panel of a single-page application.
    let node = document.elementFromPoint(width / 2, height / 2);
    while (node && node !== document.body && node !== document.documentElement) {
      const overflow = getComputedStyle(node).overflowY;
      const remaining = sign > 0
        ? node.scrollHeight - node.clientHeight - node.scrollTop
        : node.scrollTop;
      if (/^(auto|scroll|overlay)$/.test(overflow) && remaining > 1 && node.clientHeight > 100) {
        node.scrollBy({ top: sign * Math.floor(node.clientHeight * 0.8), behavior: "instant" });
        return { ok: true, requested: op, direction: request.direction };
      }
      node = node.parentElement;
    }
    window.scrollBy({ top: sign * Math.floor(height * 0.8), behavior: "instant" });
    return { ok: true, requested: op, direction: request.direction };
  }
  if (!["snapshot", "login", "click", "fill", "download", "save_html"].includes(op)) return fail("unsupported_operation");

  const hidden = '[hidden],[inert],[aria-hidden="true"],script,style,noscript,template';
  const excludedText = `${hidden},input,textarea,select,option,[contenteditable]:not([contenteditable="false"])`;
  const sensitive = /password|passcode|passwd|one.time|verification.code|auth.code|security.code|credit.card|card.number|cc.number|cc.csc|cc.exp|cvv|cvc|private.key|api.key|secret|token|\botp\b|密码|口令|验证码|校验码|安全码|银行卡|信用卡|密钥|私钥|令牌/i;
  const clean = (value, max) => String(value || "")
    .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, " ")
    .replace(/\s+/g, " ").trim().slice(0, max);
  const intersects = (rect) => rect.width > 0 && rect.height > 0 &&
    rect.bottom > 0 && rect.right > 0 && rect.top < height && rect.left < width;
  const visible = (element) => {
    if (!element || !element.isConnected || element.closest(hidden)) return false;
    const style = getComputedStyle(element);
    if (style.display === "none" || style.visibility !== "visible" || Number(style.opacity) === 0) return false;
    if (typeof element.checkVisibility === "function" &&
        !element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
    return intersects(element.getBoundingClientRect());
  };
  const sensitiveField = (element) => {
    if (element instanceof HTMLInputElement && !["text", "search", "button", "submit", "checkbox", "radio"].includes(element.type)) return true;
    const metadata = ["type", "name", "id", "autocomplete", "placeholder", "aria-label", "title"]
      .map((name) => element.getAttribute(name) || "").join(" ");
    if (sensitive.test(metadata)) return true;
    if (element.labels && Array.from(element.labels).some((label) => sensitive.test(label.innerText || ""))) return true;
    return false;
  };
  const secretForm = () => Array.from(document.querySelectorAll(
    'input[type="password"],input[autocomplete="one-time-code"],input[autocomplete="current-password"]'
  )).some(visible);
  if (op === "login" && secretForm()) return fail("login_pending");
  if (op === "save_html") {
    if (request.page !== page) return fail("page_changed");
    // Export an inert approximation of a standalone preview. Never serialize
    // outerHTML, scripts, form state, URLs, CSS rules or hidden DOM content.
    if (secretForm() || Array.from(document.querySelectorAll(
      'iframe,canvas,object,embed,[contenteditable="true"],[role="application"]'
    )).some(visible)) return fail("not_standalone");
    const styles = [
      "display", "position", "top", "left", "right", "bottom", "box-sizing",
      "width", "height", "margin", "padding", "border", "border-radius",
      "background-color", "color", "font-family", "font-size", "font-weight",
      "line-height", "text-align", "white-space", "flex-direction", "flex-wrap",
      "align-items", "justify-content", "grid-template-columns", "gap", "box-shadow",
    ];
    const tags = new Set(["main", "section", "article", "header", "footer", "nav", "aside",
      "div", "span", "p", "h1", "h2", "h3", "h4", "h5", "h6", "strong", "em",
      "b", "i", "ul", "ol", "li", "pre", "code", "blockquote", "table", "thead",
      "tbody", "tr", "td", "th"]);
    const nodes = [];
    let size = 0;
    const collect = (element, depth) => {
      if (depth > 60 || nodes.length >= 5000 || size > 3000000) return false;
      if (element.nodeType === Node.TEXT_NODE) {
        if (element.nodeValue.trim()) {
          nodes.push({ text: element.nodeValue });
          size += element.nodeValue.length;
        }
        return true;
      }
      if (!(element instanceof HTMLElement) || element.matches(
        excludedText + ",form,noscript,template,link,meta,base,head,iframe,object,embed"
      )) return true;
      const style = getComputedStyle(element);
      if (style.display === "none" || style.visibility !== "visible" || Number(style.opacity) === 0 ||
          !element.getClientRects().length && style.display !== "contents") return true;
      const tag = tags.has(element.localName) ? element.localName :
        style.display === "inline" ? "span" : "div";
      const css = styles.map((key) => {
        const value = style.getPropertyValue(key);
        return value && !/url\s*\(|[;{}<>\\]/i.test(value) ? key + ":" + value : "";
      }).filter(Boolean).join(";");
      nodes.push({ tag, css });
      size += css.length;
      for (const child of element.childNodes) if (!collect(child, depth + 1)) return false;
      nodes.push({ end: true });
      return true;
    };
    if (!collect(document.body, 0)) return fail("too_large");
    if (!current()) return fail("page_changed");
    return { ok: true, requested: op, nodes };
  }
  const selector = [
    "a[href]", "button", "input", "textarea", "summary",
    '[role="button"]', '[role="link"]', '[role="tab"]', '[role="menuitem"]',
    '[role="checkbox"]', '[role="radio"]', '[role="switch"]',
  ].join(",");
  const controls = document.querySelectorAll(selector);
  const describe = (element, index) => {
    if (!(element instanceof HTMLElement) || !visible(element) ||
        element.matches(":disabled") || element.closest('[aria-disabled="true"]') ||
        element.isContentEditable || sensitiveField(element)) return null;
    const rect = element.getBoundingClientRect();
    const x = (Math.max(0, rect.left) + Math.min(width, rect.right)) / 2;
    const y = (Math.max(0, rect.top) + Math.min(height, rect.bottom)) / 2;
    const hit = document.elementFromPoint(x, y);
    if (!hit || !element.contains(hit) || getComputedStyle(element).pointerEvents === "none") return null;
    const input = element instanceof HTMLInputElement;
    const textarea = element instanceof HTMLTextAreaElement;
    const editable = (textarea || (input && ["text", "search"].includes(element.type))) && !element.readOnly;
    let role = element.getAttribute("role");
    if (!role) {
      if (element instanceof HTMLAnchorElement) role = "link";
      else if (textarea || (input && ["text", "search"].includes(element.type))) role = "textbox";
      else if (input && ["checkbox", "radio"].includes(element.type)) role = element.type;
      else role = "button";
    }
    // Do not read input values, editor contents or hidden form fields.
    const label = clean(element.getAttribute("aria-label") ||
      ((!input && !textarea && !element.querySelector(excludedText)) ? element.innerText : "") ||
      element.getAttribute("placeholder") || element.getAttribute("title") ||
      element.querySelector("img[alt]")?.getAttribute("alt") || "", 160);
    if (!label || sensitive.test(label)) return null;
    let destination = "";
    let href = "";
    let download = false;
    if (element instanceof HTMLAnchorElement) {
      try {
        const link = new URL(element.href, location.href);
        download = element.hasAttribute("download") || link.protocol === "blob:";
        if (!["https:", "http:", "blob:"].includes(link.protocol) || link.username || link.password ||
            link.href.length > 8192 || link.protocol === "blob:" && link.origin !== location.origin) return null;
        destination = link.origin;
        href = link.href;
      } catch {
        return null;
      }
    }
    return { id: index + 1, role: clean(role, 32), label, editable, destination, download, href };
  };

  if (op === "click" || op === "fill" || op === "download") {
    // The host retains the previous descriptor. Reject stale references rather
    // than clicking a different control after a SPA render or user navigation.
    const target = request.target;
    if (request.page !== page || !target || !Number.isSafeInteger(target.id) ||
        target.id < 1 || target.id > Math.min(controls.length, 5000)) return fail("stale_target");
    const element = controls[target.id - 1];
    const found = describe(element, target.id - 1);
    if (!found || found.role !== target.role || found.label !== target.label ||
        found.editable !== target.editable || found.destination !== target.destination ||
        found.href !== request.href || found.download !== target.download || !current()) {
      return fail("stale_target");
    }
    if (op === "download") {
      if (found.editable || !["link", "button", "menuitem"].includes(found.role)) return fail("invalid_input");
      if (element instanceof HTMLAnchorElement) {
        const previous = element.getAttribute("target");
        const add = !element.hasAttribute("download");
        try {
          element.setAttribute("target", "_self");
          if (add) element.setAttribute("download", "");
          element.click();
        } finally {
          if (previous === null) element.removeAttribute("target");
          else element.setAttribute("target", previous);
          if (add) element.removeAttribute("download");
        }
      } else {
        element.click();
      }
      return { ok: true, requested: op, id: target.id };
    }
    if (op === "click") {
      element.click();
      return { ok: true, requested: op, id: target.id };
    }
    if (!found.editable || typeof request.text !== "string" || request.text.length > 2000 ||
        request.text.includes("\u0000")) return fail("invalid_input");
    const prototype = element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
    if (!setter) return fail("unsupported_input");
    if (element.maxLength >= 0 && request.text.length > element.maxLength) return fail("input_too_long");
    element.focus({ preventScroll: true });
    if (!current() || !element.isConnected || document.activeElement !== element ||
        element.disabled || element.readOnly || sensitiveField(element) ||
        (element instanceof HTMLInputElement && !["text", "search"].includes(element.type))) {
      return fail("stale_target");
    }
    setter.call(element, request.text);
    element.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
    // Never simulate Enter, submit a form or echo the entered text.
    return { ok: true, requested: op, id: target.id };
  }

  const elements = [];
  let truncated = controls.length > 5000;
  for (let i = 0; i < Math.min(controls.length, 5000); i++) {
    const info = describe(controls[i], i);
    if (info) elements.push(info);
    if (elements.length >= 80) {
      truncated = true;
      break;
    }
  }

  // Only renderable text intersecting the viewport. Do not serialize HTML,
  // page source, cookies, storage, form values, or cross-origin frame contents.
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  const lines = [];
  let length = 0;
  let visited = 0;
  let node;
  while ((node = walker.nextNode())) {
    if (++visited > 12000 || length >= 12000) {
      truncated = true;
      break;
    }
    const parent = node.parentElement;
    if (!parent || parent.closest(excludedText) || !node.nodeValue?.trim() || !visible(parent)) continue;
    range.selectNodeContents(node);
    if (!intersects(range.getBoundingClientRect())) continue;
    const line = clean(node.nodeValue, 12000 - length);
    if (!line) continue;
    lines.push(line);
    length += line.length + 1;
  }
  if (!current()) return fail("page_changed");
  return {
    ok: true,
    page,
    title: clean(document.title, 200),
    text: lines.join("\n"),
    elements,
    truncated,
    viewport: { width, height },
  };
}
