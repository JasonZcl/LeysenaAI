// Evaluated once per approved operation, in the approved task tab only.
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
    // Follow the exposed centre point into an open shadow root or same-origin
    // frame. A panel at its boundary hands scrolling back to its parent.
    const scrollAt = (root, x, y, depth) => {
      if (depth > 6) return false;
      const doc = root.ownerDocument || root;
      const view = doc.defaultView;
      let node = root.elementFromPoint?.(x, y);
      if (!view || !node || node.getRootNode() !== root) return false;
      if (node.localName === "iframe") {
        let sub;
        try {
          sub = node.contentDocument;
        } catch {
          /* inaccessible */
        }
        const rect = node.getBoundingClientRect();
        if (
          sub?.defaultView &&
          rect.width &&
          rect.height &&
          scrollAt(
            sub,
            ((x - rect.left) * node.offsetWidth) / rect.width - node.clientLeft,
            ((y - rect.top) * node.offsetHeight) / rect.height - node.clientTop,
            depth + 1,
          )
        )
          return true;
      } else if (node.shadowRoot && scrollAt(node.shadowRoot, x, y, depth + 1)) return true;
      while (node) {
        const viewport = node === doc.scrollingElement;
        const overflow = view.getComputedStyle(node).overflowY;
        const remaining = sign > 0 ? node.scrollHeight - node.clientHeight - node.scrollTop : node.scrollTop;
        if (
          (viewport || /^(auto|scroll|overlay)$/.test(overflow)) &&
          remaining > 1 &&
          node.clientHeight > 48
        ) {
          node.scrollBy({ top: sign * Math.floor(node.clientHeight * 0.8), behavior: "instant" });
          return true;
        }
        node = node.parentElement;
      }
      return false;
    };
    return {
      ok: true,
      requested: op,
      direction: request.direction,
      moved: scrollAt(document, width / 2, height / 2, 0),
    };
  }
  if (!["snapshot", "login", "click", "fill", "download", "save_html"].includes(op))
    return fail("unsupported_operation");

  const hidden = '[hidden],[inert],[aria-hidden="true"],script,style,noscript,template';
  const excludedText = `${hidden},input,textarea,select,option,[contenteditable]:not([contenteditable="false"])`;
  const sensitive =
    /password|passcode|passwd|one.time|verification.code|auth.code|security.code|credit.card|card.number|cc.number|cc.csc|cc.exp|cvv|cvc|private.key|api.key|secret|token|\botp\b|密码|口令|验证码|校验码|安全码|银行卡|信用卡|密钥|私钥|令牌/i;
  const clean = (value, max) =>
    String(value || "")
      .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, max);
  const viewport = { left: 0, top: 0, right: width, bottom: height };
  const intersects = (rect, clip) =>
    rect.width > 0 &&
    rect.height > 0 &&
    rect.bottom > clip.top &&
    rect.right > clip.left &&
    rect.top < clip.bottom &&
    rect.left < clip.right;
  const visible = (element, clip) => {
    if (!clip || typeof clip !== "object") clip = viewport;
    if (!element || !element.isConnected || element.closest(hidden)) return false;
    const style = element.ownerDocument.defaultView.getComputedStyle(element);
    if (style.display === "none" || style.visibility !== "visible" || Number(style.opacity) === 0)
      return false;
    if (
      typeof element.checkVisibility === "function" &&
      !element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
    )
      return false;
    return intersects(element.getBoundingClientRect(), clip);
  };
  const sensitiveField = (element) => {
    if (
      element.localName === "input" &&
      !["text", "search", "button", "submit", "checkbox", "radio"].includes(element.type)
    )
      return true;
    const metadata = ["type", "name", "id", "autocomplete", "placeholder", "aria-label", "title"]
      .map((name) => element.getAttribute(name) || "")
      .join(" ");
    if (sensitive.test(metadata)) return true;
    if (element.labels && Array.from(element.labels).some((label) => sensitive.test(label.innerText || "")))
      return true;
    return false;
  };
  const secretForm = () =>
    Array.from(
      document.querySelectorAll(
        'input[type="password"],input[autocomplete="one-time-code"],input[autocomplete="current-password"]',
      ),
    ).some(visible);
  if (op === "login" && secretForm()) return fail("login_pending");
  if (op === "save_html") {
    if (request.page !== page) return fail("page_changed");
    // Export an inert approximation of a standalone preview. Never serialize
    // outerHTML, scripts, form state, URLs, CSS rules or hidden DOM content.
    if (
      secretForm() ||
      Array.from(
        document.querySelectorAll('iframe,canvas,object,embed,[contenteditable="true"],[role="application"]'),
      ).some(visible)
    )
      return fail("not_standalone");
    const styles = [
      "display",
      "position",
      "top",
      "left",
      "right",
      "bottom",
      "box-sizing",
      "width",
      "height",
      "margin",
      "padding",
      "border",
      "border-radius",
      "background-color",
      "color",
      "font-family",
      "font-size",
      "font-weight",
      "line-height",
      "text-align",
      "white-space",
      "flex-direction",
      "flex-wrap",
      "align-items",
      "justify-content",
      "grid-template-columns",
      "gap",
      "box-shadow",
    ];
    const tags = new Set([
      "main",
      "section",
      "article",
      "header",
      "footer",
      "nav",
      "aside",
      "div",
      "span",
      "p",
      "h1",
      "h2",
      "h3",
      "h4",
      "h5",
      "h6",
      "strong",
      "em",
      "b",
      "i",
      "ul",
      "ol",
      "li",
      "pre",
      "code",
      "blockquote",
      "table",
      "thead",
      "tbody",
      "tr",
      "td",
      "th",
    ]);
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
      if (
        !(element instanceof HTMLElement) ||
        element.matches(excludedText + ",form,noscript,template,link,meta,base,head,iframe,object,embed")
      )
        return true;
      const style = getComputedStyle(element);
      if (
        style.display === "none" ||
        style.visibility !== "visible" ||
        Number(style.opacity) === 0 ||
        (!element.getClientRects().length && style.display !== "contents")
      )
        return true;
      const tag = tags.has(element.localName)
        ? element.localName
        : style.display === "inline"
          ? "span"
          : "div";
      const css = styles
        .map((key) => {
          const value = style.getPropertyValue(key);
          return value && !/url\s*\(|[;{}<>\\]/i.test(value) ? key + ":" + value : "";
        })
        .filter(Boolean)
        .join(";");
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
    "a[href]",
    "button",
    "input",
    "textarea",
    "summary",
    '[role="button"]',
    '[role="link"]',
    '[role="tab"]',
    '[role="menuitem"]',
    '[role="checkbox"]',
    '[role="radio"]',
    '[role="switch"]',
    '[role="menuitemcheckbox"]',
    '[role="menuitemradio"]',
    '[role="option"]',
  ].join(",");
  // Bind every control to its document and shadow root. contentDocument is
  // null for cross-origin or sandboxed frames. Never read across that boundary.
  const roots = [];
  const controls = [];
  let visitedElements = 0;
  let frames = 0;
  let pendingFrames = false;
  let blocked = 0;
  let truncated = false;
  let credentials = false;
  const collectRoot = (root, token, clip, depth, parent, host) => {
    if (depth > 6 || roots.length >= 48) {
      truncated = true;
      return;
    }
    const doc = root.ownerDocument || root;
    const view = doc.defaultView;
    if (!view || !doc.body || doc.readyState === "loading") return;
    const area = { root, doc, view, token, clip, parent, host };
    roots.push(area);
    const walker = doc.createTreeWalker(root === doc ? doc.body : root, NodeFilter.SHOW_ELEMENT);
    let node;
    let child = 0;
    while ((node = walker.nextNode())) {
      if (++visitedElements > 30000 || controls.length >= 5000) {
        truncated = true;
        break;
      }
      if (node.matches(selector)) {
        controls.push({ element: node, area });
        if (
          node.matches(
            'input[type="password"],input[autocomplete="one-time-code"],input[autocomplete="current-password"]',
          ) &&
          visible(node, clip)
        )
          credentials = true;
      }
      if (node.localName === "iframe") {
        const index = child++;
        if (!visible(node, clip)) continue;
        let sub;
        try {
          sub = node.contentDocument;
        } catch {
          /* inaccessible */
        }
        if (!sub?.defaultView) {
          blocked++;
          continue;
        }
        if (sub.readyState === "loading" || (sub.URL === "about:blank" && node.hasAttribute("src")))
          pendingFrames = true;
        const rect = node.getBoundingClientRect();
        const scaleX = rect.width / (node.offsetWidth || rect.width);
        const scaleY = rect.height / (node.offsetHeight || rect.height);
        const bound = {
          left: Math.max(0, (clip.left - rect.left) / scaleX - node.clientLeft),
          top: Math.max(0, (clip.top - rect.top) / scaleY - node.clientTop),
          right: Math.min(sub.defaultView.innerWidth, (clip.right - rect.left) / scaleX - node.clientLeft),
          bottom: Math.min(sub.defaultView.innerHeight, (clip.bottom - rect.top) / scaleY - node.clientTop),
        };
        if (bound.right <= bound.left || bound.bottom <= bound.top) continue;
        frames++;
        const marker = token + "/f" + index + ":" + sub.defaultView.performance.timeOrigin;
        collectRoot(sub, marker, bound, depth + 1, area, node);
      } else if (node.shadowRoot) {
        const index = child++;
        if (node.closest(hidden) || node.closest(excludedText)) continue;
        collectRoot(node.shadowRoot, token + "/s" + index, clip, depth + 1, area, node);
      }
    }
  };
  collectRoot(document, "", viewport, 0, null, null);
  if (
    (op === "login" && credentials) ||
    (credentials &&
      (document.querySelector('form input[type="password"]') ||
        /sign[ -]?in|log[ -]?in|登录|登入|身份验证/i.test(document.title)))
  )
    return fail("login_pending");

  // Require the hit point to be exposed through every containing frame.
  // A covered task button must not be clickable behind a login or menu.
  const exposed = (area, element, x, y) => {
    const layer = area.root.elementFromPoint?.(x, y) || area.doc.elementFromPoint(x, y);
    if (!layer || !element.contains(layer)) return false;
    if (!area.parent) return true;
    const host = area.host;
    if (host.localName === "iframe") {
      const rect = host.getBoundingClientRect();
      x = rect.left + ((x + host.clientLeft) * rect.width) / (host.offsetWidth || rect.width);
      y = rect.top + ((y + host.clientTop) * rect.height) / (host.offsetHeight || rect.height);
    }
    return exposed(area.parent, host, x, y);
  };

  // Decorative icons are often marked aria-hidden. Keep visible sibling
  // text without reading the hidden icon, form values or editable content.
  const controlText = (element, clip) => {
    if (element.closest(excludedText)) return "";
    if (!element.querySelector(excludedText)) return element.innerText;
    const walker = element.ownerDocument.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const lines = [];
    for (let n = 0; n < 100; n++) {
      const current = walker.nextNode();
      if (!current) break;
      const parent = current.parentElement;
      if (parent && !parent.closest(excludedText) && visible(parent, clip))
        lines.push(clean(current.nodeValue, 160));
    }
    return lines.join(" ").trim();
  };
  const nameOf = (element, clip) => {
    const direct = element.getAttribute("aria-label");
    if (direct) return direct;
    const refs = element.getAttribute("aria-labelledby");
    if (!refs) return "";
    return refs
      .trim()
      .split(/\s+/)
      .slice(0, 4)
      .map((id) => {
        const ref = element.getRootNode().getElementById(id);
        return ref && visible(ref, clip) ? controlText(ref, clip) : "";
      })
      .join(" ")
      .trim();
  };
  const describe = ({ element, area }, index) => {
    const { view, clip } = area;
    if (
      !(element instanceof view.HTMLElement) ||
      !visible(element, clip) ||
      element.matches(":disabled") ||
      element.closest('[aria-disabled="true"]') ||
      element.isContentEditable ||
      sensitiveField(element)
    )
      return null;
    const rect = element.getBoundingClientRect();
    const x = (Math.max(clip.left, rect.left) + Math.min(clip.right, rect.right)) / 2;
    const y = (Math.max(clip.top, rect.top) + Math.min(clip.bottom, rect.bottom)) / 2;
    if (!exposed(area, element, x, y) || view.getComputedStyle(element).pointerEvents === "none") return null;
    const input = element instanceof view.HTMLInputElement;
    const textarea = element instanceof view.HTMLTextAreaElement;
    const editable = (textarea || (input && ["text", "search"].includes(element.type))) && !element.readOnly;
    let role = element.getAttribute("role");
    if (!role) {
      if (element instanceof view.HTMLAnchorElement) role = "link";
      else if (textarea || (input && ["text", "search"].includes(element.type))) role = "textbox";
      else if (input && ["checkbox", "radio"].includes(element.type)) role = element.type;
      else role = "button";
    }
    // Do not read input values, editor contents or hidden form fields.
    const label = clean(
      nameOf(element, clip) ||
        (!input && !textarea ? controlText(element, clip) : "") ||
        element.getAttribute("placeholder") ||
        element.getAttribute("title") ||
        element.querySelector("img[alt]")?.getAttribute("alt") ||
        "",
      160,
    );
    if (!label || sensitive.test(label)) return null;
    let destination = "";
    let href = "";
    let download = false;
    if (element instanceof view.HTMLAnchorElement) {
      try {
        const link = new URL(element.href, location.href);
        download = element.hasAttribute("download") || link.protocol === "blob:";
        if (
          !["https:", "http:", "blob:"].includes(link.protocol) ||
          link.username ||
          link.password ||
          link.href.length > 8192 ||
          (link.protocol === "blob:" && link.origin !== location.origin)
        )
          return null;
        destination = link.origin;
        href = link.href;
      } catch {
        return null;
      }
    }
    let region = "";
    let parent = area;
    let child = element;
    while (parent && !region) {
      const group = child.closest('[role="dialog"],[role="region"],[role="menu"],dialog,section[aria-label]');
      if (group) region = clean(nameOf(group, parent.clip), 80);
      child = parent.host;
      parent = parent.parent;
    }
    // The frame address is kept only in host memory for revalidation and
    // never serialized to the model or the approval/history UI.
    const frame = area.token ? area.token + "|" + area.doc.URL : "";
    if (frame.length > 2048) return null;
    return {
      id: index + 1,
      role: clean(role, 32),
      label,
      editable,
      destination,
      download,
      href,
      frame,
      region: sensitive.test(region) ? "" : region,
    };
  };

  if (op === "click" || op === "fill" || op === "download") {
    // The host retains the previous descriptor. Reject stale references rather
    // than clicking a different control after a SPA render or user navigation.
    const target = request.target;
    if (
      request.page !== page ||
      !target ||
      !Number.isSafeInteger(target.id) ||
      target.id < 1 ||
      target.id > Math.min(controls.length, 5000)
    )
      return fail("stale_target");
    const selected = controls[target.id - 1];
    const {
      element,
      area: { view, root },
    } = selected;
    const found = describe(selected, target.id - 1);
    if (
      !found ||
      found.role !== target.role ||
      found.label !== target.label ||
      found.editable !== target.editable ||
      found.destination !== target.destination ||
      found.frame !== request.frame ||
      found.region !== (target.region || "") ||
      found.href !== request.href ||
      found.download !== target.download ||
      !current()
    ) {
      return fail("stale_target");
    }
    if (op === "download") {
      if (found.editable || !["link", "button", "menuitem"].includes(found.role))
        return fail("invalid_input");
      if (element instanceof view.HTMLAnchorElement) {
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
    if (
      !found.editable ||
      typeof request.text !== "string" ||
      request.text.length > 2000 ||
      request.text.includes("\u0000")
    )
      return fail("invalid_input");
    const prototype =
      element instanceof view.HTMLTextAreaElement
        ? view.HTMLTextAreaElement.prototype
        : view.HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
    if (!setter) return fail("unsupported_input");
    if (element.maxLength >= 0 && request.text.length > element.maxLength) return fail("input_too_long");
    element.focus({ preventScroll: true });
    if (
      !current() ||
      !element.isConnected ||
      root.activeElement !== element ||
      element.disabled ||
      element.readOnly ||
      sensitiveField(element) ||
      (element instanceof view.HTMLInputElement && !["text", "search"].includes(element.type))
    ) {
      return fail("stale_target");
    }
    setter.call(element, request.text);
    element.dispatchEvent(new view.Event("input", { bubbles: true, composed: true }));
    element.dispatchEvent(new view.Event("change", { bubbles: true }));
    // Never simulate Enter, submit a form or echo the entered text.
    return { ok: true, requested: op, id: target.id };
  }

  const elements = [];
  const other = [];
  for (let i = 0; i < controls.length; i++) {
    const info = describe(controls[i], i);
    if (!info) continue;
    // A large design canvas can put hundreds of screen controls before
    // the visible modal. Preserve the current menu and export controls.
    if (info.region || /export|download|select all|\.zip\b|导出|下载|全选/i.test(info.label)) {
      if (elements.length < 80) elements.push(info);
      else truncated = true;
    } else if (other.length < 80) other.push(info);
    else truncated = true;
  }
  if (elements.length + other.length > 80) truncated = true;
  elements.push(...other.slice(0, 80 - elements.length));
  elements.sort((a, b) => a.id - b.id);

  // Only renderable text intersecting the viewport. Do not serialize HTML,
  // page source, cookies, storage, form values, or cross-origin frame contents.
  const lines = [];
  let length = 0;
  let visited = 0;
  for (const { root, doc, clip } of roots) {
    const walker = doc.createTreeWalker(root === doc ? doc.body : root, NodeFilter.SHOW_TEXT);
    const range = doc.createRange();
    let node;
    while ((node = walker.nextNode())) {
      if (++visited > 12000 || length >= 12000) {
        truncated = true;
        break;
      }
      const parent = node.parentElement;
      if (!parent || parent.closest(excludedText) || !node.nodeValue?.trim() || !visible(parent, clip))
        continue;
      range.selectNodeContents(node);
      if (!intersects(range.getBoundingClientRect(), clip)) continue;
      const line = clean(node.nodeValue, 12000 - length);
      if (!line) continue;
      lines.push(line);
      length += line.length + 1;
    }
  }
  if (!current()) return fail("page_changed");
  return {
    ok: true,
    page,
    title: clean(document.title, 200),
    text: lines.join("\n"),
    elements,
    frames,
    pendingFrames,
    blocked,
    truncated,
    viewport: { width, height },
  };
}
