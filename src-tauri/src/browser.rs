//! Each project run owns its isolated browser handles. Planning never opens a
//! page or runs JavaScript. The executor must obtain approval for every Plan.
pub(crate) mod dock;
mod export;
use crate::{
    store::{self, text, Result},
    Workspace,
};
use reqwest::Url;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value as V};
use std::{
    collections::{BTreeMap, HashSet},
    net::Ipv4Addr,
    path::{Path, PathBuf},
    sync::{atomic::Ordering, Arc, Mutex},
    time::Duration,
};
use tauri::{webview::WebviewBuilder, AppHandle, Manager, Webview};
use tokio_util::sync::CancellationToken;

const PREFIX: &str = "agent-browser-";
const TAB_LIMIT: usize = 8;
const UNKNOWN_TAB: &str = "浏览器标签页不存在或已关闭，请通过 tabs 查看当前标签页";
const STALE: &str = "网页或目标元素已变化，请重新读取页面后再操作";
const CLOSED: &str = "任务标签页已关闭，请重新打开网页";
const STILL_SIGNING_IN: &str = "原标签页仍停留在登录或验证页。请勿重复要求登录或重新打开网站。如果浏览器不受支持，可从本轮网页成果中导入原生 ZIP。";
const NEEDS_LOGIN: &str = "当前页面等待用户登录或验证。不要切换页面或自动填写，请使用一次 login 等待用户在右侧原标签页完成。";
const BAD_URL: &str = "只允许普通 HTTPS 网站，或明确指定端口的本机开发预览地址";
const EXTERNAL_ONLY: &str = "本轮已选定外部浏览器，不能改用其他浏览器或访问内置页面。";

#[derive(Clone, Debug, PartialEq, Eq)]
enum Scope {
    Web,
    Preview(String),
}

