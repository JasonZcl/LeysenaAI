//! Work only in a caller-owned export directory. Never interpret downloaded
//! scripts, run build commands, follow links or replace existing files.
pub(crate) mod viewer;
use crate::{
    store::{err, text, Result},
    workspace_tools::ensure_single_link,
};
use scraper::{Html, Selector};
use serde_json::{json, Value as V};
use std::{
    collections::HashSet,
    fs::{self, File},
    io::{self, BufReader, Read, Write},
    path::{Path, PathBuf},
};
use tempfile::NamedTempFile;
use zip::{write::SimpleFileOptions, ZipArchive, ZipReadOptions, ZipWriter};

const MIB: u64 = 1024 * 1024;
const MAX_ARCHIVE: u64 = 128 * MIB;
const MAX_FILE: u64 = 64 * MIB;
const MAX_TOTAL: u64 = 256 * MIB;
const MAX_HTML: u64 = 8 * MIB;
const MAX_ENTRIES: usize = 4096;
const REPORT_LIMIT: usize = 64;
const DOWNLOADS: &[&str] = &[
    "zip", "html", "htm", "pdf", "jpeg", "jpg", "png", "gif", "webp", "txt", "md", "json", "csv",
    "css",
];
const RESOURCES: &[&str] = &[
    "svg",
    "ico",
    "avif",
    "bmp",
    "woff",
    "woff2",
    "ttf",
    "otf",
    "eot",
    "webmanifest",
    "xml",
    "js",
    "mjs",
    "cjs",
    "ts",
    "tsx",
    "jsx",
    "vue",
    "svelte",
    "map",
    "scss",
    "sass",
    "less",
    "lock",
    "yaml",
    "yml",
    "mp4",
    "mp3",
    "webm",
    "wav",
    "ogg",
    "vtt",
];

fn linked(info: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if info.file_attributes() & 0x400 != 0 {
            return true;
        }
    }
    info.is_symlink()
}

fn checked_root(root: &Path) -> Result<PathBuf> {
    let info = fs::symlink_metadata(root).map_err(err)?;
    if !root.is_absolute() || root.parent().is_none() || !info.is_dir() || linked(&info) {
        return Err("无效的任务目录".into());
    }
    root.canonicalize().map_err(err)
}

// Enforce the same portable spelling on every host, including ZIPs that will
// eventually be opened on Windows. A colon can address an NTFS data stream.
pub(crate) fn validate(name: &str) -> Result<()> {
    if name.len() > 512 || name.split('/').count() > 24 {
        return Err("文件路径过长或层级过深".into());
    }
    for part in name.split('/') {
        let lower = part.to_ascii_lowercase();
        let stem = lower.split('.').next().unwrap_or("").trim_end();
        if part.is_empty()
            || part.starts_with('.')
            || part.ends_with(['.', ' '])
            || part.chars().any(|c| {
                c.is_control()
                    || "\\:<>\"|?*".contains(c)
                    || matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
            })
            || matches!(stem, "con" | "prn" | "aux" | "nul" | "conin$" | "conout$")
            || ["com", "lpt"].iter().any(|prefix| {
                stem.strip_prefix(prefix).is_some_and(|n| {
                    matches!(
                        n,
                        "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
                    )
                })
            })
            || matches!(
                lower.as_str(),
                "auth.json" | "token.json" | "tokens.json" | "credentials.json" | "secrets.json"
            )
        {
            return Err("仅允许任务目录内的普通相对路径".into());
        }
    }
    Ok(())
}

fn ext(path: &Path) -> String {
    path.extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
}

fn html(path: &Path) -> bool {
    matches!(ext(path).as_str(), "html" | "htm")
}

fn allowed(path: &Path) -> bool {
    let suffix = ext(path);
    DOWNLOADS.contains(&suffix.as_str())
        || RESOURCES.contains(&suffix.as_str())
        || matches!(
            path.file_name().and_then(|s| s.to_str()),
            Some("LICENSE" | "README")
        )
}

fn relative(root: &Path, path: &Path) -> Result<String> {
    path.strip_prefix(root)
        .map_err(err)?
        .to_str()
        .map(|s| s.replace(std::path::MAIN_SEPARATOR, "/"))
        .ok_or_else(|| "导出文件名不是 UTF-8".into())
}

