use crate::{
    store::{self, err, text, Result},
    Workspace,
};
use reqwest::Url;
use serde_json::{json, Value as V};
use std::{sync::Mutex, time::Duration};
use tauri::{
    webview::NewWindowResponse, AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};

const SITE: &str = "usage-site";
const URL: &str = "https://chatgpt.com/settings/usage";
fn allowed(u: &Url) -> bool {
    u.scheme() == "https"
        && u.port().is_none()
        && u.username().is_empty()
        && u.password().is_none()
        && matches!(
            u.host_str(),
            Some(
                "chatgpt.com"
                    | "auth.openai.com"
                    | "auth.chatgpt.com"
                    | "login.openai.com"
                    | "accounts.google.com"
                    | "login.microsoftonline.com"
                    | "login.live.com"
                    | "appleid.apple.com"
                    | "account.apple.com"
            )
        )
}
fn usage(u: &Url) -> bool {
    allowed(u)
        && u.host_str() == Some("chatgpt.com")
        && (matches!(
            u.path(),
            "/settings/usage"
                | "/settings/usage/"
                | "/codex/settings/usage"
                | "/codex/settings/usage/"
        ) || u.path() == "/"
            && u.fragment()
                .is_some_and(|h| h.eq_ignore_ascii_case("settings/usage")))
}
pub fn close(app: &AppHandle) -> Result<()> {
    if let Some(site) = app.get_webview_window(SITE) {
        site.destroy().map_err(err)?;
    }
    Ok(())
}
fn open(app: &AppHandle, back: bool) -> Result<()> {
    let url = Url::parse(URL).map_err(err)?;
    if let Some(site) = app.get_webview_window(SITE) {
        if back {
            site.navigate(url).map_err(err)?;
        }
        site.unminimize().map_err(err)?;
        return site.set_focus().map_err(err);
    }
    let db = store::connect(&app.state::<Workspace>().path)?;
    let proxy = store::pref(&db, "proxy")?;
    #[cfg_attr(not(target_os = "windows"), allow(unused_mut))]
    let mut builder = WebviewWindowBuilder::new(app, SITE, WebviewUrl::External(url))
        .title("ChatGPT 用量 · 请在主窗口点击「读取当前页」")
        .inner_size(900., 720.)
        .incognito(true)
        .disable_drag_drop_handler()
        .on_navigation(allowed)
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .on_download(|_, _| false);
    let unsupported = "内置网页不支持当前代理配置，可在外部浏览器查看后粘贴额度文字。";
    match text(&proxy, "mode") {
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
            #[cfg(target_os = "windows")]
            {
                builder = builder.proxy_url(u);
            }
            #[cfg(not(target_os = "windows"))]
            return Err(unsupported.into());
        }
        "direct" => {
            #[cfg(target_os = "windows")]
            {
                builder = builder.additional_browser_args(
                    "--no-proxy-server --disable-features=msWebOOUI,msPdfOOUI",
                );
            }
            #[cfg(not(target_os = "windows"))]
            return Err(unsupported.into());
        }
        "" | "system" => {}
        _ => return Err(unsupported.into()),
    }
    builder
        .build()
        .map_err(|_| "官网窗口启动失败，可在浏览器打开后粘贴额度文字")?;
    Ok(())
}
// Execute once, only after an explicit click. No persistent scripts or page listeners.
async fn read(site: &WebviewWindow, context: &str, expected: &str) -> Result<V> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let sender = Mutex::new(Some(tx));
    let script = format!("({})({context})", include_str!("visible-usage.js"));
    site.eval_with_callback(script, move |v| {
        if let Ok(mut lock) = sender.lock() {
            if let Some(tx) = lock.take() {
                let _ = tx.send(v);
            }
        }
    })
    .map_err(|_| "暂时无法读取当前页")?;
    let raw = tokio::time::timeout(Duration::from_secs(5), rx)
        .await
        .map_err(|_| "读取超时，请稍后重试")?
        .map_err(|_| "用量页已关闭")?;
    if raw.len() <= 60000 {
        if let Ok(value) = serde_json::from_str::<V>(&raw) {
            if !expected.is_empty()
                && value["email"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(V::as_str)
                    .any(|s| !s.eq_ignore_ascii_case(expected))
            {
                return Err("页面邮箱与绑定账号不符，请核对后重试".into());
            }
            let lines = text(&value, "text");
            if !lines.is_empty() && lines.chars().count() <= 8000 && !lines.contains('@') {
                return Ok(json!(lines));
            }
        }
    }
    Err("未找到可读的官网额度，请等待用量卡片显示，或手动粘贴".into())
}
pub async fn handle(app: &AppHandle, a: &V) -> Result<V> {
    let expected = text(a, "email");
    match text(a, "mode") {
        "close" => close(app)?,
        "open" | "back" => open(app, text(a, "mode") == "back")?,
        "read" => {
            let site = app.get_webview_window(SITE).ok_or("请先打开官网用量页")?;
            let before = site.url().map_err(err)?;
            if !usage(&before) {
                return Err("请先登录并回到官网用量页".into());
            }
            let result = read(&site, "document,location", expected).await?;
            if site.url().map_err(err)? != before {
                return Err("网页已切换，请重新读取".into());
            }
            return Ok(result);
        }
        #[cfg(feature = "smoke")]
        "fixture" => {
            let main = app.get_webview_window("main").ok_or("no main window")?;
            return read(&main,"document.getElementById('fixture-usage'),new URL('https://chatgpt.com/settings/usage')",expected).await;
        }
        _ => return Err("无效的网页操作".into()),
    }
    Ok(V::Null)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn usage_navigation() {
        for u in [
            "https://chatgpt.com/settings/usage",
            "https://chatgpt.com/codex/settings/usage/?x=1",
            "https://chatgpt.com/#settings/usage",
        ] {
            assert!(usage(&Url::parse(u).unwrap()));
        }
        for u in [
            "https://auth.openai.com/login",
            "https://chatgpt.com/c/123",
            "https://accounts.google.com/",
        ] {
            let u = Url::parse(u).unwrap();
            assert!(allowed(&u));
            assert!(!usage(&u));
        }
        for u in [
            "http://chatgpt.com/settings/usage",
            "https://chatgpt.com.other.xyz/settings/usage",
            "https://example.org@chatgpt.com/settings/usage",
            "https://chatgpt.com:8443/settings/usage",
            "file:///settings/usage",
            "tauri://localhost",
        ] {
            assert!(!allowed(&Url::parse(u).unwrap()));
        }
    }
}
