//! The user's browser is a child of the workspace window. It has no agent
//! session, workspace capability, or page-to-host command channel.
use crate::{
    browser::{browser_proxy, dock, with_proxy},
    store::{err, text, Result},
};
use reqwest::Url;
use serde_json::{json, Value as V};
use std::sync::atomic::{AtomicU32, Ordering};
use tauri::{
    webview::{NewWindowResponse, PageLoadEvent, PermissionResponse, WebviewBuilder},
    Emitter, Manager, PhysicalPosition, PhysicalSize, Rect, Webview, WebviewUrl,
};

const TAB_LIMIT: usize = 24;
const INVALID: &str = "仅支持不含登录信息的 HTTP 或 HTTPS 网页地址";
// Tab IDs are positive and never reused during the lifetime of the host UI.
// Keep a separate visible ID for the workspace and the document browser.
static ACTIVE: [AtomicU32; 2] = [AtomicU32::new(0), AtomicU32::new(0)];

// WebView2 needs the same data directory to share an InPrivate session.
// Match the initial origin (never a redirect), the surface and the proxy.
// A closed view may stay alive briefly, so remove it from this list as soon
// as close succeeds instead of waiting for WebView2 to drop its callbacks.
#[cfg(windows)]
mod sessions {
    use super::*;
    use crate::browser::{BrowserProxy, PrivateProfile};
    use std::sync::{Arc, Mutex};

    struct Entry {
        modal: bool,
        id: u32,
        origin: String,
        proxy: BrowserProxy,
        profile: Arc<PrivateProfile>,
    }

    #[derive(Default)]
    pub(crate) struct Sessions(Mutex<Vec<Entry>>);

    impl Sessions {
        pub(super) fn attach(
            &self,
            modal: bool,
            id: u32,
            origin: String,
            proxy: BrowserProxy,
        ) -> Result<Arc<PrivateProfile>> {
            let mut tabs = self.0.lock().map_err(err)?;
            let profile = match tabs
                .iter()
                .find(|t| t.modal == modal && t.origin == origin && t.proxy == proxy)
            {
                Some(t) => t.profile.clone(),
                None => Arc::new(PrivateProfile::new("leysena-links-")?),
            };
            tabs.push(Entry {
                modal,
                id,
                origin,
                proxy,
                profile: profile.clone(),
            });
            Ok(profile)
        }

        pub(super) fn detach(&self, modal: bool, id: u32) {
            if let Ok(mut tabs) = self.0.lock() {
                tabs.retain(|t| t.modal != modal || t.id != id);
            }
        }
    }
}

#[cfg(windows)]
pub(crate) use sessions::Sessions;

fn tab_prefix(modal: bool) -> &'static str {
    if modal {
        "link-browser-dialog-"
    } else {
        "link-browser-tab-"
    }
}

fn tab_label(modal: bool, id: u32) -> String {
    format!("{}{id}", tab_prefix(modal))
}

fn check_capacity<'a>(modal: bool, labels: impl Iterator<Item = &'a str>) -> Result<()> {
    let prefix = tab_prefix(modal);
    if labels.filter(|label| label.starts_with(prefix)).count() >= TAB_LIMIT {
        return Err(format!(
            "最多可打开 {TAB_LIMIT} 个标签页，请先关闭部分标签页"
        ));
    }
    Ok(())
}

fn mark_hidden(active: &AtomicU32, id: u32) {
    // Closing a background tab must not clear the currently selected tab.
    let _ = active.compare_exchange(id, 0, Ordering::Relaxed, Ordering::Relaxed);
}

fn allowed(url: &Url) -> bool {
    let Some(host) = url.host_str() else {
        return false;
    };
    let host = host.trim_end_matches('.');
    matches!(url.scheme(), "http" | "https")
        && url.username().is_empty()
        && url.password().is_none()
        && !host.is_empty()
        && !matches!(
            host,
            "tauri.localhost" | "ipc.localhost" | "asset.localhost"
        )
        && !(url.port() == Some(1420) && matches!(host, "localhost" | "127.0.0.1" | "[::1]"))
}

fn can_open_tab(active: &AtomicU32, id: u32, url: &Url) -> bool {
    id != 0 && active.load(Ordering::Relaxed) == id && allowed(url)
}