fn resolve(root: &Path, name: &str) -> Result<PathBuf> {
    if name == "." {
        return Ok(root.into());
    }
    validate(name)?;
    let mut path = root.to_owned();
    for part in name.split('/') {
        path.push(part);
        let info = fs::symlink_metadata(&path).map_err(err)?;
        if linked(&info) || !(info.is_dir() || info.is_file()) {
            return Err("不能访问链接、连接点或特殊文件".into());
        }
    }
    let actual = path.canonicalize().map_err(err)?;
    // Also check the expanded Windows long name, not just a possible 8.3 alias.
    validate(&relative(root, &actual)?)?;
    if actual.is_file() {
        if !allowed(&actual) {
            return Err("不支持该导出文件类型".into());
        }
        ensure_single_link(&actual)?;
    }
    Ok(actual)
}

/// The caller must supply the application's own task root, never a model path.
pub fn output_path(root: &Path, name: &str) -> Result<PathBuf> {
    let path = resolve(&checked_root(root)?, name)?;
    if !path.is_file() || path.metadata().map_err(err)?.len() > MAX_ARCHIVE {
        return Err("请指定 128 MiB 以内的导出文件".into());
    }
    // Source assets such as .js belong inside the ZIP, never as an
    // individually downloadable system script.
    if !DOWNLOADS.contains(&ext(&path).as_str()) {
        return Err("请用 ZIP 导出网页源码和相关资源".into());
    }
    Ok(path)
}

fn collect(root: &Path, dir: &Path, only_html: bool) -> Result<Vec<String>> {
    let mut dirs = vec![dir.to_owned()];
    let mut files = Vec::new();
    let (mut count, mut total) = (0, 0);
    while let Some(parent) = dirs.pop() {
        for entry in fs::read_dir(parent).map_err(err)? {
            count += 1;
            if count > MAX_ENTRIES {
                return Err("导出目录超过 4096 项，请选择具体子目录".into());
            }
            let name = relative(root, &entry.map_err(err)?.path())?;
            let path = resolve(root, &name)?;
            if path.is_dir() {
                dirs.push(path);
            } else if (only_html && html(&path)) || (!only_html && ext(&path) != "zip") {
                let size = path.metadata().map_err(err)?.len();
                if size > MAX_FILE || total + size > MAX_TOTAL {
                    return Err("导出文件超过单文件 64 MiB 或合计 256 MiB 限制".into());
                }
                total += size;
                files.push(name);
            }
        }
    }
    files.sort();
    Ok(files)
}

/// Resolve individual pages for the separate, sandboxed browser preview.
pub fn paths(root: &Path, path: &str) -> Result<Vec<String>> {
    let root = checked_root(root)?;
    let target = resolve(&root, path)?;
    if target.is_dir() {
        collect(&root, &target, true)
    } else if html(&target) {
        Ok(vec![relative(&root, &target)?])
    } else {
        Err("请选择 HTML 文件或目录".into())
    }
}

