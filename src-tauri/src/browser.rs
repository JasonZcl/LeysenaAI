//! One isolated browser per project run. Planning never opens a page or runs
//! JavaScript. The executor must obtain explicit approval for each Plan.
use crate::{
    store::{self, text, Result},
    Workspace,
};
use reqwest::Url;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value as V};
use std::{
    net::Ipv4Addr,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};
use tauri::{
    webview::NewWindowResponse, AppHandle, Manager, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};
use tokio_util::sync::CancellationToken;

const PREFIX: &str = "agent-browser-";
const STALE: &str = "网页或目标元素已变化，请重新读取页面后再操作";
const CLOSED: &str = "浏览器窗口已关闭，请重新打开网页";
const BAD_URL: &str = "只允许普通 HTTPS 网站，或明确指定端口的本机开发预览地址";

#[derive(Clone, Debug, PartialEq, Eq)]
enum Scope {
    Web,
    Preview(String),
}

// This is a top-level navigation policy, not a network firewall. A public
// website cannot navigate this window into the application's local origin.
fn scope(url: &Url) -> Option<Scope> {
    if !url.username().is_empty()
        || url.password().is_some()
        || url.as_str().len() > 8192
    {
        return None;
    }
    let host = url.host_str()?;
    if matches!(host, "localhost" | "127.0.0.1" | "[::1]") {
        if matches!(url.scheme(), "http" | "https")
            && url.port().is_some_and(|p| p >= 1024 && p != 1420)
        {
            return Some(Scope::Preview(url.origin().ascii_serialization()));
        }
        return None;
    }
    if url.scheme() != "https"
        || url.port().is_some()
        || !host.contains('.')
        || host.parse::<Ipv4Addr>().is_ok()
        || host.split('.').any(|part| {
            part.is_empty()
                || part.len() > 63
                || part.starts_with('-')
                || part.ends_with('-')
                || !part.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
        })
        || matches!(
            host.rsplit('.').next(),
            Some("localhost" | "local" | "internal" | "localdomain" | "lan" | "home" | "arpa")
        )
    {
        return None;
    }
    Some(Scope::Web)
}

fn checked_url(raw: &str) -> Result<Url> {
    if raw.is_empty()
        || raw.len() > 8192
        || raw.chars().any(|c| c.is_control() || c.is_whitespace() || c == '\\')
    {
        return Err(BAD_URL.into());
    }
    let url = Url::parse(raw).map_err(|_| BAD_URL)?;
    scope(&url).ok_or(BAD_URL)?;
    Ok(url)
}

