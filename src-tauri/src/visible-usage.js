function readVisibleUsage(document, location) {
  if (
    location.origin !== "https://chatgpt.com" ||
    !(
      /^\/(?:codex\/)?settings\/usage\/?$/.test(location.pathname) ||
      (location.pathname === "/" &&
        location.hash.toLowerCase() === "#settings/usage")
    )
  )
    return null;
  const panels = Array.from(
    document.querySelectorAll('[role="dialog"],dialog[open]'),
  );
  const panel =
    panels.reverse().find((p) => p.getClientRects().length) ||
    document.querySelector('main,[role="main"]');
  if (
    !panel ||
    !panel.getClientRects().length ||
    panel.querySelector(
      "input[type=password], [data-message-author-role], [contenteditable=true]",
    )
  )
    return null;
  const visible = panel.innerText.slice(0, 24000);
  const email = visible.match(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi) || [];

  const lines = [];
  for (const part of visible.split(/\n/)) {
    const line = part.trim();
    if (
      /^(?:app(?:lication)?s? (?:weekly )?(?:limits?|usage|caps?)|limits for apps|connected apps|应用(?:程序)?(?:的)?(?:每周|周)?(?:限制|限额|上限|用量|额度)|已连接的应用|recent plan usage|最近的?套餐用量)/i.test(
        line,
      )
    )
      break;
    if (
      !line ||
      line.length > 180 ||
      /@|https?:\/\/|[A-Za-z0-9_-]{35,}/.test(line)
    )
      continue;
    if (
      /额度|上限|限额|限制|剩余|用量|套餐|方案|每月|已用|使用|小时|每周|本周|周期|重置|重设|恢复|刷新|天|分钟|点数|积分|余额|代码审查|%|％|[0-9]|weekly|daily|hours?|remaining|used|resets?|limit|usage|left|today|tomorrow|credits?|code review|plan|chatgpt|month/i.test(
        line,
      )
    )
      lines.push(line);
  }
  return { email: email.slice(0, 10), text: lines.join("\n").slice(0, 8000) };
}