fn extract(root: &Path, name: &str) -> Result<V> {
    let source = output_path(root, name)?;
    if ext(&source) != "zip" {
        return Err("请指定已下载的 ZIP 文件".into());
    }
    let mut archive =
        ZipArchive::new(BufReader::new(File::open(source).map_err(err)?)).map_err(err)?;
    if archive.len() > MAX_ENTRIES
        || archive.has_duplicate_names()
        || archive.has_overlapping_entries().map_err(err)?
    {
        return Err("压缩包条目过多、重名或数据重叠".into());
    }
    // A fresh private directory prevents collisions with existing downloads.
    // Drop rolls back all partially extracted files on every error path.
    let out = tempfile::Builder::new()
        .prefix("pages-")
        .tempdir_in(root)
        .map_err(err)?;
    let mut seen = HashSet::new();
    let mut dirs = HashSet::new();
    let mut pages = Vec::new();
    let (mut files, mut bytes) = (0, 0);
    for index in 0..archive.len() {
        let mut entry = archive
            .by_index_with_options(
                index,
                ZipReadOptions::new().enforce_header_consistency(true),
            )
            .map_err(err)?;
        let name = entry.name().map_err(err)?.into_owned();
        let name = name.strip_suffix('/').unwrap_or(&name);
        validate(name)?;
        let kind = entry.unix_mode().unwrap_or(0) & 0o170000;
        let expected = if entry.is_dir() { 0o040000 } else { 0o100000 };
        if entry.encrypted()
            || entry.is_symlink()
            || (kind != 0 && kind != expected)
            || !seen.insert(name.to_lowercase())
        {
            return Err("压缩包包含链接、特殊文件、重名或加密条目".into());
        }
        let path = out.path().join(name);
        let rel = relative(root, &path)?;
        validate(&rel)?;
        // Count implicit ancestor directories too. Separate entries can create
        // many more filesystem objects than the central directory suggests.
        let mut parent = out.path().to_owned();
        let mut parts = name.split('/').peekable();
        while let Some(part) = parts.next() {
            if parts.peek().is_none() && !entry.is_dir() {
                break;
            }
            parent.push(part);
            if dirs.insert(parent.clone()) {
                fs::create_dir(&parent).map_err(err)?;
            }
        }
        if dirs.len() + files + usize::from(!entry.is_dir()) > MAX_ENTRIES {
            return Err("解压后的文件和目录超过 4096 项".into());
        }
        if entry.is_dir() {
            if entry.size() != 0 {
                return Err("压缩包目录条目包含数据".into());
            }
            continue;
        }
        if !allowed(&path) || ext(&path) == "zip" {
            return Err("压缩包含非网页资源或嵌套 ZIP".into());
        }
        let size = entry.size();
        if size > MAX_FILE
            || bytes + size > MAX_TOTAL
            || (size > MIB && size > entry.compressed_size().saturating_mul(250))
        {
            return Err("压缩包展开后过大或压缩比异常".into());
        }
        let mut dest = File::create_new(&path).map_err(err)?;
        // Bound actual output even when the central directory lies about size.
        let written = io::copy(&mut entry.by_ref().take(size + 1), &mut dest).map_err(err)?;
        if written != size {
            return Err("ZIP 文件长度与声明不符".into());
        }
        if html(&path) {
            pages.push(rel);
        }
        bytes += written;
        files += 1;
    }
    if files == 0 {
        return Err("ZIP 中没有文件".into());
    }
    pages.sort();
    let count = pages.len();
    pages.truncate(REPORT_LIMIT);
    let path = relative(root, out.path())?;
    let _ = out.keep();
    Ok(
        json!({"path":path, "files":files, "bytes":bytes, "pages":pages, "pageCount":count, "untrusted":true}),
    )
}

fn inspect(path: &Path) -> Result<(u64, String, usize)> {
    let mut data = Vec::new();
    File::open(path)
        .map_err(err)?
        .take(MAX_HTML + 1)
        .read_to_end(&mut data)
        .map_err(err)?;
    if data.len() as u64 > MAX_HTML || data.contains(&0) {
        return Err("HTML 超过 8 MiB 或含二进制数据".into());
    }
    let body = std::str::from_utf8(&data).map_err(|_| "HTML 不是有效的 UTF-8 文本")?;
    if body.matches('<').count() > 100_000 {
        return Err("HTML 标签过多".into());
    }
    // HTML parsers synthesize html/head/body even for empty or plain text.
    static MARKUP: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(r"(?i)<(?:!doctype\s+html|html|head|body|title|div|main|p|section|article|h[1-6]|header|span|table|img|script|canvas|svg|a|form)(?:\s|/?>)").unwrap()
    });
    if !MARKUP.is_match(body) {
        return Err("未找到 HTML 页面标记".into());
    }
    let doc = Html::parse_document(body);
    let title = doc
        .select(&Selector::parse("title").unwrap())
        .next()
        .map(|t| {
            t.text()
                .flat_map(str::chars)
                .filter(|c| !c.is_control())
                .take(64)
                .collect()
        })
        .unwrap_or_default();
    let external = doc
        .select(&Selector::parse("[src], link[href]").unwrap())
        .filter_map(|e| e.attr("src").or_else(|| e.attr("href")))
        .filter(|s| s.starts_with("//") || s.starts_with("https://") || s.starts_with("http://"))
        .count();
    Ok((data.len() as u64, title, external))
}

