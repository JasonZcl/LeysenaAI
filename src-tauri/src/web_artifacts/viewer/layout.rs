//! Data-only layout reconciliation. Match pages by their screenshot or by
//! unique visible text, never by archive order or a guessed numeric suffix.
//! No reference page, script, photograph or remote address becomes a page.
use super::{read_file, MAX_OUTPUT, MAX_PAGES, MIB};
use crate::store::{text, Result};
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{collections::HashSet, path::Path, sync::LazyLock};

const INVALID: &str = "参考画布格式或尺寸无效，未改变现有布局";
const MISMATCH: &str = "无法唯一匹配全部页面和参考图，未套用该布局";
const MAX_THEME: usize = 6 * MIB as usize;
pub(super) const FOLDER: &str = "stitch-layouts";

#[derive(Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Layout {
    pub title: String,
    groups: Vec<String>,
    pub items: Vec<Item>,
    pub style: String,
    pub licenses: String,
}

#[derive(Serialize, Deserialize, Debug)]
#[serde(deny_unknown_fields)]
pub(super) struct Item {
    pub path: String,
    pub name: String,
    pub kind: String,
    pub alias: String,
    pub group: i32,
    pub no: u32,
    x: i32,
    y: i32,
    w: u32,
    h: u32,
}

fn collection(kind: &str) -> Option<&'static str> {
    match kind {
        "page" => Some("pages"),
        "image" => Some("references"),
        "design" => Some("notes"),
        _ => None,
    }
}

fn field<'a>(data: &'a Value, key: &str) -> &'a [Value] {
    data[key].as_array().map(Vec::as_slice).unwrap_or_default()
}

fn valid_label(s: &str) -> bool {
    !s.trim().is_empty() && s.len() <= 384 && !s.chars().any(char::is_control)
}

fn valid_css(s: &str) -> bool {
    if s.len() > MAX_THEME || s.contains('<') || s.contains('\0') {
        return false;
    }
    // Network requests are also blocked by the reader's CSP. Keep the
    // portable stylesheet free from imports and external font requests.
    static URL: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r#"(?i)url\(\s*['"]?([^\s'")]+)"#).unwrap());
    let lower = s.to_ascii_lowercase();
    !lower.contains("@import")
        && !lower.contains("javascript:")
        && URL.captures_iter(&lower).all(|c| {
            c[1].starts_with("data:font/")
                || c[1].starts_with("data:image/")
                || c[1].starts_with('#')
        })
}

// The workspace and IPC do not decide where to read a layout. Different
// projects with the same screen count must not inherit each other's data.
pub(super) fn filename(data: &Value) -> String {
    let mut ids = Vec::new();
    for key in ["pages", "references", "notes"] {
        for p in field(data, key) {
            // Visible text disambiguates unrelated projects with generic
            // titles and paths. Script-only and remote URL changes are OK.
            let signature = (key == "pages").then(|| fingerprint(text(p, "body")));
            ids.push((key, text(p, "name"), text(p, "title"), signature));
        }
    }
    ids.sort_unstable();
    let mut hash = Sha256::new();
    for (key, path, title, signature) in ids {
        for v in [key, path, title] {
            hash.update(v.as_bytes());
            hash.update([0])
        }
        if let Some(signature) = signature {
            hash.update(signature)
        }
    }
    let key: String = hash
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    format!("{key}.json")
}

impl Layout {
    pub(super) fn valid(&self, data: &Value) -> bool {
        let n = field(data, "pages").len();
        if self.items.len() != n + field(data, "references").len() + field(data, "notes").len()
            || self.groups.is_empty()
            || self.groups.len() > MAX_PAGES
            || !self.groups.iter().all(|g| valid_label(g))
            || !valid_label(&self.title)
            || self.licenses.len() > 256 * 1024
            || !valid_css(&self.style)
        {
            return false;
        }
        let mut paths = HashSet::new();
        let mut aliases = HashSet::new();
        let mut numbers = HashSet::new();
        for it in &self.items {
            let Some(key) = collection(&it.kind) else {
                return false;
            };
            if !valid_label(&it.name)
                || !(8..=20000).contains(&it.w)
                || !(8..=20000).contains(&it.h)
                || it.x.unsigned_abs() > 200_000
                || it.y.unsigned_abs() > 200_000
                || !paths.insert(&it.path)
                || !field(data, key).iter().any(|p| text(p, "name") == it.path)
            {
                return false;
            }
            if it.kind == "page" {
                if it.no == 0
                    || it.no as usize > n
                    || !numbers.insert(it.no)
                    || it.group < 0
                    || it.group as usize >= self.groups.len()
                    || !it.alias.strip_suffix(".html").is_some_and(|a| {
                        !a.is_empty()
                            && a.len() < 100
                            && a.bytes()
                                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
                    })
                    || !aliases.insert(it.alias.to_ascii_lowercase())
                {
                    return false;
                }
            } else if it.group != -1 || it.no != 0 || !it.alias.is_empty() {
                return false;
            }
        }
        true
    }
}

pub(super) fn load(profiles: &Path, data: &Value) -> Option<Layout> {
    let root = super::super::checked_root(profiles).ok()?;
    let path = super::super::output_path(&root, &filename(data)).ok()?;
    let raw = read_file(&path, 8 * MIB).ok()?;
    let layout: Layout = serde_json::from_slice(&raw).ok()?;
    layout.valid(data).then_some(layout)
}