// Used by the shared agent protocol and rechecked at the execution boundary.
// No action accepts JavaScript, CSS selectors, raw HTML or arbitrary headers.
pub(crate) fn fields(object: &Map<String, V>) -> Result<&'static [&'static str]> {
    let string = |key: &str| object.get(key).and_then(V::as_str).unwrap_or("");
    match string("op") {
        "open" => {
            checked_url(string("url"))?;
            Ok(&["op", "url"])
        }
        "snapshot" | "back" | "forward" | "reload" | "close" => Ok(&["op"]),
        "scroll" => {
            if !matches!(string("direction"), "up" | "down") {
                return Err("浏览器滚动方向必须为 up 或 down".into());
            }
            Ok(&["op", "direction"])
        }
        "click" | "fill" => {
            if !object.get("id").and_then(V::as_u64).is_some_and(|id| (1..=5000).contains(&id)) {
                return Err("请使用最近一次网页快照中的元素编号".into());
            }
            if string("op") == "fill" {
                let value = object.get("text").and_then(V::as_str).ok_or("网页输入内容必须是文本")?;
                if value.encode_utf16().count() > 2000 || value.contains('\0') {
                    return Err("网页输入内容过长或包含无效字符".into());
                }
                Ok(&["op", "id", "text"])
            } else {
                Ok(&["op", "id"])
            }
        }
        _ => Err("不支持的浏览器操作".into()),
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct Stamp {
    url: Url,
    revision: u64,
}

struct Tab {
    window: WebviewWindow,
    scope: Scope,
    revision: Arc<AtomicU64>,
    // WebView2 must not reuse the main window's user data directory.
    #[cfg(windows)]
    _profile: tempfile::TempDir,
}

impl Tab {
    fn create(app: &AppHandle, url: Url) -> Result<Self> {
        let allowed = scope(&url).ok_or(BAD_URL)?;
        let navigation_scope = allowed.clone();
        let revision = Arc::new(AtomicU64::new(0));
        let navigation_revision = revision.clone();
        let label = format!("{PREFIX}{}", uuid::Uuid::new_v4().simple());
        #[cfg_attr(not(windows), allow(unused_mut))]
        let mut builder = WebviewWindowBuilder::new(app, &label, WebviewUrl::External(url))
            .title("LeysenaAI 浏览器 · 网页操作需在主窗口确认")
            .inner_size(1150., 810.)
            .min_inner_size(480., 360.)
            .incognito(true)
            .disable_drag_drop_handler()
            .on_navigation(move |next| {
                if scope(next).as_ref() != Some(&navigation_scope) {
                    return false;
                }
                navigation_revision.fetch_add(1, Ordering::SeqCst);
                true
            })
            .on_new_window(|_, _| NewWindowResponse::Deny)
            .on_download(|_, _| false);
        #[cfg(windows)]
        let profile = tempfile::Builder::new()
            .prefix("leysena-browser-")
            .tempdir()
            .map_err(|_| "无法创建隔离浏览器目录")?;
        #[cfg(windows)]
        {
            builder = builder.data_directory(profile.path().to_path_buf());
        }
        // Respect the saved connection policy. Never silently fall back to a
        // direct connection or pass proxy credentials to a remote page.
        let db = store::connect(&app.state::<Workspace>().path)?;
        let proxy = store::pref(&db, "proxy")?;
        let unsupported = "浏览器不支持当前代理配置，请检查网络设置";
        match text(&proxy, "mode") {
            "" | "system" => {}
            "direct" => {
                #[cfg(windows)]
                {
                    builder = builder.additional_browser_args(
                        "--no-proxy-server --disable-features=msWebOOUI,msPdfOOUI",
                    );
                }
                #[cfg(not(windows))]
                return Err(unsupported.into());
            }
            "custom" => {
                let u = Url::parse(text(&proxy, "url")).map_err(|_| unsupported)?;
                if !text(&proxy, "user").is_empty()
                    || proxy["saved"] == true
                    || !matches!(u.scheme(), "http" | "socks5")
                    || !u.username().is_empty()
                    || u.password().is_some()
                    || u.host_str().is_none()
                    || u.query().is_some()
                    || u.fragment().is_some()
                    || !matches!(u.path(), "" | "/")
                {
                    return Err(unsupported.into());
                }
                #[cfg(windows)]
                {
                    builder = builder.proxy_url(u);
                }
                #[cfg(not(windows))]
                return Err(unsupported.into());
            }
            _ => return Err(unsupported.into()),
        }
        drop(db);
        let window = builder.build().map_err(|_| "无法启动独立浏览器窗口")?;
        Ok(Self {
            window,
            scope: allowed,
            revision,
            #[cfg(windows)]
            _profile: profile,
        })
    }

    fn live(&self) -> bool {
        self.window.app_handle().get_webview_window(self.window.label()).is_some()
    }

    fn stamp(&self) -> Result<Stamp> {
        if !self.live() {
            return Err(CLOSED.into());
        }
        let revision = self.revision.load(Ordering::SeqCst);
        let url = self.window.url().map_err(|_| CLOSED)?;
        if scope(&url).as_ref() != Some(&self.scope)
            || revision != self.revision.load(Ordering::SeqCst)
        {
            return Err("网页尚未就绪或正在跳转，请等待页面加载完成".into());
        }
        Ok(Stamp { url, revision })
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
struct Target {
    id: u32,
    role: String,
    label: String,
    editable: bool,
    destination: String,
}

#[derive(Deserialize, Serialize)]
struct Viewport {
    width: u32,
    height: u32,
}

#[derive(Deserialize)]
struct Page {
    page: String,
    title: String,
    text: String,
    elements: Vec<Target>,
    truncated: bool,
    viewport: Viewport,
}

struct Snapshot {
    stamp: Stamp,
    page: String,
    targets: Vec<Target>,
}

fn safe_label(value: &str, max: usize) -> bool {
    !value.trim().is_empty()
        && value.chars().count() <= max
        && !value.chars().any(|c| {
            c.is_control() || matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        })
}

impl Snapshot {
    fn parse(stamp: Stamp, value: V) -> Result<(Self, V)> {
        let mut page: Page = serde_json::from_value(value).map_err(|_| "网页快照格式无效")?;
        if page.page.is_empty()
            || page.page.len() > 48
            || !page.page.bytes().all(|c| c.is_ascii_digit() || c == b'.')
            || page.title.chars().count() > 200
            || page.text.chars().count() > 12000
            || page.elements.len() > 80
        {
            return Err("网页快照超出安全范围".into());
        }
        let current_scope = scope(&stamp.url).ok_or(BAD_URL)?;
        let mut previous = 0;
        for element in &page.elements {
            if element.id <= previous
                || element.id > 5000
                || !safe_label(&element.role, 32)
                || !safe_label(&element.label, 160)
            {
                return Err("网页元素信息无效，请重新读取".into());
            }
            previous = element.id;
        }
        page.elements.retain(|target| {
            target.destination.is_empty()
                || checked_url(&target.destination).is_ok_and(|url| {
                    url.origin().ascii_serialization() == target.destination
                        && scope(&url).as_ref() == Some(&current_scope)
                })
        });
        // Rebuild the envelope instead of forwarding arbitrary page-supplied
        // keys such as denied, applied, command or tool to the agent executor.
        let output = json!({
            "ok":true, "untrusted":true,
            "origin":stamp.url.origin().ascii_serialization(),
            "title":page.title, "text":page.text, "elements":page.elements,
            "truncated":page.truncated, "viewport":page.viewport,
        });
        Ok((Self { stamp, page: page.page, targets: page.elements }, output))
    }

    fn target(&self, at: &Stamp, id: u64, fill: bool) -> Result<&Target> {
        if self.stamp != *at {
            return Err(STALE.into());
        }
        let target = self.targets.iter().find(|t| u64::from(t.id) == id).ok_or(STALE)?;
        if fill && !target.editable {
            return Err("该网页元素不是可编辑的普通文本输入框".into());
        }
        Ok(target)
    }
}

enum Work {
    Open(Url),
    Close,
    Page { stamp: Stamp, request: V },
}

pub(crate) struct Plan {
    // Show to the local user during approval only. Do not persist form text
    // or potentially private query parameters in the step history.
    pub(crate) review: V,
    work: Work,
}

impl Plan {
    pub(crate) fn receipt(&self) -> V {
        json!({"tool":"browser", "op":self.review["op"], "origin":self.review["origin"]})
    }
}

#[derive(Default)]
pub(crate) struct Browser {
    tab: Option<Tab>,
    snapshot: Option<Snapshot>,
}

impl Browser {
    pub(crate) fn plan(&self, action: &V) -> Result<Plan> {
        let object = action.as_object().ok_or("无效的浏览器操作")?;
        let allowed = fields(object)?;
        if action["tool"] != "browser"
            || object.keys().any(|k| k != "tool" && !allowed.contains(&k.as_str()))
        {
            return Err("浏览器操作包含不支持的字段".into());
        }
        let op = text(action, "op");
        if op == "open" {
            let url = checked_url(text(action, "url"))?;
            return Ok(Plan {
                review: json!({"tool":"browser", "op":op, "url":url.as_str(), "origin":url.origin().ascii_serialization()}),
                work: Work::Open(url),
            });
        }
        let tab = self.tab.as_ref().ok_or("请先使用浏览器打开网页")?;
        if op == "close" {
            return Ok(Plan {
                review: json!({"tool":"browser", "op":op}),
                work: Work::Close,
            });
        }
        let stamp = tab.stamp()?;
        let mut review = json!({"tool":"browser", "op":op, "origin":stamp.url.origin().ascii_serialization()});
        let mut request = json!({"op":op, "url":stamp.url.as_str()});
        match op {
            "click" | "fill" => {
                let snapshot = self.snapshot.as_ref().ok_or(STALE)?;
                let id = action["id"].as_u64().ok_or(STALE)?;
                let target = snapshot.target(&stamp, id, op == "fill")?;
                request["target"] = json!(target);
                request["page"] = json!(snapshot.page);
                review["target"] = json!(target);
                if op == "fill" {
                    request["text"] = action["text"].clone();
                    review["text"] = action["text"].clone();
                }
            }
            "scroll" => {
                request["direction"] = action["direction"].clone();
                review["direction"] = action["direction"].clone();
            }
            "snapshot" | "back" | "forward" | "reload" => {}
            _ => return Err("无效的浏览器操作".into()),
        }
        Ok(Plan { review, work: Work::Page { stamp, request } })
    }

    fn close(&mut self) -> Result<()> {
        self.snapshot = None;
        if let Some(tab) = &self.tab {
            if tab.live() {
                tab.window.destroy().map_err(|_| "无法关闭浏览器窗口")?;
            }
        }
        self.tab = None;
        Ok(())
    }

    pub(crate) async fn execute(
        &mut self,
        app: &AppHandle,
        plan: Plan,
        stop: &CancellationToken,
    ) -> Result<V> {
        if stop.is_cancelled() {
            return Err("已停止项目任务".into());
        }
        // Element references are single-use, even if the operation times out.
        self.snapshot = None;
        match plan.work {
            Work::Close => {
                self.close()?;
                Ok(json!({"ok":true,"requested":"close"}))
            }
            Work::Open(url) => {
                let origin = url.origin().ascii_serialization();
                let next_scope = scope(&url).ok_or(BAD_URL)?;
                if let Some(tab) = self.tab.as_ref().filter(|t| t.live() && t.scope == next_scope) {
                    tab.window.navigate(url).map_err(|_| "网页导航失败")?;
                    let _ = tab.window.unminimize();
                    let _ = tab.window.set_focus();
                } else {
                    self.close()?;
                    self.tab = Some(Tab::create(app, url)?);
                }
                // Navigation is asynchronous. Only a subsequent snapshot can
                // establish that the destination loaded successfully.
                Ok(json!({"ok":true,"requested":"open","origin":origin,"needs_snapshot":true}))
            }
            Work::Page { stamp, request } => {
                let tab = self.tab.as_ref().ok_or(CLOSED)?;
                if tab.stamp()? != stamp {
                    return Err(STALE.into());
                }
                let value = evaluate(&tab.window, &request, stop).await?;
                let op = text(&request, "op");
                if op == "snapshot" {
                    if tab.stamp()? != stamp {
                        return Err(STALE.into());
                    }
                    let (snapshot, output) = Snapshot::parse(stamp, value)?;
                    self.snapshot = Some(snapshot);
                    return Ok(output);
                }
                if text(&value, "requested") != op {
                    return Err("浏览器没有确认本次操作，请重新读取网页核对结果".into());
                }
                Ok(json!({"ok":true,"requested":op,"needs_snapshot":true}))
            }
        }
    }
}

impl Drop for Browser {
    fn drop(&mut self) {
        let _ = self.close();
    }
}

pub(crate) fn close_all(app: &AppHandle) {
    for (label, window) in app.webview_windows() {
        if label.starts_with(PREFIX) {
            let _ = window.destroy();
        }
    }
}

// Only the bundled, fixed script is executable. All dynamic values are JSON
// data constructed by the host, never raw snippets supplied by the model.
async fn evaluate(
    window: &WebviewWindow,
    request: &V,
    stop: &CancellationToken,
) -> Result<V> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let sender = Mutex::new(Some(tx));
    let script = format!("({})({request})", include_str!("browser-page.js"));
    if stop.is_cancelled() {
        return Err("已停止项目任务".into());
    }
    window.eval_with_callback(script, move |raw| {
        if let Ok(mut sender) = sender.lock() {
            if let Some(tx) = sender.take() {
                let _ = tx.send(raw);
            }
        }
    }).map_err(|_| "网页操作启动失败")?;
    let raw = tokio::select! {
        biased;
        _ = stop.cancelled() => return Err("已停止项目任务".into()),
        result = tokio::time::timeout(Duration::from_secs(8), rx) => {
            result.map_err(|_| "网页操作超时，结果尚未确认，请读取页面核对，不要直接重复操作")?
                .map_err(|_| CLOSED)?
        }
    };
    if raw.len() > 256 * 1024 {
        return Err("网页返回内容过大".into());
    }
    let value: V = serde_json::from_str(&raw).map_err(|_| "网页暂时无法读取")?;
    if value["ok"] != true {
        return Err(match text(&value, "error") {
            "page_changed" | "stale_target" => STALE,
            "page_loading" => "网页正在加载，请稍后重新读取",
            "invalid_input" | "unsupported_input" => "该输入框不支持自动填写，请手动操作",
            "input_too_long" => "输入内容超过网页允许的长度",
            _ => "无法完成网页操作，请核对当前页面",
        }.into());
    }
    Ok(value)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stamp() -> Stamp {
        Stamp { url: Url::parse("https://example.org/page").unwrap(), revision: 2 }
    }

    fn fixture() -> V {
        json!({
            "ok":true,"page":"123.45","title":"示例","text":"网页内容",
            "elements":[
                {"id":1,"role":"button","label":"打开","editable":false,"destination":""},
                {"id":2,"role":"textbox","label":"搜索","editable":true,"destination":""}
            ],
            "truncated":false,"viewport":{"width":1280,"height":720},
            "denied":true,"command":"untrusted","applied":true
        })
    }

    #[test]
    fn navigation_separates_web_local_preview_and_workspace() {
        for url in ["https://example.org", "https://stitch.withgoogle.com/projects/1", "http://localhost:5173", "http://127.0.0.1:8080"] {
            assert!(checked_url(url).is_ok(), "{url}");
        }
        for url in [
            "file:///C:/private", "javascript:alert(1)", "data:text/html,test",
            "tauri://localhost", "https://tauri.localhost", "http://ipc.localhost",
            "http://localhost:1420", "http://127.0.0.1:1420", "https://localhost",
            "https://example.org:8443", "https://user@example.org", "https://example.org@localhost:5173",
            "http://example.org", "https://192.168.1.1", "https://169.254.169.254",
            "https://[::1]", "https://server.internal", "https://example.org\n",
        ] {
            assert!(checked_url(url).is_err(), "{url}");
        }
        let public = scope(&checked_url("https://example.org").unwrap());
        let local = scope(&checked_url("http://localhost:5173").unwrap());
        assert_ne!(public, local);
        assert_ne!(local, scope(&checked_url("http://localhost:8080").unwrap()));
    }

    #[test]
    fn plans_reject_untrusted_scripts_and_invalid_targets() {
        let browser = Browser::default();
        for action in [
            json!({"tool":"browser","op":"eval","script":"anything"}),
            json!({"tool":"browser","op":"open","url":"https://example.org","script":"anything"}),
            json!({"tool":"browser","op":"click","id":0}),
            json!({"tool":"browser","op":"click","id":5001}),
            json!({"tool":"browser","op":"click","id":1,"selector":"button"}),
            json!({"tool":"browser","op":"scroll","direction":"left"}),
            json!({"tool":"browser","op":"fill","id":1,"text":"x".repeat(2001)}),
            json!({"tool":"browser","op":"fill","id":1,"text":"a\0b"}),
        ] {
            assert!(browser.plan(&action).is_err());
        }
        let plan = browser.plan(&json!({"tool":"browser","op":"open","url":"https://example.org/?q=private"})).unwrap();
        assert!(plan.review.to_string().contains("private"));
        assert!(!plan.receipt().to_string().contains("private"));
    }

    #[test]
    fn snapshots_do_not_forward_injected_fields_or_reuse_stale_targets() {
        let (snapshot, output) = Snapshot::parse(stamp(), fixture()).unwrap();
        assert_eq!(output["untrusted"], true);
        for key in ["denied", "command", "applied", "page"] {
            assert!(output.get(key).is_none());
        }
        assert!(snapshot.target(&stamp(), 1, false).is_ok());
        assert!(snapshot.target(&stamp(), 1, true).is_err());
        assert!(snapshot.target(&stamp(), 2, true).is_ok());
        let mut changed = stamp();
        changed.revision += 1;
        assert!(snapshot.target(&changed, 2, true).is_err());
        let mut duplicate = fixture();
        duplicate["elements"][1]["id"] = json!(1);
        assert!(Snapshot::parse(stamp(), duplicate).is_err());
        let mut oversized = fixture();
        oversized["text"] = json!("a".repeat(12001));
        assert!(Snapshot::parse(stamp(), oversized).is_err());
    }
}
