//! A portable, offline reader. Only the bundled viewer runs. Original markup
//! is data inside a script-disabled sandbox, including when saved to disk.
mod layout;
mod portable;
#[cfg(test)]
mod regression;
use super::{checked_root, collect, html, inspect, output_path, relative, MAX_HTML, MIB};
use crate::store::{err, text, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{collections::HashSet, fs::File, io::Read, path::Path};

const MAX_PAGES: usize = 64;
const MAX_INPUT: u64 = 24 * MIB;
const MAX_OUTPUT: usize = 40 * MIB as usize;

fn read_file(path: &Path, limit: u64) -> Result<Vec<u8>> {
    let mut data = Vec::new();
    File::open(path)
        .map_err(err)?
        .take(limit + 1)
        .read_to_end(&mut data)
        .map_err(err)?;
    if data.len() as u64 > limit {
        return Err("内容超过单文件预览限制，请保存网页源码包".into());
    }
    Ok(data)
}

// Resolve a companion screenshot only next to a design screen. Always use
// the same canonical-root, symlink and single-link checks as HTML exports.
fn png(root: &Path, candidate: &Path, remaining: &mut u64) -> Option<String> {
    let file = output_path(root, &relative(root, &candidate).ok()?).ok()?;
    let bytes = read_file(&file, (*remaining).min(6 * MIB)).ok()?;
    if !valid_png(&bytes) {
        return None;
    }
    *remaining -= bytes.len() as u64;
    Some(STANDARD.encode(&bytes))
}

fn valid_png(bytes: &[u8]) -> bool {
    if !bytes.starts_with(b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR") || bytes.len() < 33 {
        return false;
    }
    let w = u32::from_be_bytes(bytes[16..20].try_into().unwrap());
    let h = u32::from_be_bytes(bytes[20..24].try_into().unwrap());
    w > 0 && h > 0 && w.saturating_mul(h) <= 24_000_000
}

fn document(root: &Path, name: &str, gallery: bool, profiles: Option<&Path>) -> Result<Value> {
    let root = checked_root(root)?;
    let source = output_path(&root, name)?;
    if !html(&source) {
        return Err("仅支持预览 HTML 页面".into());
    }
    let dir = source.parent().ok_or("页面目录不可用")?;
    let mut assets = Vec::new();
    let names = if gallery {
        let (mut names, other): (Vec<_>, Vec<_>) = collect(&root, dir, false)?
            .into_iter()
            .partition(|p| html(Path::new(p)));
        assets = other;
        let index = relative(&root, &source)?;
        names.retain(|p| p != &index && !super::generated_index(&root.join(p)));
        names
    } else {
        vec![relative(&root, &source)?]
    };
    if names.is_empty() || names.len() > MAX_PAGES {
        return Err("单文件预览支持 1 至 64 页，请保存网页源码包".into());
    }
    let mut remaining = MAX_INPUT;
    let mut pages = Vec::with_capacity(names.len());
    let mut screenshots = HashSet::new();
    // Reserve space for every HTML page first. A large optional screenshot
    // on page one must never crowd the later pages out of the preview.
    for name in names {
        let path = output_path(&root, &name)?;
        let data = read_file(&path, remaining.min(MAX_HTML))?;
        remaining -= data.len() as u64;
        let body = String::from_utf8(data).map_err(|_| "HTML 需要使用 UTF-8 编码")?;
        let title = inspect(&path)
            .map(|(_, title, _)| title)
            .unwrap_or_default();
        let link = relative(dir, &path)?;
        pages.push(json!({"name":link,"title":title,"body":body,"image":null}));
    }
    for page in &mut pages {
        let path = dir.join(page["name"].as_str().ok_or("缺少页面名称")?);
        if path
            .file_name()
            .is_some_and(|f| f.eq_ignore_ascii_case("code.html"))
        {
            let candidate = path.with_file_name("screen.png");
            screenshots.insert(relative(&root, &candidate)?.to_lowercase());
            page["image"] = json!(png(&root, &candidate, &mut remaining));
        }
    }
    let mut references = Vec::new();
    let mut notes = Vec::new();
    // Include only the design export's conventional companions. Do not
    // expose arbitrary images and text files alongside ordinary HTML pages.
    if !screenshots.is_empty() {
        for name in assets {
            let path = root.join(&name);
            let Some(file) = path.file_name().and_then(|s| s.to_str()) else {
                continue;
            };
            let file = file.to_ascii_lowercase();
            if file == "screen.png"
                && references.len() < MAX_PAGES
                && !screenshots.contains(&name.to_lowercase())
            {
                if let Some(image) = png(&root, &path, &mut remaining) {
                    references.push(json!({"name":relative(dir,&path)?,"image":image}));
                }
            } else if (file == "design.md"
                || file == "design_system.md"
                || file.ends_with("_design_system.md"))
                && notes.len() < 8
            {
                if let Ok(bytes) = read_file(&output_path(&root, &name)?, remaining.min(512 * 1024))
                {
                    if let Ok(value) = String::from_utf8(bytes) {
                        remaining -= value.len() as u64;
                        notes.push(json!({"name":relative(dir,&path)?,"text":value}));
                    }
                }
            }
        }
    }
    let mut data = json!({"pages":pages,"references":references,"notes":notes});
    if is_design(&data) {
        media(&root, dir, &mut data, &mut remaining);
        if let Some(layout) = profiles.and_then(|p| layout::load(p, &data)) {
            data["layout"] = json!(layout);
        }
    }
    Ok(data)
}

fn canvas_template() -> String {
    let script = concat!(
        "(function(){'use strict';\n",
        include_str!("viewer/canvas.js"),
        "\n",
        include_str!("viewer/board.js"),
        "\n",
        include_str!("viewer/prototype.js"),
        "\n",
        include_str!("viewer/preview.js"),
        "\n})();"
    )
    .replace("\r\n", "\n");
    let css = include_str!("viewer/canvas.css").replace("\r\n", "\n");
    let digest = STANDARD.encode(Sha256::digest(script.as_bytes()));
    include_str!("viewer/canvas.html")
        .replace("\r\n", "\n")
        .replace("__SCRIPT_HASH__", &digest)
        .replace("__VIEWER_STYLE__", &css)
        .replace("__VIEWER_SCRIPT__", &script)
}

fn is_design(data: &Value) -> bool {
    data["pages"].as_array().is_some_and(|p| {
        p.len() > 1
            && p.iter().all(|s| {
                text(s, "name").to_ascii_lowercase().ends_with("/code.html")
                    && s["image"].is_string()
            })
    })
}

pub(crate) fn layouts(app: &tauri::AppHandle) -> std::path::PathBuf {
    use tauri::Manager;
    app.state::<crate::Workspace>()
        .path
        .with_file_name(layout::FOLDER)
}

pub(crate) fn for_app(
    app: &tauri::AppHandle,
    root: &Path,
    name: &str,
    gallery: bool,
) -> Result<String> {
    let data = document(root, name, gallery, Some(&layouts(app)))?;
    render(&data)
}

#[cfg(test)]
pub(crate) fn build(root: &Path, name: &str, gallery: bool) -> Result<String> {
    render(&document(root, name, gallery, None)?)
}

// Local companion PNGs are matched by page directory. Do not fetch any URL,
// follow a relative traversal, or include arbitrary files from the project.
fn media(root: &Path, dir: &Path, data: &mut Value, remaining: &mut u64) {
    static IMAGE: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(r#"(?i)(?:^|[\s"'(=])(?:\./)?(images/[a-z0-9_-]{1,110}\.png)\b"#).unwrap()
    });
    let mut photos = Vec::<String>::new();
    for page in data["pages"].as_array_mut().unwrap() {
        let path = dir.join(text(page, "name"));
        let Some(parent) = path.parent() else {
            continue;
        };
        let mut paths = serde_json::Map::new();
        for captures in IMAGE.captures_iter(text(page, "body")).take(80) {
            let key = &captures[1];
            if paths.contains_key(key) || photos.len() >= 64 || paths.len() >= 16 {
                continue;
            }
            let Some(image) = png(root, &parent.join(key), remaining) else {
                continue;
            };
            let index = photos.iter().position(|p| *p == image).unwrap_or_else(|| {
                let i = photos.len();
                photos.push(image);
                i
            });
            paths.insert(key.to_owned(), json!(index));
        }
        if !paths.is_empty() {
            page["media"] = Value::Object(paths)
        }
    }
    data["photos"] = json!(photos);
}

