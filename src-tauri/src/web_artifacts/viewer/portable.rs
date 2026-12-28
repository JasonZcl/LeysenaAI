//! Optional developer bundle for a fully matched layout. All code comes
//! from the current export. The application's reader never executes it.
use super::{layout::Layout, STANDARD};
use crate::store::{err, text, Result};
use base64::Engine;
use regex::{Captures, Regex};
use serde_json::Value;
use std::{collections::HashMap, io::Write, path::Path, sync::LazyLock};
use zip::{write::SimpleFileOptions, ZipWriter};

const INVALID: &str = "页面或资源与参考布局不一致，已保留原始源码";
const HEAD: &str = r#"<meta charset="utf-8"><meta name="referrer" content="no-referrer"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src data:; form-action 'none'; base-uri 'none'; object-src 'none'"><link rel="stylesheet" href="../assets/style.css">"#;

fn escape(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

fn rewrite(page: &Value, files: &HashMap<&str, String>) -> Result<(String, usize)> {
    static REMOTE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r#"(?is)<script\b[^>]*(?:src\s*=|id=["']tailwind-config["'])[^>]*>.*?</script\s*>|<link\b[^>]*>|<base\b[^>]*>|\s+data-stitch-original-script="[^"]*""#).unwrap()
    });
    static TARGET: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r#"(?:\.\./)?[a-zA-Z0-9_-]+/([a-zA-Z0-9_-]+\.html)\b"#).unwrap()
    });
    static MEDIA: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r#"(?i)(?:\./)?(images/[a-z0-9_-]+\.png)\b"#).unwrap());
    static PHOTO: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r#"https://lh3\.googleusercontent\.com/[^'"\s<>]+"#).unwrap());
    static HEAD_TAG: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)<head\b[^>]*>").unwrap());
    let html = REMOTE.replace_all(text(page, "body"), "");
    if !HEAD_TAG.is_match(&html) {
        return Err(INVALID.into());
    }
    let html = HEAD_TAG.replace(&html, |_: &Captures| format!("<head>{HEAD}"));
    let mut complete = true;
    let mut count = 0;
    let html = TARGET.replace_all(&html, |m: &Captures| {
        if let Some(dest) = files.get(&m[1]) {
            count += 1;
            dest.clone()
        } else {
            complete = false;
            String::new()
        }
    });
    let mut media = |key: &str| -> String {
        if let Some(n) = page["media"][key].as_u64().filter(|n| *n < 64) {
            format!("../assets/photo-{}.png", n + 1)
        } else {
            complete = false;
            String::new()
        }
    };
    let mut n = 0;
    let html = PHOTO.replace_all(&html, |_: &Captures| {
        n += 1;
        media(&format!("images/image_{n}.png"))
    });
    let html = MEDIA.replace_all(&html, |m: &Captures| media(&m[1]));
    if !complete
        || html.contains("https://")
        || html.contains("http://")
            && html
                .replace("http://www.w3.org/2000/svg", "")
                .contains("http://")
    {
        return Err(INVALID.into());
    }
    Ok((html.into_owned(), count))
}

// Write only fixed or validated portable names, never paths taken verbatim
// from the input. Build in a sibling temp file and expose a complete ZIP.
pub(super) fn write(data: &Value, layout: &Layout, path: &Path) -> Result<usize> {
    if !layout.valid(data) || layout.style.is_empty() {
        return Err(INVALID.into());
    }
    let parent = path.parent().ok_or(INVALID)?;
    let mut file = tempfile::NamedTempFile::new_in(parent).map_err(err)?;
    let mut writer = ZipWriter::new(file.as_file_mut());
    let mut write = |name: &str, bytes: &[u8]| -> Result<()> {
        writer
            .start_file(name, SimpleFileOptions::default())
            .map_err(err)?;
        writer.write_all(bytes).map_err(err)
    };
    write("assets/style.css", layout.style.as_bytes())?;
    write("assets/LICENSES.txt", layout.licenses.as_bytes())?;
    let decode =
        |v: &Value| -> Result<Vec<u8>> { STANDARD.decode(v.as_str().ok_or(INVALID)?).map_err(err) };
    for (i, item) in data["photos"].as_array().ok_or(INVALID)?.iter().enumerate() {
        write(&format!("assets/photo-{}.png", i + 1), &decode(item)?)?;
    }
    for (i, item) in data["references"]
        .as_array()
        .ok_or(INVALID)?
        .iter()
        .enumerate()
    {
        write(
            &format!("references/{:02}.png", i + 1),
            &decode(&item["image"])?,
        )?;
    }
    for (i, item) in data["notes"].as_array().ok_or(INVALID)?.iter().enumerate() {
        write(
            &format!("design/guide-{}.md", i + 1),
            text(item, "text").as_bytes(),
        )?;
    }
    let mut cells: Vec<_> = layout.items.iter().filter(|i| i.kind == "page").collect();
    cells.sort_by_key(|i| i.no);
    let files: HashMap<_, _> = cells
        .iter()
        .map(|i| (i.alias.as_str(), format!("{:02}-{}", i.no, i.alias)))
        .collect();
    let pages = data["pages"].as_array().ok_or(INVALID)?;
    let title = escape(&layout.title);
    let mut index = format!(
        r#"<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>{title}</title>
<style>*{{box-sizing:border-box}}body{{font:14px/1.5 system-ui,sans-serif;background:#151619;color:#f4f4f5;max-width:1280px;margin:auto;padding:32px}}main{{display:grid;grid-template-columns:repeat(auto-fill,minmax(165px,1fr));gap:24px}}a{{text-decoration:none;color:inherit}}a:hover{{color:#97c9ff}}img{{display:block;width:100%;height:300px;object-fit:contain;background:#202226;border-radius:9px;margin-bottom:8px}}small{{color:#9ca3af;margin-right:8px}}</style><h1>{title}</h1><main>"#
    );
    let mut links = 0;
    for cell in cells {
        let page = pages
            .iter()
            .find(|p| text(p, "name") == cell.path)
            .ok_or(INVALID)?;
        let f = files.get(cell.alias.as_str()).ok_or(INVALID)?;
        let (source, count) = rewrite(page, &files)?;
        links += count;
        let image = format!("screens/{:02}.png", cell.no);
        write(&image, &decode(&page["image"])?)?;
        write(&format!("pages/{f}"), source.as_bytes())?;
        index.push_str(&format!(
            r#"<a href="pages/{f}"><img src="{image}" alt=""><small>{:02}</small>{}</a>"#,
            cell.no,
            escape(&cell.name)
        ));
    }
    index.push_str("</main></html>");
    write("index.html", index.as_bytes())?;
    writer.finish().map_err(err)?;
    file.persist_noclobber(path).map_err(err)?;
    Ok(links)
}
