"use strict";
// Static files only. No analytics, storage, requests or account integration.
const one = (selector) => document.querySelector(selector);
const all = (selector) => Array.from(document.querySelectorAll(selector));
function linkLanguage() {
  const link = one("[data-switch]");
  link.hash = location.hash;
}
linkLanguage();
window.addEventListener("hashchange", linkLanguage);

for (const button of all("[data-scene]")) {
  button.addEventListener("click", () => {
    for (const other of all("[data-scene]")) {
      const active = other === button;
      other.setAttribute("aria-pressed", String(active));
      document.getElementById(other.getAttribute("aria-controls")).hidden =
        !active;
    }
  });
}
const controls = all("[data-compare]");
if (controls.length) {
  const levels = new Map(
    all("[data-levels] span").map((el) => [el.dataset.key, el.textContent]),
  );
  const rows = all("[data-row]");
  function compare() {
    const values = controls.map((el, i) => {
      const pick = el.selectedOptions[0];
      all("[data-service]")[i].textContent = pick.textContent;
      return pick.dataset.support.split(",");
    });
    let count = 0;
    const differences = one("[data-different]").checked;
    rows.forEach((row, i) => {
      row.hidden = differences && values[0][i] === values[1][i];
      if (!row.hidden) count++;
      row.querySelectorAll("[data-level]").forEach((node, j) => {
        const level = values[j][i];
        node.dataset.level = level;
        node.textContent = levels.get(level);
      });
    });
    one("[data-count]").textContent = String(count);
    one("[data-equal]").hidden = count !== 0;
  }
  for (const control of [...controls, one("[data-different]")])
    control.addEventListener("change", compare);
  compare();
}
const search = one("[data-help-search]");
if (search) {
  function filter() {
    const terms = search.value.toLocaleLowerCase().trim().split(/\s+/);
    let matches = 0;
    for (const article of all("[data-article]")) {
      const title = article.querySelector("h2").textContent;
      let visible = 0;
      for (const step of article.querySelectorAll(".help-step")) {
        const text = (title + " " + step.textContent).toLocaleLowerCase();
        step.hidden = !terms.every((term) => text.includes(term));
        if (!step.hidden) visible++;
      }
      article.hidden = !visible;
      if (visible) matches++;
    }
    one("[data-no-results]").hidden = matches !== 0;
  }
  search.addEventListener("input", filter);
  for (const anchor of all(".docs nav a"))
    anchor.addEventListener("click", () => {
      search.value = "";
      filter();
    });
  window.addEventListener("hashchange", () => {
    search.value = "";
    filter();
  });
  filter();
}
for (const copy of all("[data-copy]")) {
  const text = copy.parentElement.querySelector("pre");
  const label = copy.querySelector("span");
  const original = label.textContent;
  let timeout;
  copy.addEventListener("click", async () => {
    clearTimeout(timeout);
    try {
      await navigator.clipboard.writeText(text.textContent);
      label.textContent = copy.dataset.success;
    } catch {
      const selected = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(text);
      selected.removeAllRanges();
      selected.addRange(range);
      label.textContent = copy.dataset.manual;
    }
    timeout = setTimeout(() => {
      label.textContent = original;
    }, 3500);
  });
}