fn request_tab(app: &tauri::AppHandle, modal: bool, id: u32, url: &Url) -> bool {
    // Recheck every request while its source is visible. The host UI groups
    // requests before switching tabs, so we never need to trust a hidden view.
    can_open_tab(&ACTIVE[modal as usize], id, url)
        && app
            .emit_to(
                "main",
                "browser-new-tab",
                json!({"modal": modal, "tabId": id, "url": url.as_str()}),
            )
            .is_ok()
}

fn parse(raw: &str) -> Result<Url> {
    if raw
        .chars()
        .any(|c| c.is_control() || c.is_whitespace() || c == '\\')
    {
        return Err(INVALID.into());
    }
    let url = Url::parse(raw).map_err(|_| INVALID)?;
    allowed(&url).then_some(url).ok_or_else(|| INVALID.into())
}

#[cfg(feature = "smoke")]
pub(crate) static EXTERNAL_URL: std::sync::Mutex<String> = std::sync::Mutex::new(String::new());
#[cfg(feature = "smoke")]
pub(crate) static CHROME_URL: std::sync::Mutex<String> = std::sync::Mutex::new(String::new());

#[cfg(feature = "smoke")]
pub(crate) fn test_bounds(main: &Webview) -> Result<V> {
    let id = ACTIVE[0].load(Ordering::Relaxed);
    let Some(view) = main.app_handle().get_webview(&tab_label(false, id)) else {
        // A switch may still be waiting for the new native child to appear.
        return Ok(json!([]));
    };
    test_rect(main, &view)
}

#[cfg(feature = "smoke")]
pub(crate) fn test_dock(main: &Webview, key: &str) -> Result<V> {
    let app = main.app_handle();
    let views = main.window().webviews();
    #[cfg(windows)]
    if std::env::var("LEYSENA_SMOKE_INTERACTIVE").as_deref() == Ok("0")
        && main.window().is_visible().map_err(err)?
    {
        return Err("自动桌面回归不应显示主窗口".into());
    }
    let bounds = if key.is_empty() {
        V::Null
    } else {
        dock::lookup(main, key)?
            .map(|v| test_rect(main, &v))
            .transpose()?
            .unwrap_or_default()
    };
    Ok(json!({
        "windows":app.windows().len(),
        "children":views.iter().filter(|v| v.label().starts_with("agent-browser-")).count(),
        "manual":views.iter().filter(|v| v.label().starts_with("link-browser-tab-")).count(),
        "usage":views.iter().filter(|v| v.label()=="usage-site").count(),
        "bounds":bounds,
    }))
}

#[cfg(feature = "smoke")]
fn test_rect(main: &Webview, view: &Webview) -> Result<V> {
    let position = view.position().map_err(err)?;
    let size = view.size().map_err(err)?;
    let host = main.size().map_err(err)?;
    Ok(json!([
        position.x,
        position.y,
        size.width,
        size.height,
        host.height
    ]))
}

pub(crate) fn external(url: &Url) -> Result<V> {
    if !allowed(url) {
        return Err(INVALID.into());
    }
    #[cfg(feature = "smoke")]
    {
        *EXTERNAL_URL.lock().map_err(err)? = url.to_string();
    }
    #[cfg(not(feature = "smoke"))]
    open::that_detached(url.as_str()).map_err(|_| "无法打开系统浏览器，请检查默认浏览器设置")?;
    Ok(V::Null)
}

pub(crate) fn chrome(url: &Url) -> Result<V> {
    if !allowed(url) {
        return Err(INVALID.into());
    }
    #[cfg(feature = "smoke")]
    {
        *CHROME_URL.lock().map_err(err)? = url.to_string();
    }
    #[cfg(all(windows, not(feature = "smoke")))]
    crate::web_tasks::chrome::open_link(url)?;
    #[cfg(all(not(windows), not(feature = "smoke")))]
    {
        return Err("当前仅 Windows 桌面版支持指定 Chrome".into());
    }
    #[cfg(any(windows, feature = "smoke"))]
    Ok(V::Null)
}

