import test from "node:test";
import assert from "node:assert/strict";
import JSZip from "jszip";
import {
  analysisExport,
  analysisFileInfo,
  readAnalysisFile,
  restoreAttachments,
  storedDownloads,
  storedFileLabel,
  storedFiles,
  storedGeneratedPictures,
  storedPictures,
} from "../src/stored-attachments.ts";
import { draftForEditing, suggestionDraft } from "../src/model-suggestions.ts";

const file = { id: "d1", name: "报告.txt", text: "保留正文" };
const picture = { name: "截图.png", mediaType: "image/png", data: "YWJj" };
const analysis = { name: "报告.csv", container: "cntr_01", file: "file-1" };

function analysisFixture(cached) {
  return storedDownloads(JSON.stringify([{ ...analysis, cached }]), "profile-1").items[0];
}

test("stored file labels tolerate incomplete and malformed name lists", () => {
  for (const raw of [null, "{", "{}", "null", "[]", '[null,42," "]'])
    assert.equal(storedFileLabel(raw), "附件");
  assert.equal(storedFileLabel('["甲.txt",null,{},"乙.md"]'), "甲.txt · 乙.md");
});

test("generated pictures validate their declared formats and preserve original positions", () => {
  const png = { mediaType: "image/png", data: "iVBORw0KGgo=" };
  const jpeg = { mediaType: "image/jpeg", data: "/9j/" };
  const webp = { mediaType: "image/webp", data: "UklGRgQAAABXRUJQ" };
  const decoded = storedGeneratedPictures(JSON.stringify([
    png,
    { ...png, mediaType: "image/jpeg" },
    jpeg,
    { ...webp, data: "UklGRgQAAABXQVZF" },
    webp,
    { ...png, data: "iVBORw0KGgo=!!!!" },
    { ...png, data: "iVBORw0KGgo" },
    { ...png, mediaType: "image/svg+xml" },
    null,
  ]));
  assert.equal(decoded.incomplete, true);
  assert.deepEqual(decoded.slots.map((v) => v?.extension ?? null), [
    "png", null, "jpg", null, "webp", null, null, null, null,
  ]);
  assert.deepEqual(decoded.items.map((v) => v.name), [
    "LeysenaAI.png", "LeysenaAI.jpg", "LeysenaAI.webp",
  ]);
  assert.equal(storedGeneratedPictures("{bad").incomplete, true);
});

test("analysis downloads retain archive metadata but only send known request fields", () => {
  const legacy = {
    ...analysis,
    id: "00000000-0000-4000-8000-000000000001",
    origin: "https://example.invalid/v1",
    cached: true,
    op: "unrelated",
    extra: { preserved: true },
  };
  const decoded = storedDownloads(JSON.stringify([
    null,
    legacy,
    { ...analysis, container: "../invalid" },
    { ...analysis, file: "file/other" },
    { ...analysis, cached: "true" },
    { ...analysis, origin: legacy.origin },
    { ...analysis, id: " " },
    analysis,
  ]), "profile-1");
  assert.equal(decoded.incomplete, true);
  assert.equal(decoded.items.length, 2);
  assert.deepEqual(decoded.slots[1].source, legacy);
  assert.deepEqual(decoded.slots[1].request, {
    id: legacy.id,
    container: analysis.container,
    file: analysis.file,
    origin: legacy.origin,
    cached: true,
  });
  assert.deepEqual(decoded.slots[7].request, {
    id: "profile-1",
    container: analysis.container,
    file: analysis.file,
    cached: false,
  });
  for (const index of [0, 2, 3, 4, 5, 6]) assert.equal(decoded.slots[index], null);
  assert.equal(storedDownloads(JSON.stringify([analysis]), null).items.length, 0);
});

test("a cache hit never requests network access even when saved metadata says uncached", async () => {
  for (const cached of [true, false, undefined]) {
    const entry = analysisFixture(cached);
    const calls = [];
    const bytes = await readAnalysisFile(entry, async (request) => {
      calls.push(request);
      return "YQ==";
    }, async () => assert.fail("unexpected network confirmation"));
    assert.equal(bytes, "YQ==");
    assert.deepEqual(calls, [{ ...entry.request, cached: true }]);
    assert.equal(entry.request.cached, cached === true);
  }
});