fn verify(root: &Path, path: &str) -> Result<V> {
    let names = paths(root, path)?;
    let mut pages = Vec::new();
    let mut failed = 0;
    let mut external = 0;
    for name in &names {
        let file = output_path(root, name)?;
        let page = match inspect(&file) {
            Ok((bytes, title, remote)) => {
                external += remote;
                json!({"path":name,"ok":true,"bytes":bytes,"title":title,"externalResources":remote})
            }
            Err(error) => {
                failed += 1;
                json!({"path":name,"ok":false,"error":error})
            }
        };
        if pages.len() < REPORT_LIMIT {
            pages.push(page);
        }
    }
    Ok(
        json!({"path":path, "ok":!names.is_empty() && failed == 0, "staticOnly":true,
        "pageCount":names.len(), "failed":failed, "externalResources":external,
        "pages":pages,"untrusted":true}),
    )
}

// Never use raw filenames as URLs: a literal '#' or '%' must not be
// interpreted as a fragment or a second encoded path.
fn href(name: &str) -> String {
    use std::fmt::Write;
    let mut link = String::from("./");
    for b in name.bytes() {
        if b.is_ascii_alphanumeric() || b"-_./~".contains(&b) {
            link.push(char::from(b));
        } else {
            write!(link, "%{b:02X}").unwrap();
        }
    }
    link
}

fn publish(
    root: &Path,
    dir: &Path,
    mut tmp: NamedTempFile,
    stem: &str,
    extension: &str,
) -> Result<String> {
    for n in 1..=MAX_ENTRIES {
        let suffix = if n == 1 {
            String::new()
        } else {
            format!("-{n}")
        };
        let target = dir.join(format!("{stem}{suffix}.{extension}"));
        let name = relative(root, &target)?;
        validate(&name)?;
        match tmp.persist_noclobber(&target) {
            Ok(_) => return Ok(name),
            Err(e) if e.error.kind() == io::ErrorKind::AlreadyExists => tmp = e.file,
            Err(e) => return Err(err(e.error)),
        }
    }
    Err("没有可用的导出文件名".into())
}

const INDEX_START: &str = "<!doctype html><!-- LeysenaAI page directory v1 -->";

// Keep generated entry points in the source ZIP, but avoid recursively
// listing them as design screens in another gallery built from that ZIP.
fn generated_index(path: &Path) -> bool {
    if !path
        .file_name()
        .and_then(|s| s.to_str())
        .is_some_and(|s| s.starts_with("index") && s.ends_with(".html"))
    {
        return false;
    }
    let mut header = [0u8; INDEX_START.len()];
    File::open(path)
        .and_then(|mut f| f.read_exact(&mut header))
        .is_ok()
        && header == INDEX_START.as_bytes()
}