// This is a top-level navigation policy, not a network firewall. A public
// website cannot navigate this window into the application's local origin.
fn scope(url: &Url) -> Option<Scope> {
    if !url.username().is_empty() || url.password().is_some() || url.as_str().len() > 8192 {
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

pub(crate) fn checked_url(raw: &str) -> Result<Url> {
    if raw.is_empty()
        || raw.len() > 8192
        || raw
            .chars()
            .any(|c| c.is_control() || c.is_whitespace() || c == '\\')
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
        "open" | "open_external" | "open_chrome" => {
            checked_url(string("url"))?;
            Ok(&["op", "url"])
        }
        "snapshot" | "login" | "save_html" | "back" | "forward" | "reload" | "tabs" => Ok(&["op"]),
        "close" if !object.contains_key("tabId") => Ok(&["op"]),
        "switch" | "close" => {
            tab_id(object)?;
            Ok(&["op", "tabId"])
        }
        "scroll" => {
            if !matches!(string("direction"), "up" | "down") {
                return Err("浏览器滚动方向必须为 up 或 down".into());
            }
            Ok(&["op", "direction"])
        }
        "click" | "fill" | "download" => {
            if !object
                .get("id")
                .and_then(V::as_u64)
                .is_some_and(|id| (1..=5000).contains(&id))
            {
                return Err("请使用最近一次网页快照中的元素编号".into());
            }
            if string("op") == "fill" {
                let value = object
                    .get("text")
                    .and_then(V::as_str)
                    .ok_or("网页输入内容必须是文本")?;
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

fn tab_id(object: &Map<String, V>) -> Result<u32> {
    object
        .get("tabId")
        .and_then(V::as_u64)
        .and_then(|id| u32::try_from(id).ok())
        .filter(|&id| id > 0)
        .ok_or_else(|| "请提供浏览器返回的正整数 tabId".into())
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct Stamp {
    window: String,
    url: Url,
    revision: u64,
}

#[derive(PartialEq)]
pub(crate) enum BrowserProxy {
    System,
    #[cfg(windows)]
    Direct,
    #[cfg(windows)]
    Custom(Url),
}

// Use a separate WebView2 identifier as well as a temporary directory.
// A process-wide WebView2 data-directory override must not merge accounts.
#[cfg(windows)]
pub(crate) struct PrivateProfile {
    dir: tempfile::TempDir,
    id: [u8; 16],
}

#[cfg(windows)]
impl PrivateProfile {
    pub(crate) fn new(prefix: &str) -> Result<Self> {
        let dir = tempfile::Builder::new()
            .prefix(prefix)
            .tempdir()
            .map_err(|_| "无法创建隔离浏览器目录")?;
        Ok(Self {
            dir,
            id: *uuid::Uuid::new_v4().as_bytes(),
        })
    }

    pub(crate) fn apply(&self, builder: WebviewBuilder<tauri::Wry>) -> WebviewBuilder<tauri::Wry> {
        builder
            .data_directory(self.dir.path().to_owned())
            .profile_identifier(self.id)
    }
}

// Both interactive and agent webviews must respect the saved connection
// policy. Never fall back to a direct connection or expose proxy credentials.
pub(crate) fn browser_proxy(app: &AppHandle) -> Result<BrowserProxy> {
    let db = store::connect(&app.state::<Workspace>().path)?;
    let proxy = store::pref(&db, "proxy")?;
    let unsupported = "浏览器不支持当前代理配置，请检查网络设置";
    match text(&proxy, "mode") {
        "" | "system" => Ok(BrowserProxy::System),
        #[cfg(windows)]
        "direct" => Ok(BrowserProxy::Direct),
        #[cfg(windows)]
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
            Ok(BrowserProxy::Custom(u))
        }
        _ => Err(unsupported.into()),
    }
}

pub(crate) fn with_proxy(
    builder: WebviewBuilder<tauri::Wry>,
    proxy: &BrowserProxy,
) -> WebviewBuilder<tauri::Wry> {
    match proxy {
        BrowserProxy::System => builder,
        #[cfg(windows)]
        BrowserProxy::Direct => builder
            .additional_browser_args("--no-proxy-server --disable-features=msWebOOUI,msPdfOOUI"),
        #[cfg(windows)]
        BrowserProxy::Custom(url) => builder.proxy_url(url.clone()),
    }
}

struct Tab {
    view: Webview,
    shared: Arc<dock::Shared>,
    borrowed: bool,
    requested: Url,
    landing: Option<Url>,
    snapshot: Option<Snapshot>,
}

fn same_destination(url: &Url, requested: &Url, landing: Option<&Url>, live: &Url) -> bool {
    url == live || (url == requested && (landing == Some(live) || login_url(live)))
}

// Only used to suppress redundant login prompts, never to grant permission.
fn login_site(url: &Url) -> String {
    match url.host_str() {
        Some("stitch.google.com" | "stitch.withgoogle.com") => "https://stitch.google.com".into(),
        _ => url.origin().ascii_serialization(),
    }
}

fn another_login(url: &Url, requested: &Url, live: &Url) -> bool {
    login_url(live)
        && (login_site(url) == login_site(requested)
            || (login_url(url) && url.origin() == live.origin()))
}

fn design_site(url: &Url) -> bool {
    url.scheme() == "https"
        && matches!(
            url.host_str(),
            Some(
                "stitch.google.com"
                    | "stitch.withgoogle.com"
                    | "www.figma.com"
                    | "figma.com"
                    | "www.canva.com"
            )
        )
}

// Tab captions are untrusted display text, never part of the tool result.
// WebView2 sometimes reports the complete URL as a temporary page title.
pub(crate) fn tab_title(title: &str) -> String {
    let title: String = title
        .chars()
        .take(100)
        .filter(|c| {
            !c.is_control() && !matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        })
        .collect();
    if title.contains("://") || title.contains('@') || title.contains('?') && title.contains('=') {
        return String::new();
    }
    title.trim().to_owned()
}

fn login_url(url: &Url) -> bool {
    matches!(
        url.host_str(),
        Some("accounts.google.com" | "login.microsoftonline.com" | "appleid.apple.com")
    ) || url.path_segments().is_some_and(|parts| {
        parts.into_iter().any(|part| {
            matches!(
                part.to_ascii_lowercase().as_str(),
                "signin" | "sign-in" | "login" | "log-in"
            )
        })
    })
}

impl Tab {
    fn new(view: Webview, shared: Arc<dock::Shared>, requested: Url, borrowed: bool) -> Self {
        Self {
            view,
            shared,
            borrowed,
            requested,
            landing: None,
            snapshot: None,
        }
    }

    fn matches(&self, url: &Url) -> bool {
        self.live()
            && self.view.url().is_ok_and(|live| {
                same_destination(url, &self.requested, self.landing.as_ref(), &live)
            })
    }

    fn live(&self) -> bool {
        dock::registered(&self.view)
            && self
                .view
                .app_handle()
                .get_webview(self.view.label())
                .is_some()
    }

    fn stamp(&self) -> Result<Stamp> {
        if !self.live() {
            return Err(CLOSED.into());
        }
        let revision = self.shared.revision.load(Ordering::SeqCst);
        let url = self.view.url().map_err(|_| CLOSED)?;
        if scope(&url).as_ref() != Some(&self.shared.scope)
            || revision != self.shared.revision.load(Ordering::SeqCst)
        {
            return Err("网页尚未就绪或正在跳转，请等待页面加载完成".into());
        }
        Ok(Stamp {
            window: self.view.label().to_owned(),
            url,
            revision,
        })
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
struct Target {
    id: u32,
    role: String,
    label: String,
    editable: bool,
    destination: String,
    #[serde(default)]
    download: bool,
    // Retained solely to revalidate the link when the approved operation
    // executes. Never return query strings or object URLs to the model.
    #[serde(default, skip_serializing)]
    href: String,
    #[serde(default, skip_serializing)]
    frame: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    region: String,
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
    #[serde(default)]
    frames: u32,
    #[serde(default)]
    blocked: u32,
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
                || (!element.region.is_empty() && !safe_label(&element.region, 80))
                || element.frame.len() > 8192
            {
                return Err("网页元素信息无效，请重新读取".into());
            }
            previous = element.id;
        }
        page.elements.retain(|target| {
            if !target.href.is_empty() {
                return target.href.len() <= 8192
                    && Url::parse(&target.href).is_ok_and(|url| {
                        url.origin().ascii_serialization() == target.destination
                            && export::valid_link(&stamp.url, &url)
                    });
            }
            target.destination.is_empty()
                || checked_url(&target.destination).is_ok_and(|url| {
                    url.origin().ascii_serialization() == target.destination
                        && scope(&url).as_ref() == Some(&current_scope)
                })
        });
        // Rebuild the envelope instead of forwarding arbitrary page-supplied
        // keys such as denied, applied, command or tool to the agent executor.
        let output = json!({
            "ok":true, "untrusted":true, "browser":"embedded",
            "origin":stamp.url.origin().ascii_serialization(),
            "title":page.title, "text":page.text, "elements":page.elements,
            "truncated":page.truncated, "viewport":page.viewport,
            "visibleFrames":page.frames, "inaccessibleFrames":page.blocked,
        });
        Ok((
            Self {
                stamp,
                page: page.page,
                targets: page.elements,
            },
            output,
        ))
    }

    fn target(&self, at: &Stamp, id: u64, fill: bool) -> Result<&Target> {
        if self.stamp != *at {
            return Err(STALE.into());
        }
        let target = self
            .targets
            .iter()
            .find(|t| u64::from(t.id) == id)
            .ok_or(STALE)?;
        if fill && !target.editable {
            return Err("该网页元素不是可编辑的普通文本输入框".into());
        }
        Ok(target)
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Handoff {
    System,
    Chrome,
}

impl Handoff {
    fn op(self) -> &'static str {
        match self {
            Self::System => "open_external",
            Self::Chrome => "open_chrome",
        }
    }
}

enum Work {
    Open { id: u32, url: Url },
    Reuse { id: u32, url: Url },
    OpenExternal { url: Url, target: Handoff },
    Tabs,
    Switch { id: u32, stamp: Stamp },
    Close(u32),
    Page { id: u32, stamp: Stamp, request: V },
}

pub(crate) struct Plan {
    // Show to the local user during approval only. Do not persist form text
    // or potentially private query parameters in the step history.
    pub(crate) review: V,
    work: Work,
}

impl Plan {
    pub(crate) fn receipt(&self) -> V {
        let mut value =
            json!({"tool":"browser", "op":self.review["op"], "origin":self.review["origin"]});
        if let Some(id) = self.review.get("tabId") {
            value["tabId"] = id.clone();
        }
        value
    }
}

#[derive(Default)]
pub(crate) struct Browser {
    owner: Option<(dock::Owner, i64)>,
    login_requests: HashSet<String>,
    export_root: Option<PathBuf>,
    tabs: BTreeMap<u32, Tab>,
    active: Option<u32>,
    // Do not recycle IDs. Even identical URLs and navigation revisions cannot
    // make a plan for a closed tab applicable to its replacement.
    issued: u32,
    // This transition follows an approved structured open_external action,
    // including an OS dispatch failure. Failure cannot authorize a fallback.
    // User text, action titles and URL spelling never select the environment.
    external_only: Option<Handoff>,
}

impl Browser {
    pub(crate) fn new(root: &Path) -> Self {
        let mut browser = Self::default();
        browser.export_root = Some(root.to_owned());
        browser
    }

    pub(crate) fn bind(&mut self, task: &crate::agent::Task<'_>, config: &crate::agent::Config) {
        self.owner = Some((
            dock::Owner {
                chat: task.chat.to_owned(),
                project: config.project.clone(),
                root: config.root.clone(),
                profile: task.profile_id.to_owned(),
            },
            task.mid,
        ));
    }

    // Release all model-owned handles. A later turn must re-approve its own
    // open and obtain a fresh snapshot, even if it uses this same view.
    pub(crate) fn finish(&mut self, app: &AppHandle) {
        if !self.tabs.is_empty() && self.external_only.is_none() {
            if let Some((_, mid)) = self.owner.as_ref() {
                dock::park(app, *mid);
                self.tabs.clear();
                self.active = None;
            }
        }
    }

    // Bring back the exact page for a manual sign-in, even if the user has
    // collapsed the pane or selected a regular tab in the meantime.
    pub(crate) fn before_review(&mut self, plan: &Plan) -> Result<()> {
        if let Work::Page { id, request, .. } = &plan.work {
            if request["op"] == "login" {
                let tab = self.tabs.get(id).ok_or(CLOSED)?;
                let site = login_site(&tab.requested);
                if !self.login_requests.insert(site) {
                    return Err(STILL_SIGNING_IN.into());
                }
                dock::select(&tab.view)?;
            }
        }
        Ok(())
    }

    fn next_id(&self) -> Result<u32> {
        if self.tabs.values().filter(|tab| tab.live()).count() >= TAB_LIMIT {
            return Err(format!(
                "最多可打开 {TAB_LIMIT} 个浏览器标签页，请先关闭不再使用的页面"
            ));
        }
        self.issued
            .checked_add(1)
            .ok_or_else(|| "浏览器标签页编号已用尽".into())
    }

    pub(crate) fn plan(&self, action: &V) -> Result<Plan> {
        let object = action.as_object().ok_or("无效的浏览器操作")?;
        let allowed = fields(object)?;
        if action["tool"] != "browser"
            || object
                .keys()
                .any(|k| k != "tool" && !allowed.contains(&k.as_str()))
        {
            return Err("浏览器操作包含不支持的字段".into());
        }
        let op = text(action, "op");
        self.check_environment(op)?;
        if matches!(op, "download" | "save_html") && self.export_root.is_none() {
            return Err("本轮未启用网页导出，请发起网页导出任务后再保存文件".into());
        }
        if op == "tabs" {
            return Ok(Plan {
                review: json!({"tool":"browser","op":op}),
                work: Work::Tabs,
            });
        }
        if matches!(op, "open" | "open_external" | "open_chrome") {
            let url = checked_url(text(action, "url"))?;
            let mut review = json!({"tool":"browser","op":op,"url":url.as_str(),"origin":url.origin().ascii_serialization()});
            let work = if op != "open" {
                Work::OpenExternal {
                    url,
                    target: if op == "open_chrome" {
                        Handoff::Chrome
                    } else {
                        Handoff::System
                    },
                }
            } else if let Some((&id, _)) = self.tabs.iter().find(|(_, t)| t.matches(&url)) {
                review["tabId"] = json!(id);
                review["reuse"] = json!(true);
                Work::Reuse { id, url }
            } else if self.tabs.values().any(|tab| {
                tab.live()
                    && tab
                        .view
                        .url()
                        .is_ok_and(|live| another_login(&url, &tab.requested, &live))
            }) {
                return Err(
                    "该网站已有登录页，请切回原任务标签完成登录。不要再次打开首页或登录页。".into(),
                );
            } else {
                let id = self.next_id()?;
                review["tabId"] = json!(id);
                Work::Open { id, url }
            };
            return Ok(Plan { review, work });
        }
        let id = if object.contains_key("tabId") {
            tab_id(object)?
        } else {
            self.active.ok_or("请先打开网页或切换到仍存在的标签页")?
        };
        let tab = self
            .tabs
            .get(&id)
            .filter(|tab| tab.live())
            .ok_or(UNKNOWN_TAB)?;
        if op == "close" {
            return Ok(Plan {
                review: json!({"tool":"browser","op":op,"tabId":id}),
                work: Work::Close(id),
            });
        }
        let stamp = tab.stamp()?;
        // Never ask for permission to copy an identity-provider page into
        // chat. Only an explicit login handoff can wait through that redirect.
        if matches!(op, "snapshot" | "save_html") && login_url(&stamp.url) {
            return Err(
                if self.login_requests.contains(&login_site(&tab.requested)) {
                    STILL_SIGNING_IN
                } else {
                    NEEDS_LOGIN
                }
                .into(),
            );
        }
        let mut review = json!({"tool":"browser","op":op,"tabId":id,"origin":stamp.url.origin().ascii_serialization()});
        if op == "switch" {
            return Ok(Plan {
                review,
                work: Work::Switch { id, stamp },
            });
        }
        let mut request = json!({"op":op, "url":stamp.url.as_str()});
        match op {
            "click" | "fill" | "download" => {
                let snapshot = tab.snapshot.as_ref().ok_or(STALE)?;
                let id = action["id"].as_u64().ok_or(STALE)?;
                let target = snapshot.target(&stamp, id, op == "fill")?;
                if op == "download"
                    && (target.editable
                        || !matches!(target.role.as_str(), "link" | "button" | "menuitem"))
                {
                    return Err("请选择网页快照中的下载链接或导出按钮".into());
                }
                if target.download && op != "download" {
                    return Err("下载链接需要单独批准，请使用 download 操作".into());
                }
                request["target"] = json!(target);
                request["href"] = json!(target.href);
                request["frame"] = json!(target.frame);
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
            "save_html" => {
                let snapshot = tab
                    .snapshot
                    .as_ref()
                    .filter(|s| s.stamp == stamp)
                    .ok_or(STALE)?;
                export::standalone(&stamp.url)?;
                request["page"] = json!(snapshot.page);
            }
            "snapshot" | "login" | "back" | "forward" | "reload" => {}
            _ => return Err("无效的浏览器操作".into()),
        }
        Ok(Plan {
            review,
            work: Work::Page { id, stamp, request },
        })
    }

    fn check_environment(&self, op: &str) -> Result<()> {
        if self
            .external_only
            .is_some_and(|required| op != "close" && required.op() != op)
        {
            return Err(EXTERNAL_ONLY.into());
        }
        Ok(())
    }

    fn check_plan_environment(&self, plan: &Plan) -> Result<()> {
        if let Some(required) = self.external_only {
            match &plan.work {
                Work::OpenExternal { target, .. } if *target == required => (),
                Work::Close(_) => (),
                _ => return Err(EXTERNAL_ONLY.into()),
            }
        }
        Ok(())
    }

    fn dispatch_external(
        &mut self,
        url: &Url,
        target: Handoff,
        open: impl FnOnce(&Url) -> Result<V>,
    ) -> Result<()> {
        self.check_environment(target.op())?;
        self.external_only = Some(target);
        open(url)?;
        Ok(())
    }

    // The user can also close a tab directly. Never silently re-target a
    // pending browser operation to a different page after a native close.
    fn remove_closed(&mut self) {
        self.tabs.retain(|_, tab| tab.live());
        self.active = self.active.filter(|id| self.tabs.contains_key(id));
    }

    fn list_tabs(&self) -> V {
        let tabs: Vec<_> = self
            .tabs
            .iter()
            .map(|(&id, tab)| {
                // Keep paths, query strings, titles and page contents out of the list.
                let origin = tab
                    .stamp()
                    .ok()
                    .map(|s| s.url.origin().ascii_serialization());
                json!({"tabId":id,"active":Some(id) == self.active,"origin":origin})
            })
            .collect();
        json!({"ok":true,"browser":"embedded","requested":"tabs","activeTabId":self.active,"tabs":tabs})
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
        // A plan prepared before switching browsers must not operate an old
        // WebView after the system-browser choice has taken effect.
        self.check_plan_environment(&plan)?;
        self.remove_closed();
        match plan.work {
            Work::Tabs => Ok(self.list_tabs()),
            Work::Close(id) => {
                let tab = self.tabs.get(&id).ok_or(UNKNOWN_TAB)?;
                dock::close(&tab.view)?;
                self.tabs.remove(&id);
                if self.active == Some(id) {
                    self.active = self.tabs.keys().next_back().copied();
                    if let Some(next) = self.active.and_then(|id| self.tabs.get(&id)) {
                        let _ = dock::select(&next.view);
                    }
                }
                Ok(
                    json!({"ok":true,"browser":"embedded","requested":"close","tabId":id,"activeTabId":self.active}),
                )
            }
            Work::OpenExternal { url, target } => {
                // Hand the approved URL to the OS. Never create a WebView or
                // treat successful dispatch as evidence that the page loaded.
                let chrome = target == Handoff::Chrome;
                if chrome {
                    self.dispatch_external(&url, target, crate::browser_pane::chrome)?;
                } else {
                    self.dispatch_external(&url, target, crate::browser_pane::external)?;
                }
                Ok(json!({
                    "ok":true,
                    "requested":target.op(),
                    "browser":if chrome {"chrome"}else{"system_default"},
                    "origin":url.origin().ascii_serialization(),
                    "needs_snapshot":false,
                    "can_read_page":false,
                    "can_control_page":false,
                    "message":if chrome {"已向当前运行的 Chrome 发出打开请求，未读取网页或验证登录状态。"}else{"已向系统默认浏览器发出打开请求。无法读取或操作该页面，也无法确认加载和登录状态。"}
                }))
            }
            Work::Reuse { id, url } => {
                let tab = self.tabs.get_mut(&id).ok_or(UNKNOWN_TAB)?;
                if !tab.matches(&url) {
                    return Err(STALE.into());
                }
                dock::select(&tab.view)?;
                tab.snapshot = None;
                self.active = Some(id);
                Ok(
                    json!({"ok":true,"browser":"embedded","requested":"open","tabId":id,
                    "origin":url.origin().ascii_serialization(),"reused":true,"needs_snapshot":true}),
                )
            }
            Work::Open { id, url } => {
                if self.next_id()? != id {
                    return Err(STALE.into());
                }
                let origin = url.origin().ascii_serialization();
                let loaded = Arc::new(tokio::sync::Notify::new());
                let (owner, mid) = self.owner.as_ref().ok_or("浏览器未绑定会话")?;
                let (tab, reused) = dock::open(app, owner, *mid, id, url, loaded.clone())?;
                self.tabs.insert(id, tab);
                self.issued = id;
                self.active = Some(id);
                // A fast model can request a snapshot while WebKit still shows
                // the initial blank document. Wait before planning that step,
                // without reading the page or relaxing its approval stamp.
                if !reused {
                    tokio::select! {
                        biased;
                        _ = stop.cancelled() => return Err("已停止项目任务".into()),
                        _ = loaded.notified() => (),
                        _ = tokio::time::sleep(Duration::from_secs(6)) => (),
                    }
                }
                let tab = self.tabs.get_mut(&id).ok_or(UNKNOWN_TAB)?;
                tab.landing = tab.stamp().ok().map(|s| s.url);
                Ok(
                    json!({"ok":true,"browser":"embedded","requested":"open","tabId":id,"origin":origin,"reused":reused,"needs_snapshot":true}),
                )
            }
            Work::Switch { id, stamp } => {
                let tab = self.tabs.get(&id).ok_or(UNKNOWN_TAB)?;
                if tab.stamp()? != stamp {
                    return Err(STALE.into());
                }
                dock::select(&tab.view)?;
                self.active = Some(id);
                let needs_snapshot = tab.snapshot.as_ref().is_none_or(|s| s.stamp != stamp);
                Ok(
                    json!({"ok":true,"browser":"embedded","requested":"switch","tabId":id,"origin":stamp.url.origin().ascii_serialization(),"needs_snapshot":needs_snapshot}),
                )
            }
            Work::Page {
                id,
                mut stamp,
                mut request,
            } => {
                if self.active != Some(id) {
                    return Err(STALE.into());
                }
                let tab = self.tabs.get_mut(&id).ok_or(CLOSED)?;
                // Element references are single-use, even on timeout. Only
                // consume the references belonging to this exact window.
                tab.snapshot = None;
                // The login approval waits for the user to finish in the
                // original tab. Its URL can change during SSO. Bind the new
                // read to the current page and never reuse pre-login targets.
                let current = tab.stamp()?;
                if request["op"] == "login" && current.window == stamp.window {
                    stamp = current;
                    request["url"] = json!(stamp.url.as_str());
                } else if current != stamp {
                    return Err(STALE.into());
                }
                let op = text(&request, "op");
                if matches!(op, "snapshot" | "login" | "save_html") && login_url(&stamp.url) {
                    return Err(
                        if self.login_requests.contains(&login_site(&tab.requested)) {
                            STILL_SIGNING_IN
                        } else {
                            NEEDS_LOGIN
                        }
                        .into(),
                    );
                }
                let pending = if op == "download" {
                    Some(
                        tab.shared
                            .downloads
                            .arm(stamp.url.clone(), text(&request, "href"))?,
                    )
                } else {
                    None
                };
                let value = evaluate_ready(tab, &stamp, &request, stop).await?;
                if matches!(op, "snapshot" | "login") {
                    if tab.stamp()? != stamp {
                        return Err(STALE.into());
                    }
                    let (snapshot, mut output) = Snapshot::parse(stamp, value)?;
                    if output["elements"].as_array().is_some_and(Vec::is_empty) {
                        if output["inaccessibleFrames"].as_u64().unwrap_or_default() > 0 {
                            output["notice"] = json!("页面内容位于不可访问的嵌入区域。不要重开页面或重复读取。请在此标签页手动核对，已有原生 ZIP 时可直接导入。");
                        } else if text(&output, "text").trim().is_empty() {
                            output["notice"] = json!("等待加载后仍未发现可见内容或控件。请勿循环打开项目或首页，不能把空白页当成导出成果。");
                        }
                    }
                    tab.snapshot = Some(snapshot);
                    output["tabId"] = json!(id);
                    output["requested"] = json!(op);
                    return Ok(output);
                }
                if text(&value, "requested") != op {
                    return Err("浏览器没有确认本次操作，请重新读取网页核对结果".into());
                }
                if matches!(op, "download" | "save_html") {
                    let root = self.export_root.as_deref().ok_or("本轮未启用网页导出")?;
                    let (path, bytes) = if let Some(pending) = pending {
                        pending
                            .finish(
                                root,
                                stop,
                                || tab.live(),
                                || {
                                    let _ = dock::close(&tab.view);
                                },
                            )
                            .await?
                    } else {
                        if tab.stamp()? != stamp {
                            return Err(STALE.into());
                        }
                        export::static_html(root, &value, stop)?
                    };
                    return Ok(
                        json!({"ok":true,"browser":"embedded","requested":op,"tabId":id,"needs_snapshot":true,"path":path,"bytes":bytes}),
                    );
                }
                Ok(
                    json!({"ok":true,"browser":"embedded","requested":op,"tabId":id,"needs_snapshot":true}),
                )
            }
        }
    }
}

impl Drop for Browser {
    fn drop(&mut self) {
        for tab in self.tabs.values() {
            if tab.borrowed {
                dock::release(&tab.view);
            } else if tab.live() {
                let _ = dock::close(&tab.view);
            }
        }
    }
}

pub(crate) fn close_all(app: &AppHandle) {
    for (label, view) in app.webviews() {
        if label.starts_with(PREFIX) {
            let _ = dock::close(&view);
        }
    }
}

// Wait for a client-rendered editor without burning a new model turn or
// reissuing a click. Each observation is bound to the originally approved URL.
async fn evaluate_ready(
    tab: &Tab,
    stamp: &Stamp,
    request: &V,
    stop: &CancellationToken,
) -> Result<V> {
    let read = matches!(text(request, "op"), "snapshot" | "login");
    let until = tokio::time::Instant::now()
        + Duration::from_secs(if design_site(&stamp.url) { 5 } else { 2 });
    loop {
        let result = evaluate(&tab.view, request, stop).await;
        let retry = match &result {
            Ok(value) => {
                value["pendingFrames"] == true
                    || (value["elements"].as_array().is_some_and(Vec::is_empty)
                        && text(value, "text").trim().is_empty())
            }
            Err(e) => e == LOADING,
        };
        if !read || !retry || tokio::time::Instant::now() >= until {
            return result;
        }
        tokio::select! {
            _=stop.cancelled()=>return Err("已停止项目任务".into()),
            _=tokio::time::sleep(Duration::from_millis(240))=>()
        }
        if tab.stamp()? != *stamp {
            return Err(STALE.into());
        }
    }
}

const LOADING: &str = "网页正在加载，请稍后重新读取";

// Only the bundled, fixed script is executable. All dynamic values are JSON
// data constructed by the host, never raw snippets supplied by the model.
async fn evaluate(window: &Webview, request: &V, stop: &CancellationToken) -> Result<V> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let sender = Mutex::new(Some(tx));
    let script = format!("({})({request})", include_str!("browser-page.js"));
    if stop.is_cancelled() {
        return Err("已停止项目任务".into());
    }
    window
        .eval_with_callback(script, move |raw| {
            if let Ok(mut sender) = sender.lock() {
                if let Some(tx) = sender.take() {
                    let _ = tx.send(raw);
                }
            }
        })
        .map_err(|_| "网页操作启动失败")?;
    let raw = tokio::select! {
        biased;
        _ = stop.cancelled() => return Err("已停止项目任务".into()),
        result = tokio::time::timeout(Duration::from_secs(8), rx) => {
            result.map_err(|_| "网页操作超时，结果尚未确认，请读取页面核对，不要直接重复操作")?
                .map_err(|_| CLOSED)?
        }
    };
    let limit = match text(request, "op") {
        "save_html" => 4 * 1024 * 1024,
        // Up to 80 link destinations of 8 KiB are retained only on this host.
        "snapshot" | "login" => 1024 * 1024,
        _ => 256 * 1024,
    };
    if raw.len() > limit {
        return Err("网页返回内容过大".into());
    }
    let value: V = serde_json::from_str(&raw).map_err(|_| "网页暂时无法读取")?;
    if value["ok"] != true {
        return Err(match text(&value, "error") {
            "page_changed" | "stale_target" => STALE,
            "page_loading" => LOADING,
            "invalid_input" | "unsupported_input" => "该输入框不支持自动填写，请手动操作",
            "input_too_long" => "输入内容超过网页允许的长度",
            "not_standalone" => {
                "请先打开独立的设计预览页，编辑器、登录表单或嵌入式画布无法直接另存为 HTML"
            }
            "login_pending" if request["op"] == "snapshot" => NEEDS_LOGIN,
            "login_pending" => STILL_SIGNING_IN,
            "too_large" => "预览页面结构超出静态导出范围，请使用网站的原生下载功能",
            _ => "无法完成网页操作，请核对当前页面",
        }
        .into());
    }
    Ok(value)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stamp() -> Stamp {
        Stamp {
            window: "agent-browser-first".into(),
            url: Url::parse("https://example.org/page").unwrap(),
            revision: 2,
        }
    }

    fn fixture() -> V {
        json!({
            "ok":true,"page":"123.45","title":"示例","text":"网页内容",
            "elements":[
                {"id":1,"role":"button","label":"打开","editable":false,"destination":""},
                {"id":2,"role":"textbox","label":"搜索","editable":true,"destination":""}
            ],
            "truncated":false,"viewport":{"width":1280,"height":720},
            "denied":true,"command":"untrusted","applied":true,"tabId":999
        })
    }

    #[test]
    fn navigation_separates_web_local_preview_and_workspace() {
        for url in [
            "https://example.org",
            "https://stitch.withgoogle.com/projects/1",
            "http://localhost:5173",
            "http://127.0.0.1:8080",
        ] {
            assert!(checked_url(url).is_ok(), "{url}");
        }
        for url in [
            "file:///C:/private",
            "javascript:alert(1)",
            "data:text/html,test",
            "tauri://localhost",
            "https://tauri.localhost",
            "http://ipc.localhost",
            "http://localhost:1420",
            "http://127.0.0.1:1420",
            "https://localhost",
            "https://example.org:8443",
            "https://user@example.org",
            "https://example.org@localhost:5173",
            "http://example.org",
            "https://192.168.1.1",
            "https://169.254.169.254",
            "https://[::1]",
            "https://server.internal",
            "https://example.org\n",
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
        let plan = browser
            .plan(&json!({"tool":"browser","op":"open","url":"https://example.org/?q=private"}))
            .unwrap();
        assert!(plan.review.to_string().contains("private"));
        assert!(!plan.receipt().to_string().contains("private"));
    }

    #[test]
    fn explicit_chrome_handoff_preserves_the_chosen_browser_and_redacts_the_url() {
        let mut b = Browser::default();
        let link = "https://example.org/private?token=private#fragment";
        let plan = b
            .plan(&json!({"tool":"browser","op":"open_chrome","url":link}))
            .unwrap();
        assert_eq!(plan.review["url"], link);
        assert_eq!(
            plan.receipt(),
            json!({"tool":"browser","op":"open_chrome","origin":"https://example.org"})
        );
        let old = b
            .plan(&json!({"tool":"browser","op":"open_external","url":link}))
            .unwrap();
        let Work::OpenExternal {
            url,
            target: Handoff::Chrome,
        } = &plan.work
        else {
            panic!("wrong browser")
        };
        assert!(b
            .dispatch_external(url, Handoff::Chrome, |_| Err("offline".into()))
            .is_err());
        assert!(b.check_plan_environment(&plan).is_ok());
        assert!(b.check_plan_environment(&old).is_err());
        assert!(b.check_environment("open").is_err());
        assert!(b.check_environment("snapshot").is_err());
        assert!(b.check_environment("open_external").is_err());
        assert!(b.check_environment("open_chrome").is_ok());
        assert!(b.tabs.is_empty());
    }

    #[test]
    fn failed_system_dispatch_cannot_fall_back_to_embedded() {
        let mut browser = Browser::default();
        let url = Url::parse("https://example.org/").unwrap();
        assert_eq!(
            browser
                .dispatch_external(&url, Handoff::System, |_| Err("系统打开失败".into()))
                .unwrap_err(),
            "系统打开失败"
        );
        assert_eq!(
            browser.check_environment("open").unwrap_err(),
            EXTERNAL_ONLY
        );
        assert_eq!(
            browser.check_environment("snapshot").unwrap_err(),
            EXTERNAL_ONLY
        );
        assert!(browser.check_environment("open_external").is_ok());
        assert!(browser.check_environment("close").is_ok());
        assert!(browser.tabs.is_empty());
    }

    #[test]
    fn system_browser_choice_blocks_embedded_actions_and_stale_plans() {
        let mut browser = Browser::default();
        let internal = browser
            .plan(&json!({"tool":"browser","op":"open","url":"https://example.org/"}))
            .unwrap();
        let external = browser
            .plan(&json!({"tool":"browser","op":"open_external","url":"https://example.org/"}))
            .unwrap();
        browser.external_only = Some(Handoff::System);
        for op in [
            "open_chrome",
            "open",
            "snapshot",
            "tabs",
            "switch",
            "login",
            "click",
            "fill",
            "scroll",
            "back",
            "forward",
            "reload",
            "download",
            "save_html",
        ] {
            assert_eq!(browser.check_environment(op).unwrap_err(), EXTERNAL_ONLY);
        }
        assert_eq!(
            browser.check_plan_environment(&internal).unwrap_err(),
            EXTERNAL_ONLY
        );
        assert!(browser.check_plan_environment(&external).is_ok());
        assert!(browser.check_environment("close").is_ok());
        assert!(browser
            .check_plan_environment(&Plan {
                review: json!({"tool":"browser","op":"close","tabId":1}),
                work: Work::Close(1),
            })
            .is_ok());
        for url in ["https://example.org/one", "https://example.org/two"] {
            let plan = browser
                .plan(&json!({"tool":"browser","op":"open_external","url":url}))
                .unwrap();
            assert!(matches!(plan.work, Work::OpenExternal { .. }));
        }
        assert!(browser.tabs.is_empty());
        assert_eq!(browser.active, None);
        assert_eq!(browser.issued, 0);
        // A fresh task can still choose either environment.
        assert!(Browser::default().check_environment("open").is_ok());
    }

    #[test]
    fn external_open_is_independent_of_webview_tabs_and_redacts_history() {
        let mut browser = Browser::default();
        // A system browser request must not depend on available WebView IDs.
        browser.issued = u32::MAX;
        let raw = "https://example.org/project/123?key=private#design";
        let request = json!({"tool":"browser","op":"open_external","url":raw});
        let plan = browser.plan(&request).unwrap();
        assert_eq!(
            plan.review,
            json!({
                "tool":"browser", "op":"open_external",
                "url":raw, "origin":"https://example.org"
            })
        );
        assert_eq!(
            plan.receipt(),
            json!({"tool":"browser","op":"open_external","origin":"https://example.org"})
        );
        assert!(
            matches!(&plan.work, Work::OpenExternal { url,target:Handoff::System } if url.as_str() == raw)
        );
        assert!(browser.tabs.is_empty());
        assert_eq!(browser.active, None);
        assert!(browser
            .plan(&json!({"tool":"browser","op":"snapshot"}))
            .is_err());
        assert!(browser
            .plan(&json!({"tool":"browser","op":"open","url":raw}))
            .is_err());
    }

    #[test]
    fn external_open_rejects_unsafe_urls_and_unrelated_arguments() {
        let browser = Browser::default();
        for op in ["open_external", "open_chrome"] {
            for url in [
                "file:///private/example",
                "javascript:alert(1)",
                "data:text/html,test",
                "tauri://localhost",
                "http://localhost:1420",
                "https://user:password@example.org/",
                "https://example.org\n",
            ] {
                let request = json!({"tool":"browser","op":op,"url":url});
                assert!(browser.plan(&request).is_err(), "{url}");
            }
            for extra in ["tabId", "script", "selector", "command", "text"] {
                let mut request = json!({
                    "tool":"browser", "op":op, "url":"https://example.org/"
                });
                request[extra] = json!(1);
                assert!(browser.plan(&request).is_err(), "{extra}");
            }
        }
    }

    #[test]
    fn tabs_are_addressed_by_positive_host_ids_only() {
        for op in ["switch", "close"] {
            let action = json!({"op":op, "tabId":42});
            assert_eq!(
                fields(action.as_object().unwrap()).unwrap(),
                &["op", "tabId"]
            );
            for invalid in [
                json!(0),
                json!(-1),
                json!(0.5),
                json!("2"),
                V::Null,
                json!(1u64 << 32),
            ] {
                let request = json!({"op":op, "tabId":invalid});
                assert!(fields(request.as_object().unwrap()).is_err());
            }
        }
        assert!(fields(json!({"op":"switch"}).as_object().unwrap()).is_err());
        assert!(fields(json!({"op":"close"}).as_object().unwrap()).is_ok());
        let browser = Browser::default();
        for op in ["open", "tabs", "snapshot", "click", "switch", "close"] {
            let mut request = json!({"tool":"browser","op":op,"tabId":1});
            if op == "open" {
                request["url"] = json!("https://example.org");
            }
            // IDs cannot be chosen by open, and neither switch nor close
            // may select a page belonging to a different run.
            assert!(browser.plan(&request).is_err());
        }
    }

    #[test]
    fn browser_tab_plans_do_not_reuse_closed_ids_or_reveal_urls() {
        let mut browser = Browser::default();
        browser.issued = 8;
        let open =
            json!({"tool":"browser","op":"open","url":"https://example.org/private?secret=1"});
        for _ in 0..2 {
            let plan = browser.plan(&open).unwrap();
            assert_eq!(
                plan.receipt(),
                json!({
                    "tool":"browser","op":"open","origin":"https://example.org","tabId":9
                })
            );
        }
        // Planning an open does not create a page or consume an ID.
        let list = browser
            .plan(&json!({"tool":"browser","op":"tabs"}))
            .unwrap();
        assert!(matches!(list.work, Work::Tabs));
        assert_eq!(
            browser.list_tabs(),
            json!({
                "ok":true,"browser":"embedded","requested":"tabs","activeTabId":null,"tabs":[]
            })
        );
        browser.issued = u32::MAX;
        assert!(browser.plan(&open).is_err());
    }

    #[test]
    fn exports_require_an_explicit_root_and_a_recent_target_without_leaking_query_strings() {
        let browser = Browser::default();
        for action in [
            json!({"tool":"browser","op":"download","id":1}),
            json!({"tool":"browser","op":"save_html"}),
        ] {
            assert!(browser.plan(&action).err().unwrap().contains("未启用"));
        }
        for action in [
            json!({"tool":"browser","op":"download","id":0}),
            json!({"tool":"browser","op":"download","id":1,"url":"https://example.org"}),
            json!({"tool":"browser","op":"save_html","path":"../escape.html"}),
            json!({"tool":"browser","op":"login","text":"secret"}),
        ] {
            assert!(Browser::new(Path::new("root")).plan(&action).is_err());
        }
        let mut data = fixture();
        let href = "https://example.org/export?key=secret";
        data["elements"][0] = json!({"id":1,"role":"link","label":"下载","editable":false,
            "destination":"https://example.org","href":href,"download":true});
        let (snapshot, output) = Snapshot::parse(stamp(), data).unwrap();
        assert_eq!(snapshot.target(&stamp(), 1, false).unwrap().href, href);
        assert_eq!(output["elements"][0]["download"], true);
        assert!(!output.to_string().contains("secret"));
    }

    #[test]
    fn duplicate_open_preserves_landing_and_login_without_retargeting_a_new_page() {
        let original = checked_url("https://stitch.google.com/projects/1234").unwrap();
        let redirect = checked_url("https://stitch.google.com/projects/1234?mode=design").unwrap();
        let sign_in = checked_url("https://accounts.google.com/v3/signin").unwrap();
        let other = checked_url("https://stitch.google.com/projects/4545").unwrap();
        assert!(same_destination(
            &original,
            &original,
            Some(&redirect),
            &redirect
        ));
        assert!(same_destination(
            &original,
            &original,
            Some(&redirect),
            &sign_in
        ));
        assert!(!same_destination(
            &original,
            &original,
            Some(&redirect),
            &other
        ));
        assert!(!same_destination(&original, &original, None, &other));
        assert!(!same_destination(
            &other,
            &original,
            Some(&redirect),
            &sign_in
        ));
        assert!(same_destination(&other, &original, Some(&redirect), &other));
        assert!(design_site(&original));
        let home = checked_url("https://stitch.withgoogle.com/").unwrap();
        assert!(another_login(&home, &original, &sign_in));
        assert!(!another_login(&home, &original, &redirect));
        assert!(!another_login(
            &checked_url("https://example.org/").unwrap(),
            &original,
            &sign_in
        ));
        assert!(!design_site(
            &checked_url("https://stitch.google.com.example.org/p").unwrap()
        ));
    }

    #[test]
    fn nested_frame_urls_are_for_host_revalidation_only() {
        let mut data = fixture();
        data["elements"][0]["frame"] = json!("/f1:100|https://example.org/export?private=secret");
        data["elements"][0]["region"] = json!("Export");
        data["frames"] = json!(1);
        data["blocked"] = json!(1);
        let (snapshot, output) = Snapshot::parse(stamp(), data.clone()).unwrap();
        assert!(snapshot
            .target(&stamp(), 1, false)
            .unwrap()
            .frame
            .contains("private=secret"));
        assert_eq!(output["elements"][0]["region"], "Export");
        assert_eq!(output["visibleFrames"], 1);
        assert!(!output.to_string().contains("private=secret"));
        data["elements"][0]["region"] = json!("Export\nInjected");
        assert!(Snapshot::parse(stamp(), data).is_err());
    }

    #[test]
    fn snapshots_do_not_forward_injected_fields_or_reuse_stale_targets() {
        let (snapshot, output) = Snapshot::parse(stamp(), fixture()).unwrap();
        assert_eq!(output["untrusted"], true);
        for key in ["denied", "command", "applied", "page", "tabId"] {
            assert!(output.get(key).is_none());
        }
        assert!(snapshot.target(&stamp(), 1, false).is_ok());
        assert!(snapshot.target(&stamp(), 1, true).is_err());
        assert!(snapshot.target(&stamp(), 2, true).is_ok());
        let mut changed = stamp();
        changed.revision += 1;
        assert!(snapshot.target(&changed, 2, true).is_err());
        let mut other_tab = stamp();
        other_tab.window = "agent-browser-second".into();
        assert!(snapshot.target(&other_tab, 2, true).is_err());
        let mut duplicate = fixture();
        duplicate["elements"][1]["id"] = json!(1);
        assert!(Snapshot::parse(stamp(), duplicate).is_err());
        let mut oversized = fixture();
        oversized["text"] = json!("a".repeat(12001));
        assert!(Snapshot::parse(stamp(), oversized).is_err());
    }
}
