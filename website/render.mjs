import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  ChevronRight,
  ChevronDown,
  Network,
  Search,
  Check,
  CircleCheck,
  Download,
  ShieldCheck,
  History,
  FileText,
  MessagesSquare,
  LayoutGrid,
  CalendarClock,
  FolderOpen,
  Braces,
  Globe,
  Table2,
  ArrowUp,
  DatabaseBackup,
  Zap,
  LockKeyhole,
  PanelLeft,
  HelpCircle,
  Clock3,
  Languages,
  FileDown,
  FileSpreadsheet,
  Copy,
  SquareTerminal,
  SlidersHorizontal,
  Monitor,
} from "lucide-react";
import {
  allConnections,
  compatibility,
  featureLabels,
  supportLabels,
} from "../src/compatibility.ts";
import { loginNames, providers } from "../src/providers.ts";
import { language, setLanguage } from "../src/language.ts";
import { guide, privacy } from "./content.mjs";
import metadata from "../package.json" with { type: "json" };

const icons = {
  arrow: ArrowRight,
  out: ArrowUpRight,
  book: BookOpen,
  next: ChevronRight,
  down: ChevronDown,
  connect: Network,
  search: Search,
  check: Check,
  ok: CircleCheck,
  download: Download,
  shield: ShieldCheck,
  history: History,
  file: FileText,
  message: MessagesSquare,
  grid: LayoutGrid,
  calendar: CalendarClock,
  folder: FolderOpen,
  code: Braces,
  web: Globe,
  table: Table2,
  send: ArrowUp,
  archive: DatabaseBackup,
  zap: Zap,
  lock: LockKeyhole,
  panel: PanelLeft,
  help: HelpCircle,
  time: Clock3,
  lang: Languages,
  save: FileDown,
  sheet: FileSpreadsheet,
  copy: Copy,
  terminal: SquareTerminal,
  options: SlidersHorizontal,
  pc: Monitor,
};
const icon = (key, size = 18) =>
  renderToStaticMarkup(
    createElement(icons[key], { size, strokeWidth: 1.8, "aria-hidden": true }),
  );
const escape = (s) =>
  String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const { version } = metadata;
const routes = allConnections();
const features = Object.keys(featureLabels);
const caseStudy = (t) =>
  t(
    "请把这些会议记录整理成一份行动清单，列出任务、负责人、截止时间。不要补写没有提到的信息。\\n小林周三前完成封面，阿澄周四核对报价。周五发出邀请，负责人待定。",
    "Turn the meeting notes into an action list with owners and due dates. Leave unknowns marked TBD.\\nLin will finish the cover by Wednesday. Chen will review pricing on Thursday. Send invitations on Friday. The owner is not assigned.",
  ).replace("\\n", "\n");