#[derive(Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Edition {
    pub mapped: bool,
    pub links: Option<usize>,
    pub design: bool,
}

// A reference is selected explicitly via a native file picker. It is never
// supplied by a model, downloaded page, automatic lookup or archive path.
pub(crate) fn publish(
    root: &Path,
    name: &str,
    profiles: &Path,
    reference: Option<&Path>,
    destination: &Path,
) -> Result<Edition> {
    use std::io::Write;
    let dir = checked_root(destination)?;
    let mut data = document(root, name, true, Some(profiles))?;
    let design = is_design(&data);
    let mut pending = None;
    if let Some(path) = reference {
        if !design
            || !path
                .extension()
                .is_some_and(|s| s.eq_ignore_ascii_case("html"))
        {
            return Err("需要多页设计和可用的参考画布 HTML".into());
        }
        let layout = layout::reconcile(path, &data)?;
        let bytes = serde_json::to_vec(&layout).map_err(err)?;
        if bytes.len() > 8 * MIB as usize {
            return Err("参考样式过大".into());
        }
        let parent = profiles.parent().ok_or("缺少应用数据目录")?;
        checked_root(parent)?;
        if !profiles.try_exists().map_err(err)? {
            std::fs::create_dir(profiles).map_err(err)?
        }
        let base = checked_root(profiles)?;
        let profile = base.join(layout::filename(&data));
        if !profile.try_exists().map_err(err)? {
            let mut staging = tempfile::NamedTempFile::new_in(&base).map_err(err)?;
            staging.write_all(&bytes).map_err(err)?;
            pending = Some((staging, profile));
        } else if layout::load(&base, &data)
            .and_then(|l| serde_json::to_vec(&l).ok())
            .as_deref()
            != Some(&bytes)
        {
            return Err("该项目已有另一套布局，未覆盖原有设置".into());
        }
        data["layout"] = json!(layout);
    }
    let html = render(&data)?;
    let mut tmp = tempfile::NamedTempFile::new_in(&dir).map_err(err)?;
    tmp.write_all(html.as_bytes()).map_err(err)?;
    let filename = if data["layout"].is_object() {
        "全景画布.html"
    } else {
        "页面总览.html"
    };
    tmp.persist_noclobber(dir.join(filename))
        .map_err(|_| "画布文件已存在或无法写入，未覆盖任何文件")?;
    if let Some((staging, path)) = pending {
        staging
            .persist_noclobber(path)
            .map_err(|_| "已保存画布，无法保存参考布局")?;
    }
    let layout = serde_json::from_value::<layout::Layout>(data["layout"].clone()).ok();
    let links = layout
        .as_ref()
        .and_then(|layout| portable::write(&data, layout, &dir.join("离线源码.zip")).ok());
    Ok(Edition {
        mapped: layout.is_some(),
        links,
        design,
    })
}

