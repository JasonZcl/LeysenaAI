use crate::{
    browser::{browser_proxy, with_proxy},
    browser_pane,
    store::{err, text, Result},
};
use reqwest::Url;
use serde_json::{json, Value as V};
use std::{sync::Mutex, time::Duration};
use tauri::{
    webview::{NewWindowResponse, PermissionResponse, WebviewBuilder},
    AppHandle, Manager, Webview, WebviewUrl,
};

const SITE: &str = "usage-site";
#[cfg(not(feature = "smoke"))]
const URL: &str = "https://chatgpt.com/settings/usage";
#[cfg(feature = "smoke")]
const URL: &str = "about:blank";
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
    if let Some(site) = app.get_webview(SITE) {
        site.close().map_err(err)?;
    }
    Ok(())
}

// The account reader has its own profile and allow-list. A model can neither
// attach it as a task tab nor trigger the explicit, single-use quota read.
fn open(main: &Webview, a: &V) -> Result<()> {
    let app = main.app_handle();
    let rect = browser_pane::bounds(main, a)?;
    if let Some(site) = app.get_webview(SITE) {
        site.set_bounds(rect).map_err(err)?;
        return site.show().map_err(err);
    }
    let url = Url::parse(URL).map_err(err)?;
    #[cfg(windows)]
    let profile = crate::browser::PrivateProfile::new("leysena-usage-")?;
    let builder = WebviewBuilder::new(SITE, WebviewUrl::External(url))
        .incognito(true)
        .focused(false)
        .disable_drag_drop_handler();
    #[cfg(windows)]
    let builder = profile.apply(builder);
    let builder = builder
        .on_navigation(move |next| {
            #[cfg(windows)]
            let _keep_alive = &profile;
            allowed(next) || (cfg!(feature = "smoke") && next.as_str() == "about:blank")
        })
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .on_permission_request(|_, _| PermissionResponse::Deny)
        .on_download(|_, _| false);
    let builder = with_proxy(builder, &browser_proxy(app)?);
    main.window()
        .add_child(builder, rect.position, rect.size)
        .map_err(|_| "无法在设置中打开官网，可在系统浏览器查看后粘贴额度文字")?;
    Ok(())
}
// Execute once, only after an explicit click. No persistent scripts or page listeners.
async fn read(site: &Webview, context: &str, expected: &str) -> Result<V> {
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
pub async fn handle(main: &Webview, a: &V) -> Result<V> {
    let app = main.app_handle();
    let expected = text(a, "email");
    match text(a, "mode") {
        "close" => close(app)?,
        "open" => {
            let main = main.clone();
            let args = a.clone();
            tauri::async_runtime::spawn_blocking(move || open(&main, &args))
                .await
                .map_err(err)??;
        }
        "hide" => {
            if let Some(site) = app.get_webview(SITE) {
                site.hide().map_err(err)?;
            }
        }
        "back" => app
            .get_webview(SITE)
            .ok_or("请先打开官网用量页")?
            .navigate(Url::parse(URL).map_err(err)?)
            .map_err(err)?,
        "read" => {
            let site = app.get_webview(SITE).ok_or("请先打开官网用量页")?;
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
            return read(main,"document.getElementById('fixture-usage'),new URL('https://chatgpt.com/settings/usage')",expected).await;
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