fn fingerprint(body: &str) -> [u8; 32] {
    static HIDDEN: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?is)<(?:script|style)\b[^>]*>.*?</(?:script|style)\s*>").unwrap()
    });
    let stripped = HIDDEN.replace_all(body, "");
    let html = scraper::Html::parse_document(&stripped);
    let mut hasher = Sha256::new();
    if let Some(node) = html
        .select(&scraper::Selector::parse("body").unwrap())
        .next()
    {
        for s in node.text() {
            for part in s.split_whitespace() {
                hasher.update(part.as_bytes());
                hasher.update([0])
            }
        }
    }
    hasher.finalize().into()
}

fn only<'a>(mut iter: impl Iterator<Item = &'a Value>) -> Option<&'a Value> {
    let first = iter.next()?;
    iter.next().is_none().then_some(first)
}

fn reference_title(raw: &str) -> String {
    let head = String::from_utf8_lossy(&raw.as_bytes()[..raw.len().min(8192)]);
    let title = head
        .split_once("<title>")
        .and_then(|(_, s)| s.split_once("</title>"))
        .map(|(t, _)| t.split('·').next().unwrap_or(t).trim())
        .filter(|s| valid_label(s) && *s != "页面总览" && *s != "全景画布")
        .unwrap_or("Stitch 设计项目");
    title.to_owned()
}

// Accept the older single-file canvas export as a layout reference. Only
// parse its inert JSON payload. Never open it in a browser to import it.
pub(super) fn reconcile(reference: &Path, data: &Value) -> Result<Layout> {
    let meta = std::fs::symlink_metadata(reference).map_err(|_| INVALID)?;
    if !reference.is_absolute() || !meta.is_file() || super::super::linked(&meta) {
        return Err(INVALID.into());
    }
    super::super::ensure_single_link(reference)?;
    let raw = String::from_utf8(read_file(reference, MAX_OUTPUT as u64)?).map_err(|_| INVALID)?;
    let payload = raw
        .split_once(r#"<script type="application/json" id="data">"#)
        .and_then(|(_, rest)| rest.split_once("</script>"))
        .map(|p| p.0)
        .ok_or(INVALID)?;
    let doc: Value = serde_json::from_str(payload).map_err(|_| INVALID)?;
    // Our own portable canvas can also be chosen as a reference.
    if let Ok(layout) = serde_json::from_value::<Layout>(doc["layout"].clone()) {
        if filename(&doc) == filename(data) && layout.valid(data) {
            return Ok(layout);
        }
        return Err(MISMATCH.into());
    }
    let groups = serde_json::from_value(doc["groups"].clone()).map_err(|_| INVALID)?;
    let cells = doc["items"].as_array().ok_or(INVALID)?;
    if cells.len() > 2 * MAX_PAGES + 8 {
        return Err(INVALID.into());
    }
    let screens = field(data, "pages");
    let signatures: Vec<_> = screens
        .iter()
        .map(|p| fingerprint(text(p, "body")))
        .collect();
    let mut items = Vec::with_capacity(cells.len());
    for cell in cells {
        let kind = text(cell, "kind");
        let entries = field(data, collection(kind).ok_or(INVALID)?);
        let found = if kind == "design" {
            only(entries.iter())
        } else {
            let png = text(cell, "png")
                .strip_prefix("data:image/png;base64,")
                .unwrap_or("");
            let same = only(
                entries
                    .iter()
                    .filter(|p| !png.is_empty() && text(p, "image") == png),
            );
            if kind == "page" {
                let signature = fingerprint(text(cell, "html"));
                let by_body = only(
                    screens
                        .iter()
                        .zip(&signatures)
                        .filter(|(_, s)| **s == signature)
                        .map(|(p, _)| p),
                );
                if let (Some(a), Some(b)) = (same, by_body) {
                    if a["name"] != b["name"] {
                        return Err(MISMATCH.into());
                    }
                }
                same.or_else(|| {
                    (!text(cell, "html").is_empty())
                        .then_some(by_body)
                        .flatten()
                })
            } else {
                same
            }
        }
        .ok_or(MISMATCH)?;
        let number = |k: &str| -> Result<i32> {
            cell[k]
                .as_i64()
                .and_then(|n| i32::try_from(n).ok())
                .ok_or_else(|| INVALID.into())
        };
        let size =
            |k: &str| -> Result<u32> { u32::try_from(number(k)?).map_err(|_| INVALID.into()) };
        let page = kind == "page";
        let alias = if page {
            let file = text(cell, "file").rsplit('/').next().unwrap_or_default();
            file.split_once('-')
                .filter(|(s, _)| s.bytes().all(|b| b.is_ascii_digit()))
                .map_or(file, |(_, n)| n)
        } else {
            ""
        };
        items.push(Item {
            path: text(found, "name").to_owned(),
            kind: kind.to_owned(),
            name: text(cell, "name").to_owned(),
            alias: alias.to_owned(),
            group: if page { number("g")? } else { -1 },
            no: if page { size("no")? } else { 0 },
            x: number("x")?,
            y: number("y")?,
            w: size("w")?,
            h: size("h")?,
        });
    }
    let layout = Layout {
        title: reference_title(&raw),
        groups,
        items,
        style: text(&doc, "style").to_owned(),
        licenses: text(&doc, "licenses").to_owned(),
    };
    if !layout.valid(data) {
        return Err(INVALID.into());
    }
    Ok(layout)
}