const preview = (t, logo) => {
  const samples = [
    [
      "table",
      t("会议纪要", "Meeting notes"),
      t("试用准备会", "Pilot planning"),
      t(
        "帮我从会议记录里提取行动清单。",
        "Extract the action items from these notes.",
      ),
      t("产品周会.txt", "Meeting notes.txt"),
      t(
        "整理出 3 项任务，1 项待确认负责人。",
        "Three tasks. One owner is still open.",
      ),
      `<table class="action-list"><thead><tr>${t(
        "任务|负责人|时间",
        "Task|Owner|Due",
      )
        .split("|")
        .map((x) => `<th>${x}</th>`)
        .join("")}</tr></thead><tbody>${[
        t("完成封面|小林|周三", "Finish cover|Lin|Wed"),
        t("核对报价|阿澄|周四", "Check quote|Chen|Thu"),
        t("发出邀请|待确认|周五", "Send invites|TBD|Fri"),
      ]
        .map(
          (x, i) =>
            `<tr>${x
              .split("|")
              .map(
                (s, j) =>
                  `<td>${j === 1 ? `<span class="person${i}">${s}</span>` : s}</td>`,
              )
              .join("")}</tr>`,
        )
        .join("")}</tbody></table>`,
      t("导出表格", "Export table"),
    ],
    [
      "code",
      t("审阅代码", "Code review"),
      t("页面适配", "Layout review"),
      t(
        "检查窄屏下导航栏被挤掉的问题。",
        "Find why the navigation clips on small screens.",
      ),
      "src/layout.css",
      t(
        "建议允许导航项自动换行。",
        "Allow the navigation to wrap on narrow screens.",
      ),
      `<pre class="example-diff">.navigation {<br>    display: flex;<br><del>−   flex-wrap: nowrap;</del><ins>+   flex-wrap: wrap;</ins>}</pre>`,
      t("审阅改动", "Review edit"),
    ],
    [
      "web",
      t("网页任务", "Web tasks"),
      t("页面检查", "Page checks"),
      t("帮我检查本地预览中的页面。", "Check the pages in my local preview."),
      "preview.local",
      t("本地页面检查清单", "Local page checklist"),
      `<ul class="example-checks">${[t("加载首页", "Load home page"), t("检查帮助页链接", "Check help links"), t("核对手机布局", "Check mobile layout")].map((x) => `<li>${icon("ok", 16)}${x}</li>`).join("")}</ul>`,
      t("查看记录", "View results"),
    ],
  ];
  return `<section aria-label="${t("工作台示例", "Workspace examples")}" class="visual">
   <div class="wash"></div>
   <div class="sample-window">
    <div class="sample-title">${icon("panel", 16)} <b>LeysenaAI</b><span>${t("示例预览", "Illustration")}</span><i></i><i></i><i></i></div>
    <div class="sample-body">
     <div class="sample-sidebar">${["message", "grid", "folder", "calendar", "options"].map((x) => icon(x, 17)).join("")}</div>
     <div class="sample-chat">
      ${samples
        .map(
          (
            [kind, name, title, text, file, reply, body, action],
            i,
          ) => `<div class="scene" id="scene-${i}" ${i ? "hidden" : ""}>
        <b class="scene-heading">${title}</b>
        <div class="example-user"><div>${icon(kind === "code" ? "code" : kind === "web" ? "web" : "file", 14)}${file}</div>${text}</div>
        <div class="example-reply"><img width="23" height="23" alt="" src="${logo}"><div><b>LeysenaAI</b><p>${reply}</p>${body}<small>${icon(i === 0 ? "sheet" : kind, 14)}${action}</small></div></div>
       </div>`,
        )
        .join("")}
      <div class="sample-compose"><span>＋</span>${t("继续提问…", "Message LeysenaAI…")}<i>${icon("send", 16)}</i></div>
     </div>
    </div>
   </div>
   <div class="demo-controls" role="group" aria-label="${t("切换示例", "Choose an example")}">${samples.map(([kind, name], i) => `<button type="button" data-scene="${i}" aria-controls="scene-${i}" aria-pressed="${!i}">${icon(kind, 16)}${name}</button>`).join("")}</div>
  </section>`;
};
function home(t, logo) {
  return `<div class="hero">
 <section class="hero-text">
   <span class="badge"><i></i>${t("小范围邀请试用", "Invitation only")}<span>v${version}</span></span>
   <h1>${t("一个工作台，<br>接入你常用的 <em>AI</em>。", "Your models.<br>One <em>workspace.</em>")}</h1>
   <p>${t("从一段对话开始，整理资料、审阅代码、处理网页。选择合适的模型，把成果保存到自己的电脑。", "Bring conversations, documents, code reviews and web tasks together. Choose your model and save the results on your computer.")}</p>
   <div class="cta-row"><a class="button primary" href="help.html#install">${t("查看试用指南", "Get started")}${icon("arrow")}</a><a class="button subtle" href="compatibility.html">${t("比较模型功能", "Compare features")}${icon("out", 16)}</a></div>
   <small class="requirements">${icon("pc", 15)} Windows x64 <span>·</span> ${t("简体中文与英文", "English & Simplified Chinese")}</small>
 </section>
 ${preview(t, logo)}
 </div>
 <section class="highlights">
 ${[
   [
     "connect",
     t("选择连接方式", "Use your own connection"),
     t(
       "内置 17 个服务预设。可用 API、支持的账号或本机模型，发送前查看功能限制。",
       "Choose from 17 presets for APIs, supported sign-ins and local models. Check feature limits before sending.",
     ),
     "compatibility.html",
     t("对照服务商", "Compare providers"),
   ],
   [
     "save",
     t("把成果带出对话", "Export the result"),
     t(
       "将回复整理成文档、表格或演示文稿，保留版本，导出为 Word、Excel 或 PDF 等格式。",
       "Turn replies into documents, spreadsheets or slides. Keep versions and export to Word, Excel, PDF and more.",
     ),
     "help.html#sample",
     t("试一段示例", "Try a sample"),
   ],
   [
     "shield",
     t("看清每次授权", "Review permissions"),
     t(
       "核对模型接收的材料，确认项目操作。备份保存在你选择的位置，可恢复到独立副本。",
       "Review what goes to the model and approve project actions. Choose where to back up and restore to a separate copy.",
     ),
     "privacy.html",
     t("了解数据去向", "Understand your data"),
   ],
 ]
   .map(
     ([ico, title, body, url, link]) =>
       `<article>${icon(ico, 23)}<h2>${title}</h2><p>${body}</p><a href="${url}">${link} ${icon("next", 15)}</a></article>`,
   )
   .join("")}
 </section>
 <section class="pilot"><div><h2>${t("已经收到邀请？", "Already invited?")}</h2><p>${t("请从邀请人处获取安装包。当前预览版未做数字签名，首次使用请先阅读安装说明。", "Ask your host for the installer. Read the installation notes before opening this unsigned preview.")}</p></div><a class="button" href="help.html#install">${icon("book")}${t("安装与更新", "Install & update")}</a></section>`;
}

