import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  browserAddress,
  remarkWebLinks,
  splitWebLinks,
  stitchProject,
  webInstruction,
  webUrl,
} from "../src/web-url.ts";

test("Chrome shortcut accepts only a single unambiguous Stitch project from the user's draft", () => {
  const url = "https://stitch.google.com/projects/123";
  for (const body of [
    url,
    url + "把这个地址的页面导出 HTML",
    "请导出 " + url + "?mode=design#canvas",
    url + "/?mode=design#canvas",
    url + ".",
    "[项目](" + url + ")",
    url + " https://stitch.withgoogle.com/projects/123",
  ])
    assert.equal(stitchProject(body), "123", body);
  for (const body of [
    "http://stitch.google.com/projects/123",
    "https://stitch.google.com.invalid/projects/123",
    "https://fake.example/?next=" + url,
    url + "x",
    url + "/../456",
    url + "/draft",
    url + "%2f",
    url + "\\page",
    url + ".html",
    url + "0".repeat(30),
    url + " " + url + "4",
    "https://stitch.google.com/projects/",
  ])
    assert.equal(stitchProject(body), undefined, body);
});

test("address bar supports local previews without changing chat link parsing", () => {
  for (const [input, expected] of [
    [" localhost:5173/test ", "http://localhost:5173/test"],
    ["127.0.0.1:3000", "http://127.0.0.1:3000/"],
    ["[::1]:8080/a#test", "http://[::1]:8080/a#test"],
    ["app.localhost", "http://app.localhost/"],
    ["localhost:443", "http://localhost:443/"],
    ["https://localhost:5173", "https://localhost:5173/"],
    ["example.org:8080/docs", "https://example.org:8080/docs"],
    ["example.org/?to=http://test", "https://example.org/?to=http://test"],
    ["127.example.org", "https://127.example.org/"],
    ["http://example.org", "http://example.org/"],
  ])
    assert.equal(browserAddress(input), expected, input);
  assert.equal(webUrl("localhost:5173"), undefined);
  for (const input of [
    "",
    "//example.org",
    "localhost:1420",
    "tauri.localhost",
    "javascript:alert(1)",
    "ftp://example.org",
    "file:///private/example.html",
    "name:secret@example.org",
    "foo bar",
  ])
    assert.equal(browserAddress(input), undefined, input);
});

test("plain chat keeps the exact message and separates surrounding punctuation", () => {
  const body =
    "打开（http://localhost:5173/docs?x=1&y=2#test），然后看https://example.org/wiki/Foo_(bar)。\n" +
    "See [preview](http://127.0.0.1:8000/page), or http://[::1]:3000/,https://example.org/?a=x,y.";
  const parts = splitWebLinks(body);
  assert.equal(parts.map((part) => part.label ?? part).join(""), body);
  assert.deepEqual(
    parts.flatMap((part) => part.url ?? []),
    [
      "http://localhost:5173/docs?x=1&y=2#test",
      "https://example.org/wiki/Foo_(bar)",
      "http://127.0.0.1:8000/page",
      "http://[::1]:3000/",
      "https://example.org/?a=x,y",
    ],
  );
});

test("Chinese requests adjacent to URLs leave real Chinese paths and queries intact", () => {
  const target = "https://stitch.google.com/projects/12345678901234567890";
  const tail = "把这个地址的页面给我导出HTML。";
  assert.deepEqual(splitWebLinks(target + tail), [
    { label: target, url: target },
    tail,
  ]);
  for (const address of [
    "https://example.org/中文路径",
    "https://example.org/?q=把这个链接",
    "https://example.org/页面下载",
  ])
    assert.equal(splitWebLinks(address)[0].label, address);
});

test("recalling a pasted web instruction never grows the gaps around links", () => {
  const url = "https://stitch.google.com/projects/12345678901234567890";
  const glued = "请打开" + url + "把这个地址导出HTML";
  assert.equal(
    webInstruction(glued).prompt,
    "请打开 " + url + " 把这个地址导出HTML",
  );
  for (const input of [glued, "打开  " + url + "\n导出 " + url + "。"]) {
    const once = webInstruction(input).prompt;
    assert.equal(webInstruction(once).prompt, once);
  }
});

test("only ordinary absolute HTTP(S) URLs become actionable", () => {
  for (const value of [
    "javascript:alert(1)",
    "file:///private/a",
    "mailto:support@example.org",
    "//example.org",
    "https:///path",
    "https://user:pass@example.org/",
    "https://user@example.org/",
    "http://localhost:65536",
    "http://localhost:1420/",
    "https://tauri.localhost./",
    "http://ipc.localhost/",
    "https://example.org/\nheader",
    "https://example.org\\other",
  ]) {
    assert.equal(webUrl(value), undefined, value);
  }
  const text =
    "账户 https://name:secret@example.org/，无效 http://localhost:99999、ftp://www.example.org。";
  assert.deepEqual(splitWebLinks(text), [text]);
});

test("Markdown fixes bare URL boundaries while preserving links, citations and code", () => {
  const urls = [];
  const body = [
    "这里是 https://example.org/中文，另见http://[::1]:5173/docs。",
    "[**说明**](https://example.org/a，b?q=x#section)",
    "- <https://example.org/citation?id=123>",
    "",
    "`https://example.org/inline`",
    "",
    "```sh\ncurl https://example.org/fenced\n```",
  ].join("\n");
  const html = renderToStaticMarkup(
    createElement(Markdown, {
      remarkPlugins: [remarkGfm, remarkWebLinks],
      components: {
        a: ({ href, children }) => {
          urls.push(webUrl(href));
          return children;
        },
      },
      children: body,
    }),
  );
  assert.deepEqual(urls, [
    "https://example.org/%E4%B8%AD%E6%96%87",
    "http://[::1]:5173/docs",
    "https://example.org/a%EF%BC%8Cb?q=x#section",
    "https://example.org/citation?id=123",
  ]);
  assert.match(html, /中文，另见http:\/\/\[::1\]:5173\/docs。/);
  assert.match(html, /<strong>说明<\/strong>/);
});