fn template() -> String {
    let script = include_str!("viewer.js").replace("\r\n", "\n");
    let digest = STANDARD.encode(Sha256::digest(script.as_bytes()));
    include_str!("viewer.html")
        .replace("__SCRIPT_HASH__", &digest)
        .replace("__VIEWER_SCRIPT__", &script)
}

fn render(data: &Value) -> Result<String> {
    // Do not concatenate any remote text into the script or a raw HTML tag.
    let html = if is_design(data) {
        canvas_template()
    } else {
        template()
    };
    let data = serde_json::to_string(data)
        .map_err(err)?
        .replace('<', "\\u003c")
        .replace('>', "\\u003e")
        .replace('&', "\\u0026");
    let document = html.replace("__VIEWER_DATA__", &data);
    if document.len() > MAX_OUTPUT {
        return Err("预览文件过大，请使用网页源码包".into());
    }
    Ok(document)
}

fn saved_document(value: &str, canvas: bool) -> Result<String> {
    const INVALID: &str = "离线预览目录无效";
    let data: Value = serde_json::from_str(value).map_err(|_| "离线预览文件已损坏")?;
    let mut paths = HashSet::new();
    let valid_image = |v: &Value| {
        v.as_str().is_some_and(|s| {
            s.len() <= 8 * MIB as usize && STANDARD.decode(s).is_ok_and(|b| valid_png(&b))
        })
    };
    let photos = match data.get("photos") {
        Some(v) => v
            .as_array()
            .filter(|l| l.len() <= 64 && l.iter().all(&valid_image))
            .ok_or(INVALID)?
            .len(),
        None => 0,
    };
    for (key, min, max, field) in [
        ("pages", 1, MAX_PAGES, "body"),
        ("references", 0, MAX_PAGES, "image"),
        ("notes", 0, 8, "text"),
    ] {
        let list = data[key]
            .as_array()
            .filter(|l| (min..=max).contains(&l.len()))
            .ok_or(INVALID)?;
        for entry in list {
            let name = entry["name"].as_str().ok_or(INVALID)?;
            if !paths.insert(name)
                || !entry[field].is_string()
                || !(entry["title"].is_null() || entry["title"].is_string())
                || ((key == "references" || !entry["image"].is_null())
                    && !valid_image(&entry["image"]))
            {
                return Err(INVALID.into());
            }
            if let Some(media) = entry.get("media") {
                if !media.as_object().is_some_and(|m| {
                    m.len() <= 16
                        && m.values()
                            .all(|i| i.as_u64().is_some_and(|n| n < photos as u64))
                }) {
                    return Err(INVALID.into());
                }
            }
        }
    }
    if canvas && !is_design(&data) {
        return Err(INVALID.into());
    }
    if let Some(raw) = data.get("layout") {
        let layout: layout::Layout =
            serde_json::from_value(raw.clone()).map_err(|_| "画布布局无效")?;
        if !is_design(&data) || !layout.valid(&data) {
            return Err("画布布局与页面不匹配".into());
        }
    }
    render(&data)
}