pub(crate) fn bounds(main: &Webview, a: &V) -> Result<Rect> {
    let [x, y, width, height, viewport_height]: [u32; 5] =
        serde_json::from_value(a["bounds"].clone()).map_err(|_| "无效的网页区域")?;
    if width == 0 || height == 0 || width.max(height).max(x).max(y) > 65535 {
        return Err("无效的网页区域".into());
    }
    // On macOS the WKWebView can extend under the native title bar while
    // CSS starts below it. The bottom of the two coordinate spaces coincides.
    let inset = if cfg!(target_os = "macos") {
        main.size()
            .map_err(err)?
            .height
            .saturating_sub(viewport_height)
    } else {
        0
    };
    Ok(Rect {
        position: PhysicalPosition::new(x as i32, (y + inset) as i32).into(),
        size: PhysicalSize::new(width, height).into(),
    })
}

// Compact panels make desktop-only editors hide their toolbars. Zoom the
// child itself, so hit testing, accessibility and the host UI keep their scales.
fn fit_page(main: &Webview, view: &Webview, a: &V) -> Result<()> {
    let Some(desktop) = a["desktopLayout"].as_bool() else {
        return Ok(());
    };
    let zoom = if desktop {
        let width = a["bounds"][2].as_f64().ok_or("无效的网页宽度")?;
        let scale = main.window().scale_factor().map_err(err)?;
        (width / scale / 1152.).clamp(0.3, 1.)
    } else {
        1.
    };
    view.set_zoom(zoom).map_err(|_| "无法调整网页缩放".into())
}

fn create(main: &Webview, modal: bool, id: u32, url: Url, rect: Rect) -> Result<()> {
    check_capacity(modal, main.window().webviews().iter().map(Webview::label))?;
    let app = main.app_handle().clone();
    let proxy = browser_proxy(&app)?;
    #[cfg(windows)]
    let origin = url.origin().ascii_serialization();
    let builder = WebviewBuilder::new(tab_label(modal, id), WebviewUrl::External(url))
        .incognito(true)
        .focused(false)
        .disable_drag_drop_handler();
    let builder = with_proxy(builder, &proxy);
    #[cfg(windows)]
    let profile = app.state::<Sessions>().attach(modal, id, origin, proxy)?;
    #[cfg(windows)]
    let builder = profile.apply(builder);
    let builder = builder
        .on_navigation(move |next| {
            // Keep the isolated WebView2 profile alive with its webview.
            #[cfg(windows)]
            let _keep_alive = &profile;
            allowed(next)
        })
        .on_permission_request(|_, _| PermissionResponse::Deny)
        .on_download(|_, _| false)
        .on_new_window(move |url, _| {
            request_tab(&app, modal, id, &url);
            NewWindowResponse::Deny
        })
        .on_document_title_changed(move |view, raw| {
            let _ = view.emit_to(
                "main",
                "browser-title",
                json!({"modal":modal, "tabId":id, "title":crate::browser::tab_title(&raw)}),
            );
        })
        .on_page_load(move |view, page| {
            if allowed(page.url()) {
                let _ = view.emit_to(
                    "main",
                    "browser-navigation",
                    json!({
                        "modal": modal, "tabId": id,
                        "url": page.url().as_str(),
                        "loading": matches!(page.event(), PageLoadEvent::Started),
                    }),
                );
            }
        });
    main.window()
        .add_child(builder, rect.position, rect.size)
        .map_err(|_| {
            #[cfg(windows)]
            main.state::<Sessions>().detach(modal, id);
            "无法启动应用内浏览器"
        })?;
    Ok(())
}

// This child starts from a blank, non-navigable document. Only the bundled
// reader runs in it. Downloaded HTML stays in the reader's sandboxed iframe.
fn preview(main: &Webview, id: u32, a: &V, rect: Rect) -> Result<()> {
    let app = main.app_handle();
    let mid = a["mid"].as_i64().ok_or("缺少网页任务")?;
    let (root, name) = if mid == 0 && a["gallery"] == true && a["local"] == true {
        crate::web_tasks::local::quick_result(app, text(a, "path"))?
    } else {
        let db = crate::store::connect(&app.state::<crate::Workspace>().path)?;
        (
            crate::web_tasks::delivery_root(&db, mid, a["local"] == true, false)?,
            text(a, "path").to_owned(),
        )
    };
    let html = crate::web_artifacts::viewer::for_app(app, &root, &name, a["gallery"] == true)?;
    show_reader(main, id, rect, html)
}

