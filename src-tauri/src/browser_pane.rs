//! The user's browser is a child of the workspace window. It has no agent
//! session, workspace capability, or page-to-host command channel.
use crate::{
    browser::{browser_proxy, BrowserProxy},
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
pub(crate) fn test_bounds(main: &Webview) -> Result<V> {
    let id = ACTIVE[0].load(Ordering::Relaxed);
    let Some(view) = main.app_handle().get_webview(&tab_label(false, id)) else {
        // A switch may still be waiting for the new native child to appear.
        return Ok(json!([]));
    };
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

fn bounds(main: &Webview, a: &V) -> Result<Rect> {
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

fn create(main: &Webview, modal: bool, id: u32, url: Url, rect: Rect) -> Result<()> {
    check_capacity(modal, main.window().webviews().iter().map(Webview::label))?;
    let app = main.app_handle().clone();
    #[cfg(windows)]
    let profile = tempfile::Builder::new()
        .prefix("leysena-links-")
        .tempdir()
        .map_err(|_| "无法创建隔离浏览器目录")?;
    let builder = WebviewBuilder::new(tab_label(modal, id), WebviewUrl::External(url))
        .incognito(true)
        .focused(false)
        .disable_drag_drop_handler();
    #[cfg(windows)]
    let builder = builder.data_directory(profile.path().to_path_buf());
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
    let builder = match browser_proxy(main.app_handle())? {
        BrowserProxy::System => builder,
        #[cfg(windows)]
        BrowserProxy::Direct => builder
            .additional_browser_args("--no-proxy-server --disable-features=msWebOOUI,msPdfOOUI"),
        #[cfg(windows)]
        BrowserProxy::Custom(url) => builder.proxy_url(url),
    };
    main.window()
        .add_child(builder, rect.position, rect.size)
        .map_err(|_| "无法启动应用内浏览器")?;
    Ok(())
}

pub(crate) fn handle(main: &Webview, a: &V) -> Result<V> {
    if a["op"] == "openExternalLink" {
        return external(&parse(text(a, "url"))?);
    }
    // Never accept a raw webview label from the client.
    let modal = a["modal"].as_bool().ok_or("无效的浏览器区域")?;
    let id = a["tabId"]
        .as_u64()
        .and_then(|n| u32::try_from(n).ok())
        .filter(|n| *n > 0)
        .ok_or("无效的浏览器标签")?;
    let active = &ACTIVE[modal as usize];
    let label = tab_label(modal, id);
    let view = main.app_handle().get_webview(&label);
    match text(a, "mode") {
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
            active.store(id, Ordering::Relaxed);
        }
        "close" => {
            mark_hidden(active, id);
            if let Some(view) = view {
                view.close().map_err(err)?;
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
                active.store(id, Ordering::Relaxed);
            }
        }
        "external" => {
            // Read the live URL, including SPA history and fragment changes.
            // If the webview could not start, the toolbar still has the link.
            if let Some(current) = view.and_then(|v| v.url().ok()).filter(allowed) {
                return external(&current);
            }
            return external(&parse(text(a, "url"))?);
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