// Reopen any supported version of our canvas by extracting only its inert
// payload. The HTML, executable portions and hash are always regenerated
// locally. Legacy galleries require the complete known template.
pub(crate) fn single(path: &Path, title: &str) -> Result<String> {
    let raw =
        String::from_utf8(read_file(path, MAX_OUTPUT as u64)?).map_err(|_| "仅支持 UTF-8 网页")?;
    if raw.as_bytes().get(..512.min(raw.len())).is_some_and(|h| {
        String::from_utf8_lossy(h).contains(r#"<meta name="leysena-reader" content="canvas-v2">"#)
    }) {
        let value = raw
            .split_once(r#"<script type="application/json" id="data">"#)
            .and_then(|(_, r)| r.split_once("</script>"))
            .map(|s| s.0)
            .ok_or("画布数据缺失")?;
        return saved_document(value, true);
    }
    if let Some((head, tail)) = template().split_once("__VIEWER_DATA__") {
        if let Some(value) = raw.strip_prefix(head).and_then(|s| s.strip_suffix(tail)) {
            return saved_document(value, false);
        }
    }
    if raw.len() > MAX_HTML as usize || raw.contains('\0') {
        return Err("请选择 8 MiB 以内的 HTML 文件".into());
    }
    let (_, name, _) = inspect(path)?;
    render(
        &json!({"pages":[{"name":title,"title":name,"body":raw,"image":null}],"references":[],"notes":[]}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    #[ignore = "opt-in, uses an extracted screen directory and a separate HTML layout only"]
    fn export_referenced_canvas() {
        let path = |key| {
            std::path::PathBuf::from(std::env::var_os(key).expect("missing offline test argument"))
        };
        let input = path("LEYSENA_SCREENS");
        let reference = path("LEYSENA_LAYOUT");
        let output = path("LEYSENA_CANVAS_OUT");
        let profiles = output.join("stitch-layouts");
        assert!(input.is_absolute() && output.is_absolute() && reference.is_absolute());
        let before = document(&input, "index.html", true, None).unwrap();
        let edition = publish(&input, "index.html", &profiles, Some(&reference), &output).unwrap();
        assert!(edition.mapped && edition.design);
        let report = document(&input, "index.html", true, Some(&profiles)).unwrap();
        assert_eq!(before["pages"], report["pages"]);
        assert_eq!(before["references"], report["references"]);
        assert_eq!(before["notes"], report["notes"]);
        let expected = render(&report).unwrap();
        assert_eq!(
            std::fs::read_to_string(output.join("全景画布.html")).unwrap(),
            expected
        );
        assert_eq!(
            single(&output.join("全景画布.html"), "画布").unwrap(),
            expected
        );
        println!(
            "CANVAS: {} items, {} pages, {} files referenced, {} links, {} bytes, {}",
            report["layout"]["items"].as_array().unwrap().len(),
            report["pages"].as_array().unwrap().len(),
            report["photos"].as_array().unwrap().len(),
            edition.links.unwrap_or_default(),
            expected.len(),
            layout::filename(&report)
        );
        assert!(edition.links.is_some());
    }

    #[test]
    fn reader_never_executes_the_chosen_document_or_guide() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let example="<!doctype html><title>Demo</title><p>Example &amp; text</p><script>window.danger=1</script>";
        let page = root.join("code.html");
        fs::write(&page, example).unwrap();
        fs::write(
            root.join("DESIGN.md"),
            "</script><script>prompt(1)</script>",
        )
        .unwrap();
        fs::write(root.join("unrelated.md"), "unrelated-note").unwrap();
        fs::write(root.join("index.html"), "<main>Navigation</main>").unwrap();
        let saved = build(root, "index.html", true).unwrap();
        assert_eq!(saved.matches("</script>").count(), 2);
        assert!(!saved.contains("unrelated-note"));
        assert!(saved.contains("\\u003cscript\\u003eprompt(1)"));
        assert!(saved.contains("frame.setAttribute(\"sandbox\", \"\")"));
        let file = root.join("gallery.html");
        fs::write(&file, &saved).unwrap();
        assert_eq!(single(&file, "Gallery").unwrap(), saved);
        fs::write(&file, format!("{saved}<script>window.danger=2</script>")).unwrap();
        let reopened = single(&file, "Edited").unwrap();
        assert_eq!(reopened.matches("</script>").count(), 2);
        assert!(!reopened.contains("<script>window.danger"));
        let html = single(&page, "Demo").unwrap();
        assert!(!html.contains("<script>window.danger"));
        assert!(html.contains("Example \\u0026amp; text"));
    }
}