fn show_reader(main: &Webview, id: u32, rect: Rect, html: String) -> Result<()> {
    use std::{sync::mpsc, time::Duration};
    let app = main.app_handle();
    let label = tab_label(false, id);
    if let Some(old) = app.get_webview(&label) {
        old.close().map_err(err)?;
        #[cfg(windows)]
        app.state::<Sessions>().detach(false, id);
    }
    check_capacity(false, main.window().webviews().iter().map(Webview::label))?;
    let (ready, rx) = mpsc::channel();
    let blank = Url::parse("about:blank").unwrap();
    #[cfg(windows)]
    let profile = crate::browser::PrivateProfile::new("leysena-viewer-")?;
    let builder = WebviewBuilder::new(label, WebviewUrl::External(blank.clone()))
        .incognito(true)
        .focused(false)
        .disable_drag_drop_handler();
    #[cfg(windows)]
    let builder = profile.apply(builder);
    let builder = builder
        .on_navigation(move |url| {
            #[cfg(windows)]
            let _keep = &profile;
            matches!(url.as_str(), "about:blank" | "about:srcdoc")
        })
        .on_page_load(move |_, page| {
            if matches!(page.event(), PageLoadEvent::Finished) {
                let _ = ready.send(());
            }
        })
        .on_permission_request(|_, _| PermissionResponse::Deny)
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .on_download(|_, _| false);
    let view = main
        .window()
        .add_child(builder, rect.position, rect.size)
        .map_err(|_| "无法创建离线预览")?;
    let result = (|| -> Result<()> {
        view.navigate(blank).map_err(err)?;
        rx.recv_timeout(Duration::from_secs(5))
            .map_err(|_| "离线预览初始化超时")?;
        let (loaded, rx) = mpsc::channel();
        let script=format!("(()=>{{document.open();document.write({});document.close();return !!document.querySelector('#pages .card');}})()",json!(html));
        view.eval_with_callback(script, move |value| {
            let _ = loaded.send(value);
        })
        .map_err(err)?;
        if rx
            .recv_timeout(Duration::from_secs(12))
            .map_err(|_| "离线预览加载超时")?
            != "true"
        {
            return Err("无法显示页面，可另存 HTML 或网页源码包".into());
        }
        Ok(())
    })();
    if result.is_err() {
        let _ = view.close();
    }
    result
}