fn index(root: &Path, dir: &Path) -> Result<V> {
    let mut pages = collect(root, dir, true)?;
    pages.retain(|p| !generated_index(&root.join(p)));
    if pages.is_empty() {
        return Err("目录中没有 HTML 页面".into());
    }
    let mut file = NamedTempFile::new_in(dir).map_err(err)?;
    writeln!(file, r#"{INDEX_START}<html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; style-src 'unsafe-inline'">
<title>页面目录</title><style>body{{font:16px/1.7 system-ui;margin:4vh auto;max-width:54rem;padding:1em;color:#202333;background:#f7f8fc}}li{{margin:.5em 0}}a{{display:block;border-radius:.6em;padding:.65em 1em;background:white;color:#463fa4;overflow-wrap:anywhere}}</style>
<main><h1>页面目录</h1><p>共 {} 页</p><ol>"#, pages.len()).map_err(err)?;
    for name in &pages {
        let link = relative(dir, &root.join(name))?;
        // Native browser downloads often have opaque generated filenames.
        // Treat a remote title as plain text, never as markup or a link.
        let title = inspect(&output_path(root, name)?)
            .map(|(_, title, _)| title)
            .unwrap_or_default();
        let label = if title.trim().is_empty() {
            link.clone()
        } else {
            format!("{} · {link}", title.trim())
        };
        let label = label
            .replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;");
        writeln!(file, r#"<li><a href="{}">{label}</a></li>"#, href(&link)).map_err(err)?;
    }
    writeln!(file, "</ol></main></html>").map_err(err)?;
    let path = publish(root, dir, file, "index", "html")?;
    Ok(json!({"path":path,"pages":pages.len()}))
}

fn bundle(root: &Path, dir: &Path) -> Result<V> {
    let files = collect(root, dir, false)?;
    if files.is_empty() {
        return Err("没有可打包的网页文件".into());
    }
    let mut file = NamedTempFile::new_in(root).map_err(err)?;
    let mut writer = ZipWriter::new(&mut file);
    let mut total = 0;
    for name in &files {
        let path = resolve(root, name)?;
        let input = File::open(&path).map_err(err)?;
        let size = input.metadata().map_err(err)?.len();
        if size > MAX_FILE || total + size > MAX_TOTAL {
            return Err("文件大小发生变化，请重新打包".into());
        }
        writer
            .start_file(relative(dir, &path)?, SimpleFileOptions::default())
            .map_err(err)?;
        let written = io::copy(&mut input.take(size + 1), &mut writer).map_err(err)?;
        if written != size {
            return Err("文件在打包时发生变化".into());
        }
        total += size;
    }
    writer.finish().map_err(err)?;
    let bytes = file.as_file().metadata().map_err(err)?.len();
    if bytes > MAX_ARCHIVE {
        return Err("ZIP 超过 128 MiB，请分目录打包".into());
    }
    let path = publish(root, root, file, "web-export", "zip")?;
    Ok(json!({"path":path,"files":files.len(),"bytes":bytes}))
}

pub fn process(root: &Path, action: &V) -> Result<V> {
    let root = checked_root(root)?;
    let path = text(action, "path");
    match text(action, "op") {
        "extract" => extract(&root, path),
        "verify" => verify(&root, path),
        "index" | "zip" => {
            let dir = resolve(&root, path)?;
            if !dir.is_dir() {
                return Err("请选择目录，使用 . 表示本次任务根目录".into());
            }
            if action["op"] == "index" {
                index(&root, &dir)
            } else {
                bundle(&root, &dir)
            }
        }
        _ => Err("未知的导出操作".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(root: &Path, op: &str, path: &str) -> Result<V> {
        process(root, &json!({"tool":"artifacts", "op":op, "path":path}))
    }

    fn archive(root: &Path, entries: &[(&str, &[u8])]) {
        let mut writer = ZipWriter::new(File::create(root.join("source.zip")).unwrap());
        for (name, data) in entries {
            writer
                .start_file(name, SimpleFileOptions::default())
                .unwrap();
            writer.write_all(data).unwrap();
        }
        writer.finish().unwrap();
    }

    #[test]
    #[ignore = "opt-in local ZIP, no network or website authentication"]
    fn local_design_archive_round_trip() {
        let source = PathBuf::from(
            std::env::var_os("LEYSENA_TEST_DESIGN_ZIP").expect("set LEYSENA_TEST_DESIGN_ZIP"),
        );
        let expected: u64 = std::env::var("LEYSENA_TEST_DESIGN_PAGES")
            .unwrap()
            .parse()
            .unwrap();
        assert!(
            source.is_file()
                && source.is_absolute()
                && source.metadata().unwrap().len() <= MAX_ARCHIVE
        );
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        fs::copy(&source, root.join("source.zip")).unwrap();
        let files = run(root, "extract", "source.zip").unwrap();
        let dir = text(&files, "path");
        assert_eq!(files["pageCount"], expected);
        let checked = run(root, "verify", dir).unwrap();
        assert_eq!(checked["ok"], true);
        assert_eq!(checked["pageCount"], expected);
        let index = run(root, "index", dir).unwrap();
        assert_eq!(index["pages"], expected);
        let viewer = viewer::build(root, text(&index, "path"), true).unwrap();
        assert_eq!(viewer.matches("\"body\":").count() as u64, expected);
        println!(
            "offline viewer bytes: {}, images: {}",
            viewer.len(),
            viewer.matches("\"image\":\"").count()
        );
        let packaged = run(root, "zip", dir).unwrap();
        let restored = run(root, "extract", text(&packaged, "path")).unwrap();
        assert_eq!(restored["pageCount"], expected + 1);
        let rebuilt = run(root, "index", text(&restored, "path")).unwrap();
        assert_eq!(rebuilt["pages"], expected);
        assert!(
            viewer::build(root, text(&rebuilt, "path"), true).unwrap() == viewer,
            "Repacked preview differs"
        );
        println!(
            "{} pages checked, {} remote references, {} files packaged",
            expected, checked["externalResources"], packaged["files"]
        );
        // Optional manual QA output, outside the workspace. Never overwrite an
        // existing file or write back into the source archive.
        if let Some(dir) = std::env::var_os("LEYSENA_TEST_DESIGN_OUTPUT") {
            let dir = PathBuf::from(dir);
            assert!(dir.is_absolute() && dir.is_dir());
            let mut html = File::create_new(dir.join("LeysenaAI-页面总览.html")).unwrap();
            let mut zip = File::create_new(dir.join("LeysenaAI-网页源码.zip")).unwrap();
            html.write_all(viewer.as_bytes()).unwrap();
            io::copy(
                &mut File::open(output_path(root, text(&packaged, "path")).unwrap()).unwrap(),
                &mut zip,
            )
            .unwrap();
        }
    }

    #[test]
    fn downloaded_site_round_trips_with_nested_assets_and_no_overwrite() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let original = "<!doctype html><title>首页</title><main>示例</main>";
        archive(
            root,
            &[
                ("index.html", original.as_bytes()),
                (
                    "dist/第二页 & #%20.htm",
                    b"<title>&lt;script&gt;bad()&lt;/script&gt;</title><p>page 2</p>",
                ),
                ("dist/app.js", b"throw new Error('must not run')"),
                ("styles.css", b"main {font-size: 20px}"),
            ],
        );
        let result = run(root, "extract", "source.zip").unwrap();
        let dir = text(&result, "path");
        assert_eq!(result["files"], 4);
        assert_eq!(result["pageCount"], 2);
        let names = paths(root, dir).unwrap();
        assert_eq!(json!(names), result["pages"]);
        assert_eq!(paths(root, &names[0]).unwrap(), vec![names[0].clone()]);
        let info = run(root, "verify", dir).unwrap();
        assert_eq!(info["ok"], true);
        assert_eq!(info["pages"][1]["title"], "首页");
        assert_eq!(info["pages"][0]["path"], names[0]);
        assert!(output_path(root, &format!("{dir}/dist/app.js")).is_err());

        let index = run(root, "index", dir).unwrap();
        assert_eq!(index["pages"], 2);
        let body = fs::read_to_string(output_path(root, text(&index, "path")).unwrap()).unwrap();
        assert!(body.contains("第二页 &amp; #%20.htm"));
        assert!(body.contains("首页 · index.html"));
        assert!(body.contains("&lt;script&gt;bad()&lt;/script&gt;"));
        assert!(!body.contains("<script>"));
        assert!(body.contains("%20%26%20%23%2520.htm"));
        assert!(body.contains("default-src 'none'"));
        assert!(!body.contains("must not run"));
        assert_eq!(
            fs::read_to_string(root.join(dir).join("index.html")).unwrap(),
            original
        );
        let first = run(root, "zip", dir).unwrap();
        assert_eq!(first["files"], 5);
        let second = run(root, "zip", ".").unwrap();
        assert_ne!(first["path"], second["path"]);
        assert_eq!(second["files"], 5);
        let restored = run(root, "extract", text(&first, "path")).unwrap();
        assert_ne!(result["path"], restored["path"]);
        assert_eq!(restored["pageCount"], 3);
        let next = run(root, "index", text(&restored, "path")).unwrap();
        assert_eq!(next["pages"], 2);
        let reader = viewer::build(root, text(&next, "path"), true).unwrap();
        assert_eq!(reader.matches("\"body\":").count(), 2);
        assert_eq!(
            fs::read_to_string(root.join(text(&restored, "path")).join("dist/app.js")).unwrap(),
            "throw new Error('must not run')"
        );
    }

    #[test]
    fn static_checks_report_invalid_pages_and_limit_summaries() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        fs::write(root.join("broken.html"), [0xff, 0xfd]).unwrap();
        fs::write(root.join("empty.htm"), "not a page").unwrap();
        fs::write(
            root.join("home.html"),
            r#"<main><img src="https://example.org/no-network"></main>"#,
        )
        .unwrap();
        for n in 0..70 {
            fs::write(root.join(format!("p{n}.htm")), "<p>Hello</p>").unwrap();
        }
        let result = run(root, "verify", ".").unwrap();
        assert_eq!(result["ok"], false);
        assert_eq!(result["failed"], 2);
        assert_eq!(result["externalResources"], 1);
        assert_eq!(result["pageCount"], 73);
        assert_eq!(result["pages"].as_array().unwrap().len(), 64);
        assert_eq!(paths(root, ".").unwrap().len(), 73);
    }

    #[test]
    fn invalid_paths_and_zip_entries_never_escape_or_leave_partial_files() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        fs::write(root.join("important.html"), "original").unwrap();
        for bad in [
            "../important.html",
            "/absolute.html",
            "a/../../x.html",
            r"..\windows.html",
            r"C:\absolute.html",
            "CON.html",
            "LPT1.txt",
            ".env",
            "a:stream.htm",
            "a/./b.html",
            "a/b./c.htm",
            "a//b.html",
            "evil.exe",
            "a.lnk",
            "a.zip",
        ] {
            archive(root, &[("ok.htm", b"<p>ok</p>"), (bad, b"overwrite")]);
            assert!(run(root, "extract", "source.zip").is_err(), "{bad}");
            assert_eq!(fs::read_dir(root).unwrap().count(), 2, "{bad}");
            assert_eq!(
                fs::read_to_string(root.join("important.html")).unwrap(),
                "original"
            );
        }
        archive(root, &[("a.htm", b"ok"), ("A.HTM", b"bad")]);
        assert!(run(root, "extract", "source.zip").is_err());
        for bad in [
            "../outside.html",
            "/outside.html",
            "a:stream.htm",
            r"..\outside.zip",
        ] {
            assert!(output_path(root, bad).is_err());
            for op in ["verify", "index", "zip", "extract"] {
                assert!(run(root, op, bad).is_err());
            }
        }
    }

    #[test]
    fn symlinks_hardlinks_and_high_ratio_entries_are_rejected() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let mut writer = ZipWriter::new(File::create(root.join("source.zip")).unwrap());
        writer
            .add_symlink("link.html", "../../outside", SimpleFileOptions::default())
            .unwrap();
        writer.finish().unwrap();
        assert!(run(root, "extract", "source.zip").is_err());
        archive(root, &[("bomb.htm", &vec![b'x'; 2 * MIB as usize])]);
        assert!(run(root, "extract", "source.zip")
            .unwrap_err()
            .contains("压缩比"));
        assert_eq!(fs::read_dir(root).unwrap().count(), 1);
        let external = tempfile::NamedTempFile::new_in(root.parent().unwrap()).unwrap();
        fs::hard_link(external.path(), root.join("linked.html")).unwrap();
        assert!(output_path(root, "linked.html").is_err());
        assert!(run(root, "zip", ".").is_err());
        assert!(run(root, "verify", "linked.html").is_err());
    }

    #[test]
    fn mismatched_local_and_central_entry_names_fail_closed() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        archive(root, &[("good.html", b"<p>hello</p>")]);
        let path = root.join("source.zip");
        let mut data = fs::read(&path).unwrap();
        let start = data.windows(9).position(|s| s == b"good.html").unwrap();
        data[start..start + 9].copy_from_slice(b"evil.html");
        fs::write(path, data).unwrap();
        assert!(run(root, "extract", "source.zip").is_err());
        assert_eq!(fs::read_dir(root).unwrap().count(), 1);
    }
}