test("a missing cache requires confirmation before the remote retry", async () => {
  for (const cached of [true, false]) {
    const entry = analysisFixture(cached);
    const events = [];
    const bytes = await readAnalysisFile(entry, async (request) => {
      events.push(request.cached ? "local" : "remote");
      return request.cached ? null : "Yg==";
    }, async () => {
      events.push("approve");
      return true;
    });
    assert.equal(bytes, "Yg==");
    assert.deepEqual(events, ["local", "approve", "remote"]);
    assert.equal(entry.request.cached, cached);
  }
});

test("declining a remote retry leaves the file undownloaded", async () => {
  const calls = [];
  const bytes = await readAnalysisFile(analysisFixture(true), async (request) => {
    calls.push(request.cached);
    return null;
  }, async () => false);
  assert.equal(bytes, null);
  assert.deepEqual(calls, [true]);
});

test("cache database failures propagate without prompting or downloading", async () => {
  const failure = new Error("cache database unavailable");
  let calls = 0;
  await assert.rejects(readAnalysisFile(analysisFixture(false), async () => {
    calls++;
    throw failure;
  }, async () => assert.fail("unexpected network confirmation")), (error) => error === failure);
  assert.equal(calls, 1);
});

test("cancellation prevents subsequent download stages and discards late results", async () => {
  for (const [stopAt, expected] of [
    ["before", []],
    ["local", ["local"]],
    ["approve", ["local", "approve"]],
    ["remote", ["local", "approve", "remote"]],
  ]) {
    const events = [];
    let stopped = stopAt === "before";
    const bytes = await readAnalysisFile(analysisFixture(true), async (request) => {
      const stage = request.cached ? "local" : "remote";
      events.push(stage);
      if (stopAt === stage) stopped = true;
      return request.cached ? null : "YQ==";
    }, async () => {
      events.push("approve");
      if (stopAt === "approve") stopped = true;
      return true;
    }, () => stopped);
    assert.equal(bytes, null);
    assert.deepEqual(events, expected);
  }
});

test("an unexpected empty remote response reports a download failure", async () => {
  await assert.rejects(
    readAnalysisFile(analysisFixture(false), async () => null, async () => true),
    /未能下载分析文件/,
  );
});

test("direct export formats and archive filename limits match native behavior", async () => {
  for (const ext of ["md", "txt", "csv", "xlsx", "docx", "pptx", "png", "jpg", "webp", "pdf", "json", "zip", "tsv"]) {
    const filename = `目录/报告.${ext.toUpperCase()}`;
    assert.equal(analysisFileInfo(filename).canArchive, true);
    assert.deepEqual(await analysisExport(filename, "YQ=="), {
      name: "报告", ext, encoded: "YQ==",
    });
  }
  assert.equal(analysisFileInfo("表".repeat(169) + "x.csv").canArchive, true);
  assert.equal(analysisFileInfo("表".repeat(169) + "xx.csv").canArchive, false);
  assert.equal(analysisFileInfo("报告").canArchive, false);
  assert.equal(analysisFileInfo("数据.bin").ext, null);
  assert.equal(analysisFileInfo("..").zipName, "分析文件");
});

test("unsupported formats export as a ZIP with safe names and unchanged bytes", async () => {
  const bytes = Buffer.from([0, 1, 127, 128, 255]);
  const exported = await analysisExport("../目录\\数据:一.bin", bytes.toString("base64"));
  assert.equal(exported.ext, "zip");
  const zip = await JSZip.loadAsync(exported.encoded, { base64: true, checkCRC32: true });
  assert.deepEqual(Object.keys(zip.files), ["1-数据_一.bin"]);
  assert.deepEqual(await zip.file("1-数据_一.bin").async("nodebuffer"), bytes);
});

test("missing and null attachment lists are safe empty collections", () => {
  for (const raw of [undefined, null, "null", "[]"]) {
    for (const decode of [storedFiles, storedPictures]) {
      assert.deepEqual(decode(raw), {
        slots: [],
        items: [],
        incomplete: false,
      });
    }
  }
});