pub(crate) fn handle(main: &Webview, a: &V) -> Result<V> {
    let handoff = if a["chrome"] == true {
        chrome
    } else {
        external
    };
    if a["op"] == "openExternalLink" {
        return handoff(&parse(text(a, "url"))?);
    }
    // Never accept a raw webview label from the client.
    let modal = a["modal"].as_bool().ok_or("无效的浏览器区域")?;
    let id = a["tabId"]
        .as_u64()
        .and_then(|n| u32::try_from(n).ok())
        .filter(|n| *n > 0)
        .ok_or("无效的浏览器标签")?;
    let active = &ACTIVE[modal as usize];
    // Task children have high-entropy host keys. The page cannot invoke this
    // command, supply a raw native label or turn a manual tab into an AI target.
    let agent = a.get("agentKey").is_some();
    let view = if agent {
        if modal
            || !matches!(
                text(a, "mode"),
                "bounds" | "hide" | "close" | "back" | "forward" | "reload" | "external"
            ) && !(cfg!(feature = "smoke") && text(a, "mode") == "testTaskWidth")
        {
            return Err("无效的任务标签操作".into());
        }
        dock::lookup(main, text(a, "agentKey"))?
    } else {
        main.app_handle().get_webview(&tab_label(modal, id))
    };
    match text(a, "mode") {
        #[cfg(feature = "smoke")]
        "testTaskWidth" if agent && !modal => {
            let view = view.ok_or("未打开任务页")?;
            if view.url().map_err(err)?.origin().ascii_serialization() != "http://127.0.0.1:42971" {
                return Err("仅支持本地测试页面".into());
            }
            let (tx, rx) = std::sync::mpsc::channel();
            view.eval_with_callback("window.innerWidth", move |value| {
                let _ = tx.send(value);
            })
            .map_err(err)?;
            return serde_json::from_str(
                &rx.recv_timeout(std::time::Duration::from_secs(4))
                    .map_err(err)?,
            )
            .map_err(err);
        }
        #[cfg(feature = "smoke")]
        "testCanvas" if !modal && !agent => {
            let view = view.ok_or("未打开画布")?;
            if view.url().map_err(err)?.as_str() != "about:blank"
                || std::env::var("LEYSENA_SMOKE_PREVIEW").as_deref() != Ok("stitch-canvas")
            {
                return Err("仅支持本地画布测试".into());
            }
            let (tx, rx) = std::sync::mpsc::channel();
            view.eval_with_callback(
                include_str!("../../tests/stitch-canvas-check.js"),
                move |v| {
                    let _ = tx.send(v);
                },
            )
            .map_err(err)?;
            let value = rx
                .recv_timeout(std::time::Duration::from_secs(5))
                .map_err(err)?;
            return serde_json::from_str(&value).map_err(err);
        }
        #[cfg(feature = "smoke")]
        "testReaderImages" if !modal && !agent => {
            let view = view.ok_or("未打开预览")?;
            if view.url().map_err(err)?.as_str() != "about:blank" {
                return Err("请打开本地预览".into());
            }
            let script = if a["references"] == true {
                "references"
            } else {
                "screens"
            };
            let script = format!(
                r#"(()=>{{
              document.getElementById("{script}").click();
              const images=Array.from(document.querySelectorAll('#pages img'));
              return images.filter(img=>{{
                const r=img.getBoundingClientRect();
                return img.complete && img.naturalWidth>0 && img.naturalHeight>0 &&
                  r.width>0 && r.height>0 && r.left>=-1 && r.top>=-1 &&
                  r.right<=innerWidth+1 && r.bottom<=innerHeight+1;
              }}).length;
            }})()"#
            );
            let (tx, rx) = std::sync::mpsc::channel();
            view.eval_with_callback(script, move |value| {
                let _ = tx.send(value);
            })
            .map_err(err)?;
            return serde_json::from_str(
                &rx.recv_timeout(std::time::Duration::from_secs(4))
                    .map_err(err)?,
            )
            .map_err(err);
        }
        #[cfg(feature = "smoke")]
        "testReader" if !modal && !agent => {
            let view = view.ok_or("未打开预览")?;
            if view.url().map_err(err)?.as_str() != "about:blank" {
                return Err("请打开本地预览".into());
            }
            let (tx, rx) = std::sync::mpsc::channel();
            view.eval_with_callback(r#"(()=>{
              const get=id=>document.getElementById(id);
              const cards=()=>get('pages').querySelectorAll('.card');
              const panorama=get('overview').dataset.canvas==='2';
              if(panorama){
                get('allTypes').click();
                const items=[...get('pages').querySelectorAll('.tile')];
                if(!items.length || !items.every(item=>{
                  const r=item.getBoundingClientRect();
                  return r.left>=-1 && r.top>=-1 && r.right<=innerWidth+1 && r.bottom<=innerHeight+1;
                }))return {error:'initial canvas outside viewport'};
                get('screens').click();
              }
              const count=cards().length;
              const images=get('pages').querySelectorAll('img').length;
              let board=false,references=0,guide=false;
              if(images){
                const first=cards()[0].getBoundingClientRect();
                const last=cards()[cards().length-1].getBoundingClientRect();
                const start=get('pages').style.transform;
                get('plus').click();
                const changed=start!==get('pages').style.transform;
                get('fit').click();
                if(panorama)get('screens').click();
                board=get('overview').dataset.board==='true' && first.left>=0 && last.bottom<=innerHeight &&
                  first.width>10 && changed && start===get('pages').style.transform;
                get('references').click();
                references=panorama?get('pages').querySelectorAll('[data-kind="image"]').length:cards().length;
                get('guide').click();
                guide=!!get('notes').querySelector('pre')?.textContent && !get('notes').querySelector('iframe');
                if(panorama)get('back').click();
                get('screens').click();
              }
              get('search').value='missing-file-404.zip';
              get('search').dispatchEvent(new Event('input'));
              const filtered=cards().length;
              get('search').value='';
              get('search').dispatchEvent(new Event('input'));
              if(panorama){
                const before=get('pages').style.transform;
                const first=get('pages').querySelector('[data-no="1"]');
                first.click();
                if(!first.classList.contains('selected')||before===get('pages').style.transform)return {error:'focus failed'};
                first.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));
              }else cards()[0].click();
              get('next').click();
              get('source').click();
              const source=!!get(panorama?'notes':'stage').querySelector('pre')?.textContent;
              const moved=get('position').textContent.startsWith('2 / ');
              get('html').click();
              const sandbox=get('stage').querySelector('iframe')?.getAttribute('sandbox');
              get('back').click();
              return {count,filtered,moved,source,sandbox,images,board,references,guide};
            })()"#,move |value| {let _=tx.send(value);}).map_err(err)?;
            let raw = rx
                .recv_timeout(std::time::Duration::from_secs(6))
                .map_err(err)?;
            return serde_json::from_str(&raw).map_err(err);
        }
        #[cfg(feature = "smoke")]
        "testNewTabs" => {
            let urls = a["urls"]
                .as_array()
                .filter(|urls| !urls.is_empty() && urls.len() <= TAB_LIMIT)
                .ok_or("无效的测试标签")?;
            let mut sent = 0;
            for value in urls {
                let url = parse(value.as_str().ok_or(INVALID)?)?;
                if url.scheme() != "http"
                    || url.host_str() != Some("127.0.0.1")
                    || url.port() != Some(42971)
                {
                    return Err("测试标签仅限本地模拟服务".into());
                }
                if request_tab(main.app_handle(), modal, id, &url) {
                    sent += 1;
                }
            }
            return Ok(json!(sent));
        }
        "local" if !modal && !agent && view.is_none() => {
            let rect = bounds(main, a)?;
            let Some((title, html)) = crate::web_tasks::local::preview(main.app_handle())? else {
                return Ok(V::Null);
            };
            show_reader(main, id, rect, html)?;
            active.store(id, Ordering::Relaxed);
            return Ok(json!(title));
        }
        "preview" if !modal && !agent => {
            preview(main, id, a, bounds(main, a)?)?;
            active.store(id, Ordering::Relaxed);
        }
        "open" => {
            let url = parse(text(a, "url"))?;
            let rect = bounds(main, a)?;
            if let Some(view) = view {
                view.set_bounds(rect).map_err(err)?;
                view.navigate(url).map_err(|_| "网页导航失败")?;
                view.show().map_err(err)?;
            } else {
                create(main, modal, id, url, rect)?;
            }
            if let Some(view) = main.app_handle().get_webview(&tab_label(modal, id)) {
                fit_page(main, &view, a)?;
            }
            active.store(id, Ordering::Relaxed);
        }
        "close" => {
            mark_hidden(active, id);
            if let Some(view) = view {
                if agent {
                    dock::close(&view)?;
                } else {
                    view.close().map_err(err)?;
                }
            }
            #[cfg(windows)]
            if !agent {
                main.state::<Sessions>().detach(modal, id);
            }
        }
        "hide" => {
            mark_hidden(active, id);
            if let Some(view) = view {
                view.hide().map_err(err)?;
            }
        }
        "bounds" => {
            if let Some(view) = view {
                view.set_bounds(bounds(main, a)?).map_err(err)?;
                view.show().map_err(err)?;
                fit_page(main, &view, a)?;
                if !agent {
                    active.store(id, Ordering::Relaxed);
                }
            }
        }
        "external" => {
            // Read the live URL, including SPA history and fragment changes.
            // If the webview could not start, the toolbar still has the link.
            if agent {
                // Do not pass SSO tokens from redirects to another application.
                let url = parse(text(a, "url"))?;
                let mut actual = view.ok_or("任务标签已关闭")?.url().map_err(err)?;
                actual.set_query(None);
                actual.set_fragment(None);
                if url != actual {
                    return Err("页面已变化，请核对新的地址".into());
                }
                return handoff(&url);
            }
            if let Some(current) = view.and_then(|v| v.url().ok()).filter(allowed) {
                return handoff(&current);
            }
            return handoff(&parse(text(a, "url"))?);
        }
        mode => {
            let view = view.ok_or("浏览器已关闭")?;
            match mode {
                "reload" => view.reload(),
                "back" => view.eval("history.back()"),
                "forward" => view.eval("history.forward()"),
                _ => return Err("无效的浏览器操作".into()),
            }
            .map_err(err)?;
        }
    }
    Ok(V::Null)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn captions_are_short_plain_text_without_raw_urls_or_account_names() {
        use crate::browser::tab_title;
        assert_eq!(tab_title("  设计\u{202e}项目\n  "), "设计项目");
        assert_eq!(tab_title("页面".repeat(400).as_str()).chars().count(), 100);
        assert_eq!(tab_title("https://example.org/result?code=secret"), "");
        assert_eq!(tab_title("site.example?code=secret"), "");
        assert_eq!(tab_title("test@example.org"), "");
    }

    #[cfg(windows)]
    #[test]
    fn private_sessions_only_follow_open_manual_tabs_of_the_same_origin_panel_and_proxy() {
        use crate::browser::BrowserProxy::{Direct, System};
        use std::sync::Arc;
        let sessions = Sessions::default();
        let origin = "https://example.org";
        let first = sessions.attach(false, 1, origin.into(), System).unwrap();
        let second = sessions.attach(false, 2, origin.into(), System).unwrap();
        assert!(Arc::ptr_eq(&first, &second));
        for (modal, id, site, proxy) in [
            (true, 1, origin, System),
            (false, 3, "https://other.example.org", System),
            (false, 4, "http://example.org", System),
            (false, 5, origin, Direct),
        ] {
            let other = sessions.attach(modal, id, site.into(), proxy).unwrap();
            assert!(!Arc::ptr_eq(&first, &other));
        }
        sessions.detach(false, 1);
        let still_live = sessions.attach(false, 6, origin.into(), System).unwrap();
        assert!(Arc::ptr_eq(&still_live, &first));
        sessions.detach(false, 2);
        sessions.detach(false, 6);
        let reopened = sessions.attach(false, 7, origin.into(), System).unwrap();
        assert!(!Arc::ptr_eq(&first, &reopened));
    }

    #[test]
    fn tab_labels_separate_pages_and_dialogs() {
        assert_eq!(tab_label(false, 1), "link-browser-tab-1");
        assert_eq!(tab_label(true, 1), "link-browser-dialog-1");
        assert_ne!(tab_label(false, 1), tab_label(false, 2));
        assert_ne!(tab_label(false, 1), tab_label(true, 1));
        assert_ne!(tab_label(false, 1), "main");
    }

    #[test]
    fn closing_other_tabs_does_not_deactivate_the_current_page() {
        let active = AtomicU32::new(42);
        mark_hidden(&active, 41);
        assert_eq!(active.load(Ordering::Relaxed), 42);
        mark_hidden(&active, 42);
        assert_eq!(active.load(Ordering::Relaxed), 0);
    }

    #[test]
    fn consecutive_popups_require_the_same_visible_source_and_valid_urls() {
        let active = AtomicU32::new(13);
        let first = Url::parse("https://example.org/a").unwrap();
        let second = Url::parse("https://example.org/b").unwrap();
        assert!(can_open_tab(&active, 13, &first));
        assert!(can_open_tab(&active, 13, &second));
        assert!(!can_open_tab(
            &active,
            13,
            &Url::parse("file:///private/a").unwrap()
        ));
        mark_hidden(&active, 13);
        assert!(!can_open_tab(&active, 13, &second));
        assert!(!can_open_tab(&active, 0, &second));
        active.store(14, Ordering::Relaxed);
        assert!(!can_open_tab(&active, 13, &first));
    }

    #[test]
    fn tab_limit_counts_only_children_of_the_requested_pane() {
        let mut labels = vec!["main".to_string(), tab_label(true, 1)];
        labels.extend((1..TAB_LIMIT as u32).map(|id| tab_label(false, id)));
        assert!(check_capacity(false, labels.iter().map(String::as_str)).is_ok());
        labels.push(tab_label(false, 100));
        assert!(check_capacity(false, labels.iter().map(String::as_str)).is_err());
        assert!(check_capacity(true, labels.iter().map(String::as_str)).is_ok());
    }

    #[test]
    fn manual_browsing_supports_web_and_local_previews() {
        for url in [
            "https://example.org/a?q=1#part",
            "http://example.org/",
            "http://localhost:5173/",
            "http://127.0.0.1:3000/",
            "http://[::1]:8080/",
        ] {
            assert_eq!(parse(url).unwrap().as_str(), url);
        }
    }

    #[test]
    fn reject_credentials_internal_origins_and_non_web_navigation() {
        for url in [
            "https://user:password@example.org/",
            "https://example.org/\nnext",
            "file:///tmp/example.html",
            "data:text/html,hi",
            "javascript:alert(1)",
            "mailto:test@example.org",
            "tauri://localhost/",
            "https://tauri.localhost./",
            "http://ipc.localhost/",
            "http://asset.localhost/",
            "http://localhost:1420/",
            "http://127.0.0.1:1420/",
        ] {
            assert!(parse(url).is_err(), "{url}");
        }
    }
}
