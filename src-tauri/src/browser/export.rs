//! Browser downloads are denied unless an approved operation has armed a
//! one-shot gate on this exact tab. No website chooses a project path.
use super::{scope, Result, STALE};
use crate::workspace_tools::{ensure_single_link, WorkspaceTools};
use reqwest::Url;
use std::{
    fs::{self, File},
    io::{self, Read, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tauri::webview::DownloadEvent;
use tokio::sync::oneshot;
use tokio_util::sync::CancellationToken;

const DIRECTORY: &str = "leysena-downloads";
const LIMIT: u64 = 100 * 1024 * 1024;
const TOO_LARGE: &str = "文件超过 100 MiB，未保存到导出目录";
const BAD_FILE: &str = "文件为空、格式不符或未能验证，未保存到导出目录";
const BAD_PATH: &str = "导出目录不可用或路径已变化";
const FAILED: &str = "浏览器下载失败或已中断，未保存到导出目录";
const UNSUPPORTED: &str = "仅支持 ZIP、HTML、PDF、常用图片和文本下载";
const NOT_STARTED: &str = "目标没有启动下载，请读取最新页面检查是否需要登录或选择导出格式";

pub(super) fn valid_link(page: &Url, link: &Url) -> bool {
    if link.scheme() == "blob" {
        return link.as_str().len() <= 8192 && link.origin() == page.origin();
    }
    scope(link).is_some() && scope(link) == scope(page)
}

struct Grant {
    page: Url,
    // Anchors have an exact reviewed destination. JS export buttons can
    // generate a fresh object URL, but only within the approved origin.
    link: Option<Url>,
    directory: PathBuf,
    started: Option<(Url, PathBuf)>,
    deadline: Instant,
    send: oneshot::Sender<Result<PathBuf>>,
}

impl Grant {
    fn start(&mut self, mut url: Url, suggested: &Path) -> Result<PathBuf> {
        if Instant::now() > self.deadline {
            return Err(NOT_STARTED.into());
        }
        url.set_fragment(None);
        if !valid_link(&self.page, &url)
            || self
                .link
                .as_ref()
                .map_or_else(|| url.origin() != self.page.origin(), |link| link != &url)
        {
            return Err("下载地址与批准的链接或网页来源不一致，已阻止下载".into());
        }
        // Discard the entire platform-suggested name, including its parent.
        let extension = suggested
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        let suffix = match extension.as_str() {
            "zip" | "html" | "htm" | "pdf" | "jpeg" | "jpg" | "png" | "gif" | "webp" | "txt"
            | "md" | "json" | "csv" | "css" => extension.as_str(),
            "" | "bin" => "bin",
            _ => return Err(UNSUPPORTED.into()),
        };
        let destination = self.directory.join(format!("payload.{suffix}"));
        self.started = Some((url, destination.clone()));
        Ok(destination)
    }
}

#[derive(Default, Clone)]
pub(super) struct Gate(Arc<Mutex<Option<Grant>>>);

pub(super) struct Pending {
    gate: Gate,
    // The native browser never writes directly into a project. Dropping
    // this temporary directory also cleans cancelled or rejected payloads.
    staging: tempfile::TempDir,
    receive: oneshot::Receiver<Result<PathBuf>>,
    start_by: Instant,
}

impl Drop for Pending {
    fn drop(&mut self) {
        if let Ok(mut gate) = self.gate.0.lock() {
            gate.take();
        }
    }
}

impl Gate {
    pub(super) fn arm(&self, page: Url, href: &str) -> Result<Pending> {
        let mut gate = self.0.lock().map_err(|_| FAILED)?;
        if gate.is_some() {
            return Err("此标签页正在下载文件".into());
        }
        let link = if href.is_empty() {
            None
        } else {
            let mut link = Url::parse(href).map_err(|_| STALE)?;
            if !valid_link(&page, &link) {
                return Err(STALE.into());
            }
            link.set_fragment(None);
            Some(link)
        };
        let staging = tempfile::Builder::new()
            .prefix("leysena-export-")
            .tempdir()
            .map_err(|_| FAILED)?;
        let (send, receive) = oneshot::channel();
        // Large design archives are built before the browser starts the
        // transfer. Keep ordinary link grants short and single-use.
        let wait = if link.is_none() && super::design_site(&page) {
            90
        } else {
            15
        };
        let start_by = Instant::now() + Duration::from_secs(wait);
        *gate = Some(Grant {
            page,
            link,
            directory: staging.path().to_owned(),
            started: None,
            deadline: start_by,
            send,
        });
        Ok(Pending {
            gate: self.clone(),
            staging,
            receive,
            start_by,
        })
    }

    pub(super) fn event(&self, event: DownloadEvent<'_>) -> bool {
        let Ok(mut gate) = self.0.lock() else {
            return false;
        };
        let Some(grant) = gate.as_mut() else {
            return false;
        };
        match event {
            DownloadEvent::Requested { url, destination } if grant.started.is_none() => {
                match grant.start(url, destination) {
                    Ok(path) => {
                        *destination = path;
                        true
                    }
                    Err(error) => {
                        let _ = gate.take().unwrap().send.send(Err(error));
                        false
                    }
                }
            }
            DownloadEvent::Finished {
                mut url,
                path,
                success,
            } => {
                url.set_fragment(None);
                let Some((original, expected)) = &grant.started else {
                    return false;
                };
                if *original != url {
                    return false;
                }
                // macOS may not report a path. In all cases verify only our
                // own target, never follow a different browser-provided path.
                let result = if success && path.as_ref().is_none_or(|p| p == expected) {
                    Ok(expected.clone())
                } else {
                    Err(FAILED.into())
                };
                let _ = gate.take().unwrap().send.send(result);
                false
            }
            _ => false,
        }
    }
}

impl Pending {
    // Webview APIs have no portable transfer progress or cancellation hook.
    // Monitor the isolated staging area (including partial files) and close
    // the tab on an overrun. The final size is checked again on the open file.
    pub(super) async fn finish(
        mut self,
        root: &Path,
        stop: &CancellationToken,
        live: impl Fn() -> bool,
        abort: impl Fn(),
    ) -> Result<(String, u64)> {
        let deadline = tokio::time::sleep(Duration::from_secs(120));
        tokio::pin!(deadline);
        let path = loop {
            tokio::select! {
                biased;
                _ = stop.cancelled() => {
                    abort();
                    return Err("已停止项目任务".into());
                }
                result = &mut self.receive => break result.map_err(|_| FAILED)??,
                _ = &mut deadline => {
                    abort();
                    return Err("下载超过 120 秒，已关闭下载标签页".into());
                }
                _ = tokio::time::sleep(Duration::from_millis(250)) => {
                    if !live() {
                        return Err(super::CLOSED.into());
                    }
                    if Instant::now() > self.start_by && self.gate.0.lock().map_err(|_| FAILED)?
                        .as_ref().is_some_and(|g| g.started.is_none()) {
                        return Err(NOT_STARTED.into());
                    }
                    let oversized = fs::read_dir(self.staging.path()).map_err(|_| FAILED)?
                        .flatten().any(|e| e.metadata().is_ok_and(|m| m.len() > LIMIT));
                    if oversized {
                        abort();
                        return Err(TOO_LARGE.into());
                    }
                }
            }
        };
        let root = root.to_owned();
        let token = stop.clone();
        tokio::task::spawn_blocking(move || {
            let _keep_staging = self;
            import(&root, &path, &token)
        })
        .await
        .map_err(|_| FAILED)?
    }
}

fn import(root: &Path, path: &Path, stop: &CancellationToken) -> Result<(String, u64)> {
    ensure_single_link(path).map_err(|_| BAD_FILE)?;
    let mut file = File::open(path).map_err(|_| BAD_FILE)?;
    let meta = file.metadata().map_err(|_| BAD_FILE)?;
    if !meta.is_file() || meta.len() == 0 {
        return Err(BAD_FILE.into());
    }
    if meta.len() > LIMIT {
        return Err(TOO_LARGE.into());
    }
    let mut head = [0u8; 4096];
    let read = file.read(&mut head).map_err(|_| BAD_FILE)?;
    let head = &head[..read];
    let extension = path.extension().and_then(|s| s.to_str()).ok_or(BAD_FILE)?;
    let actual = if head.starts_with(b"PK\x03\x04") || head.starts_with(b"PK\x05\x06") {
        "zip"
    } else if head.starts_with(b"%PDF-") {
        "pdf"
    } else if head.starts_with(b"\x89PNG\r\n\x1a\n") {
        "png"
    } else if head.starts_with(b"\xff\xd8\xff") {
        "jpg"
    } else if head.starts_with(b"GIF89a") || head.starts_with(b"GIF87a") {
        "gif"
    } else if head.starts_with(b"RIFF") && head.get(8..12) == Some(b"WEBP") {
        "webp"
    } else if head.contains(&0) || head.starts_with(b"MZ") {
        return Err(BAD_FILE.into());
    } else {
        let content = String::from_utf8_lossy(head).to_ascii_lowercase();
        if content.contains("<!doctype html") || content.contains("<html") {
            "html"
        } else if matches!(extension, "txt" | "md" | "json" | "csv" | "css") {
            extension
        } else {
            return Err(BAD_FILE.into());
        }
    };
    if actual != extension
        && extension != "bin"
        && !matches!((extension, actual), ("jpeg", "jpg") | ("htm", "html"))
    {
        return Err(BAD_FILE.into());
    }
    save(root, actual, head.chain(file), meta.len(), stop)
}

fn save(
    root: &Path,
    suffix: &str,
    data: impl Read,
    size: u64,
    stop: &CancellationToken,
) -> Result<(String, u64)> {
    if stop.is_cancelled() {
        return Err("已停止项目任务".into());
    }
    WorkspaceTools::new(root).map_err(|_| BAD_PATH)?;
    if root.canonicalize().map_err(|_| BAD_PATH)? != root {
        return Err(BAD_PATH.into());
    }
    let dir = root.join(DIRECTORY);
    if let Err(e) = fs::create_dir(&dir) {
        if e.kind() != io::ErrorKind::AlreadyExists {
            return Err(BAD_PATH.into());
        }
    }
    // Validate every component, including Windows junctions, before creating
    // any file. Persist atomically without replacing an existing project file.
    WorkspaceTools::new(&dir).map_err(|_| BAD_PATH)?;
    let mut temp = tempfile::NamedTempFile::new_in(&dir).map_err(|_| BAD_PATH)?;
    let written = io::copy(&mut data.take(size + 1), &mut temp).map_err(|_| FAILED)?;
    temp.flush().map_err(|_| FAILED)?;
    if written == 0 || written != size || stop.is_cancelled() {
        return Err(FAILED.into());
    }
    WorkspaceTools::new(&dir).map_err(|_| BAD_PATH)?;
    let name = format!("{}.{}", uuid::Uuid::new_v4().simple(), suffix);
    let saved = temp
        .persist_noclobber(dir.join(&name))
        .map_err(|_| BAD_PATH)?;
    if saved.metadata().map_err(|_| FAILED)?.len() != size {
        return Err(BAD_FILE.into());
    }
    Ok((format!("{DIRECTORY}/{name}"), size))
}

pub(super) fn standalone(url: &Url) -> Result<()> {
    let host = url.host_str().unwrap_or("");
    if [
        "stitch.withgoogle.com",
        "stitch.google.com",
        "figma.com",
        "canva.com",
        "accounts.google.com",
    ]
    .iter()
    .any(|site| host == *site || host.ends_with(&format!(".{site}")))
        || url
            .path()
            .split('/')
            .any(|s| matches!(s, "login" | "signin" | "editor" | "edit" | "projects"))
    {
        return Err("当前是编辑器或登录页面，请打开独立的预览页面后再另存为 HTML".into());
    }
    Ok(())
}

fn escape(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

// Construct all markup on the host. Page-provided tag names, text and
// computed styles never become executable code, attributes or remote links.
pub(super) fn static_html(
    root: &Path,
    value: &serde_json::Value,
    stop: &CancellationToken,
) -> Result<(String, u64)> {
    let nodes = value["nodes"]
        .as_array()
        .filter(|n| n.len() <= 5100)
        .ok_or(BAD_FILE)?;
    let mut html = String::from(
        r#"<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><meta name="viewport" content="width=device-width, initial-scale=1"><title>静态页面预览</title></head><body style="margin:0">"#,
    );
    let mut stack = Vec::new();
    let mut has_text = false;
    for node in nodes {
        if let Some(text) = node["text"].as_str() {
            has_text |= !text.trim().is_empty();
            html.push_str(&escape(text));
        } else if node["end"] == true {
            let tag = stack.pop().ok_or(BAD_FILE)?;
            html.push_str(&format!("</{tag}>"));
        } else {
            let tag = node["tag"].as_str().ok_or(BAD_FILE)?;
            if stack.len() > 60
                || !matches!(
                    tag,
                    "main"
                        | "section"
                        | "article"
                        | "header"
                        | "footer"
                        | "nav"
                        | "aside"
                        | "div"
                        | "span"
                        | "p"
                        | "h1"
                        | "h2"
                        | "h3"
                        | "h4"
                        | "h5"
                        | "h6"
                        | "strong"
                        | "em"
                        | "b"
                        | "i"
                        | "ul"
                        | "ol"
                        | "li"
                        | "pre"
                        | "code"
                        | "blockquote"
                        | "table"
                        | "thead"
                        | "tbody"
                        | "tr"
                        | "td"
                        | "th"
                )
            {
                return Err(BAD_FILE.into());
            }
            let css = node["css"].as_str().unwrap_or("");
            if css.len() > 4096
                || css.contains(['<', '>', '\\', '@', '{', '}'])
                || css.to_ascii_lowercase().contains("url(")
            {
                return Err(BAD_FILE.into());
            }
            html.push_str(&format!("<{tag} style=\"{}\">", escape(css)));
            stack.push(tag);
        }
    }
    if !has_text || !stack.is_empty() {
        return Err("未找到可导出的完整页面内容，请使用网站的原生下载功能".into());
    }
    html.push_str("</body></html>");
    save(root, "html", html.as_bytes(), html.len() as u64, stop)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn page() -> Url {
        Url::parse("https://example.org/projects/1").unwrap()
    }

    fn request(gate: &Gate, url: &Url, destination: &mut PathBuf) -> bool {
        gate.event(DownloadEvent::Requested {
            url: url.clone(),
            destination,
        })
    }

    #[tokio::test]
    async fn one_grant_commits_only_one_verified_file_and_never_uses_the_suggested_name() {
        let project = tempfile::tempdir().unwrap();
        let root = project.path().canonicalize().unwrap();
        let gate = Gate::default();
        let link = page().join("/get?signed=private").unwrap();
        let mut destination = PathBuf::from("../../private.html");
        assert!(!request(&gate, &link, &mut destination));
        let pending = gate.arm(page(), link.as_str()).unwrap();
        assert!(request(&gate, &link, &mut destination));
        assert!(destination.starts_with(pending.staging.path()));
        assert!(!request(&gate, &link, &mut destination));
        let body = "<!doctype html><html><body>真实导出</body></html>";
        fs::write(&destination, body).unwrap();
        gate.event(DownloadEvent::Finished {
            url: link.clone(),
            path: Some(destination.clone()),
            success: true,
        });
        let token = CancellationToken::new();
        let (path, bytes) = pending
            .finish(&root, &token, || true, || panic!())
            .await
            .unwrap();
        assert_eq!(fs::read_to_string(root.join(&path)).unwrap(), body);
        assert_eq!(bytes, body.len() as u64);
        assert!(path.starts_with("leysena-downloads/") && path.ends_with(".html"));
        assert!(!path.contains("private") && !path.contains(".."));
        assert!(!request(&gate, &link, &mut destination));
        assert!(!destination.exists());
    }

    #[test]
    fn grants_reject_different_origins_stale_links_executables_and_late_downloads() {
        let gate = Gate::default();
        let link = page().join("/export?id=1").unwrap();
        let mut destination = PathBuf::from("export.zip");
        let pending = gate.arm(page(), link.as_str()).unwrap();
        assert!(!request(
            &gate,
            &page().join("/export?id=2").unwrap(),
            &mut destination
        ));
        drop(pending);
        for url in [
            "file:///tmp/x",
            "http://localhost:4000/private",
            "https://other.example.org/",
            "blob:https://other.example.org/123",
        ] {
            let _pending = gate.arm(page(), "").unwrap();
            assert!(!request(&gate, &Url::parse(url).unwrap(), &mut destination));
        }
        let pending = gate.arm(page(), "").unwrap();
        assert!(!request(
            &gate,
            &link,
            &mut PathBuf::from("payload.zip.exe")
        ));
        drop(pending);
        let pending = gate.arm(page(), "").unwrap();
        assert!(request(
            &gate,
            &Url::parse("blob:https://example.org/abc").unwrap(),
            &mut destination
        ));
        drop(pending);
        assert!(!request(&gate, &link, &mut destination));
    }

    #[tokio::test]
    async fn mismatched_completion_and_cancellation_do_not_publish() {
        let project = tempfile::tempdir().unwrap();
        let root = project.path().canonicalize().unwrap();
        let gate = Gate::default();
        let mut suggested = PathBuf::from("export.zip");
        let pending = gate.arm(page(), "").unwrap();
        assert!(request(&gate, &page(), &mut suggested));
        fs::write(&suggested, b"PK\x03\x04data").unwrap();
        gate.event(DownloadEvent::Finished {
            url: page(),
            path: Some(root.join("other.zip")),
            success: true,
        });
        let token = CancellationToken::new();
        assert!(pending
            .finish(&root, &token, || true, || panic!())
            .await
            .is_err());
        let pending = gate.arm(page(), "").unwrap();
        token.cancel();
        assert!(pending.finish(&root, &token, || true, || {}).await.is_err());
        assert!(!root.join(DIRECTORY).exists());
    }

    #[test]
    fn validation_rejects_empty_oversized_and_disguised_files() {
        let project = tempfile::tempdir().unwrap();
        let root = project.path().canonicalize().unwrap();
        let path = root.join("source.zip");
        let token = CancellationToken::new();
        for bytes in [b"".as_slice(), b"MZ", b"<html>login page</html>"] {
            fs::write(&path, bytes).unwrap();
            assert!(import(&root, &path, &token).is_err());
        }
        File::create(&path).unwrap().set_len(LIMIT + 1).unwrap();
        assert_eq!(import(&root, &path, &token).unwrap_err(), TOO_LARGE);
        assert!(!root.join(DIRECTORY).exists());
    }

    #[test]
    fn static_export_cannot_embed_active_markup_or_overwrite_an_earlier_export() {
        let project = tempfile::tempdir().unwrap();
        let root = project.path().canonicalize().unwrap();
        let token = CancellationToken::new();
        assert!(standalone(&page()).is_err());
        assert!(standalone(&Url::parse("https://stitch.withgoogle.com/").unwrap()).is_err());
        assert!(standalone(&page().join("/preview").unwrap()).is_ok());
        for node in [
            json!({"tag":"script"}),
            json!({"tag":"a"}),
            json!({"tag":"p","css":"background:url(https://secret.example)"}),
        ] {
            let value = json!({"nodes":[node, {"text":"test"}, {"end":true}]});
            assert!(static_html(&root, &value, &token).is_err());
        }
        let value = json!({"nodes":[{"tag":"h1","css":"color:red"},{"text":"<script>示例</script>"},{"end":true}]});
        let (path, bytes) = static_html(&root, &value, &token).unwrap();
        let (second, _) = static_html(&root, &value, &token).unwrap();
        assert_ne!(path, second);
        let body = fs::read_to_string(root.join(path)).unwrap();
        assert!(body.contains("&lt;script&gt;") && !body.contains("<script>"));
        assert!(body.contains("default-src 'none'"));
        assert_eq!(body.len() as u64, bytes);
    }
}