const heading = (label, title, sub) =>
  `<header class="page-title"><div>${label}</div><h1>${title}</h1><p>${sub}</p></header>`;
function help(t) {
  const sections = guide(t, version);
  return `${heading("LeysenaAI · v" + version, t("帮助中心", "Help center"), t("从安装到第一次导出，按你需要的步骤查看。", "Start with installation or jump straight to a task."))}
 <div class="docs">
   <aside>
    <label class="search">${icon("search", 17)}<input type="search" data-help-search placeholder="${t("搜索帮助", "Search help")}" aria-label="${t("搜索帮助", "Search help")}"></label>
    <nav aria-label="${t("目录", "Contents")}">
     ${sections.map((s) => `<a href="#${s.id}">${icon(s.icon, 16)}${s.title}</a>`).join("")}
    </nav><a class="accent-link" href="compatibility.html">${t("比较模型功能", "Compare providers")} ${icon("out", 16)}</a>
   </aside>
   <div class="articles">
     <p hidden data-no-results role="status">${t("没有找到匹配内容。请尝试“备份”“登录”或“导出”。", "No results. Try “backup”, “sign-in” or “export”.")}</p>
     ${sections
       .map(
         (s, i) => `<article id="${s.id}" data-article>
       <h2><span>0${i + 1}</span>${s.title}</h2>
       ${s.items
         .map(
           (
             [title, body],
             j,
           ) => `<section class="help-step"><h3>${title}</h3><p>${body}</p>
        ${
          s.id === "sample" && !j
            ? `<div class="copy-box">
         <pre>${escape(caseStudy(t))}</pre><button type="button" data-copy data-success="${t("已复制", "Copied")}" data-manual="${t("已选中，请手动复制", "Selected. Copy manually.")}">${icon("copy", 15)}<span>${t("复制示例", "Copy sample")}</span></button></div>`
            : ""
        }
       </section>`,
         )
         .join("")}</article>`,
       )
       .join("")}
     <a class="accent-link" href="privacy.html">${t("隐私与权限", "Privacy & permissions")} ${icon("arrow")}</a>
   </div>
 </div>`;
}

function policy(t) {
  return `${heading("LeysenaAI · v" + version, t("隐私与权限", "Privacy & permissions"), t("了解试用时会保存什么、何时发送给服务商，以及怎样控制权限。", "See what is stored, what is shared with providers and how to control access."))}
 <div class="policy">
 <aside>${icon("shield", 26)}<h2>${t("试用前", "Before your trial")}</h2><p>${t("请用虚构材料，保留请求批准。不要上传密码、验证码、密钥或未经授权的客户资料。", "Use fictional material. Keep approval prompts enabled. Do not upload passwords, codes, keys or confidential customer data.")}</p>
 <a class="accent-link" href="help.html#backup">${t("如何备份", "Backup guide")} ${icon("arrow", 16)}</a></aside>
 <div class="articles">${privacy(t)
   .map(
     ([title, text], i) =>
       `<article><h2><span>0${i + 1}</span>${title}</h2><p>${text}</p></article>`,
   )
   .join("")}</div>
 </div>`;
}