test("malformed JSON and non-array attachment values cannot break rendering", () => {
  for (const raw of ["", "{invalid", "[broken", "{}", "42", "false", '"text"', {}, 42]) {
    for (const decode of [storedFiles, storedPictures]) {
      assert.deepEqual(decode(raw), {
        slots: [],
        items: [],
        incomplete: true,
      });
    }
  }
});

test("file previews retain original ordinals while drafts contain only usable files", () => {
  const other = { name: "第二份.md", text: "第二份内容" };
  const entries = [
    null,
    file,
    42,
    "旧数据",
    {},
    { name: { invalid: true }, text: "不能作为 React 子节点" },
    { name: "损坏.txt", text: false },
    { name: "  ", text: "缺少文件名" },
    other,
  ];
  const decoded = storedFiles(JSON.stringify(entries));
  assert.equal(decoded.incomplete, true);
  assert.equal(decoded.slots.length, entries.length);
  assert.deepEqual(decoded.items, [file, other]);
  assert.deepEqual(decoded.slots[1], file);
  assert.deepEqual(decoded.slots[8], other);
  for (const index of [0, 2, 3, 4, 5, 6, 7])
    assert.equal(decoded.slots[index], null);
});

test("restored files retain valid library references without carrying unrelated fields", () => {
  const raw = JSON.stringify([
    { ...file, tool: "code", paths: ["hidden.ts"] },
    { id: 123, name: "临时.txt", text: "正文" },
    { id: "  ", name: "空白.md", text: "" },
  ]);
  const decoded = storedFiles(raw);
  assert.deepEqual(decoded.items, [
    file,
    { name: "临时.txt", text: "正文" },
    { name: "空白.md", text: "" },
  ]);
  assert.equal(decoded.incomplete, false);
});

test("picture slots preserve thumbnail and summary positions across invalid entries", () => {
  const jpeg = { name: "照片.jpg", mediaType: "image/jpeg", data: "ZGVm" };
  const decoded = storedPictures(JSON.stringify([
    null,
    picture,
    { ...picture, mediaType: "image/svg+xml" },
    { ...picture, data: {} },
    { ...picture, data: "  " },
    jpeg,
    { ...picture, name: { invalid: true } },
  ]));
  const unnamed = { ...picture, name: "未命名图片" };
  assert.equal(decoded.incomplete, true);
  assert.deepEqual(decoded.slots, [null, picture, null, null, null, jpeg, unnamed]);
  assert.deepEqual(decoded.items, [picture, jpeg, unnamed]);
});

test("stored pictures respect the existing encoded image size limit", () => {
  const data = "A".repeat(4_194_304);
  const decoded = storedPictures(JSON.stringify([
    { ...picture, data },
    { ...picture, data: data + "A" },
  ]));
  assert.equal(decoded.items.length, 1);
  assert.equal(decoded.slots[0].data.length, data.length);
  assert.equal(decoded.slots[1], null);
  assert.equal(decoded.incomplete, true);
});

test("a damaged attachment collection does not discard the other collection or the original draft text", () => {
  const previous = { body: " 原始消息\n", workflow: null, chatOnly: 1 };
  for (const [row, files, images] of [
    [{ files: "{invalid", images: JSON.stringify([picture]) }, [], [picture]],
    [{ files: JSON.stringify([file]), images: "[broken" }, [file], []],
    [{ files: JSON.stringify([null, file]), images: "{}" }, [file], []],
  ]) {
    const restored = restoreAttachments(row);
    assert.deepEqual(restored, { files, images, incomplete: true });
    const edited = draftForEditing(previous, restored.files, restored.images);
    assert.equal(edited.body, previous.body);
    assert.equal(edited.codeAgent, false);
    assert.deepEqual(edited.files, files);
    assert.deepEqual(edited.images, images);
    const suggested = suggestionDraft(previous, "search", restored.files, restored.images);
    assert.equal(suggested.body, previous.body);
    assert.deepEqual(suggested.files, files);
    assert.deepEqual(suggested.images, images);
  }
});

test("valid stored attachments round-trip without a recovery warning", () => {
  assert.deepEqual(restoreAttachments({
    files: JSON.stringify([file]),
    images: JSON.stringify([picture]),
  }), { files: [file], images: [picture], incomplete: false });
});