function comparison(t, index) {
  const options = routes.map(({ name, login, profile }) => {
    const provider = providers.find((p) => p.id === name.split("/")[0]);
    const method = login
      ? login === "openrouter"
        ? "OpenRouter " + t("登录", "sign-in")
        : loginNames[login]
      : provider.id === "custom"
        ? {
            claude: "Messages",
            responses: "Responses",
            gemini: "Gemini",
            chat: "Chat Completions",
          }[profile.protocol]
        : ["ollama", "lmstudio"].includes(name)
          ? t("本机", "Local")
          : "API";
    const text = provider.name + " / " + method;
    const m = compatibility(profile);
    return { name, text, values: features.map((k) => m[k]) };
  });
  const selects = (label, id) =>
    `<label>${label}<select data-compare>${options.map((r) => `<option value="${r.name}" data-support="${r.values.join(",")}" ${r.name === id ? "selected" : ""}>${escape(r.text)}</option>`).join("")}</select></label>`;
  const defaultRoutes = ["openai", "deepseek"];
  return `${heading(t("连接能力 · ", "Compatibility · ") + "v" + version, t("模型功能对照", "Compare model features"), t("选两种连接，查看应用怎样处理每类功能。实际可用性仍取决于所选型号、账号权限、地域和网关。", "Select two connections to see how the app handles each feature. Access still depends on model, permissions, region and gateway."))}
 <div class="comparison">
 <div class="compare-form">
  ${selects(t("连接 A", "Connection A"), defaultRoutes[0])}
  ${selects(t("连接 B", "Connection B"), defaultRoutes[1])}
  <label class="toggle"><input type="checkbox" data-different>${t("只看差异", "Differences only")}</label>
 </div>
 <div class="compare-info" role="status"><span data-count>${features.length}</span><span>${t("项功能", "features")}</span><i></i>${options.length} ${t("种连接组合", "connection options")}</div>
 <table class="matrix">
  <thead><tr><th scope="col">${t("功能", "Feature")}</th>${defaultRoutes.map((id) => `<th scope="col" data-service>${escape(options.find((o) => o.name === id).text)}</th>`).join("")}</tr></thead>
  <tbody>${features
    .map(
      (key, i) =>
        `<tr data-row><th scope="row">${featureLabels[key][index]}</th>${defaultRoutes
          .map((id) => {
            const x = options.find((o) => o.name === id).values[i];
            return `<td><span data-level="${x}">${supportLabels[x][index]}</span></td>`;
          })
          .join("")}</tr>`,
    )
    .join("")}</tbody>
 </table>
 <p hidden data-equal>${t("这两种连接在表中的适配情况相同。", "These connections have the same listed features.")}</p>
 <div hidden data-levels>${Object.entries(supportLabels)
   .map(([key, labels]) => `<span data-key="${key}">${labels[index]}</span>`)
   .join("")}</div>
 <aside class="guide-note">${icon("help", 20)}<div><h3>${t("怎样理解这张表？", "Reading the comparison")}</h3>
 <p>${t("“已适配”表示应用已实现相应接口。“依型号与权限”和“需网关支持”表示服务端也要支持。“可另绑 API”表示能在工具与权限中指定独立的服务，可能另行计费。这些标记不代表实测过你的账号。", "Adapter means the app implements the interface. Model and gateway dependent features also need server support. Separate API means you can assign a different service under Tools & permissions. Each service may charge separately. The comparison does not test your account.")}</p>
 <a class="accent-link" href="help.html#connect">${t("了解连接自检", "Learn about connection checks")} ${icon("arrow", 16)}</a></div></aside></div>`;
}

export function pages() {
  const result = new Map();
  const before = language();
  try {
    for (const [index, locale] of ["zh-CN", "en"].entries()) {
      setLanguage(locale);
      const t = (zh, en) => (index ? en : zh);
      const prefix = index ? "../" : "";
      const logo = prefix + "logo.png";
      const links = {
        index: t("首页", "Home"),
        compatibility: t("模型功能", "Compatibility"),
        help: t("帮助中心", "Help"),
        privacy: t("隐私与权限", "Privacy"),
      };
      const brand = `<a href="index.html" class="brand"><img width="31" height="31" alt="" src="${logo}">LeysenaAI</a>`;
      for (const [slug, title] of Object.entries(links)) {
        const file = slug + ".html";
        const other = (index ? "../" : "en/") + file;
        const main =
          slug === "index"
            ? home(t, logo)
            : slug === "help"
              ? help(t)
              : slug === "privacy"
                ? policy(t)
                : comparison(t, index);
        const nav = Object.entries(links)
          .map(
            ([key, label]) =>
              `<a href="${key}.html"${slug === key ? ' aria-current="page"' : ""}>${label}</a>`,
          )
          .join("");
        result.set(
          (index ? "en/" : "") + file,
          `<!doctype html>
<html lang="${locale}"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'self'; script-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; connect-src 'none'">
<title>${title} · LeysenaAI ${version}</title><link rel="icon" href="${logo}"><link rel="stylesheet" href="${prefix}styles.css">
<script defer src="${prefix}interactions.js"></script></head>
<body>
<a class="skip" href="#main">${t("跳至正文", "Skip to content")}</a>
<header class="top"><div class="wrap nav-row">${brand}<nav aria-label="${t("主导航", "Main navigation")}">${nav}</nav><a class="locale" data-switch hreflang="${index ? "zh-CN" : "en"}" lang="${index ? "zh-CN" : "en"}" href="${other}">${icon("lang", 17)} ${t("English", "简体中文")}</a></div></header>
<main class="wrap" id="main">${main}</main>
<footer class="wrap bottom">${brand}<small>${t("邀请预览版", "Private preview")} · v${version}</small><a href="help.html#feedback">${t("问题反馈", "Report an issue")}</a><a href="privacy.html">${links.privacy}</a></footer>
</body></html>`,
        );
      }
    }
  } finally {
    setLanguage(before);
  }
  return result;
}
