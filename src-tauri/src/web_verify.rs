//! Render exported markup in a separate, non-privileged WebView. Static layout
//! is checked with active content and network subresources disabled.
use crate::{store::Result, web_artifacts};
use serde_json::{json, Value as V};
use std::{path::Path, sync::Mutex, time::Duration};
use tauri::{
    webview::WebviewBuilder, AppHandle, Manager, PhysicalPosition, PhysicalSize, Webview,
    WebviewUrl,
};
use tokio_util::sync::CancellationToken;

struct Preview(Webview);
impl Drop for Preview {
    fn drop(&mut self) {
        let _ = self.0.close();
    }
}

async fn evaluate(window: &Webview, script: String) -> Result<V> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let tx = Mutex::new(Some(tx));
    window
        .eval_with_callback(script, move |raw| {
            if let Some(send) = tx.lock().ok().and_then(|mut t| t.take()) {
                let _ = send.send(raw);
            }
        })
        .map_err(|_| "无法启动页面检查")?;
    let raw = rx.await.map_err(|_| "页面检查已中断")?;
    serde_json::from_str(&raw).map_err(|_| "无法读取页面检查结果".into())
}

async fn render(view: &Webview, html: &str) -> Result<bool> {
    // Assign as a serialized string, never interpolate input as JavaScript.
    let document = format!(
        r#"<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-src 'none'">{html}"#
    );
    let script = format!(
        r#"(()=>{{
      if (!document.body) return false;
      const frame = document.createElement('iframe');
      frame.width = "1200"; frame.height = "800";
      frame.setAttribute('sandbox','allow-same-origin');
      frame.referrerPolicy = "no-referrer";
      frame.srcdoc = {};
      document.body.replaceChildren(frame);
      return true;
    }})()"#,
        json!(document)
    );
    if evaluate(view, script).await? != true {
        return Err("验证区域尚未就绪".into());
    }
    loop {
        tokio::time::sleep(Duration::from_millis(30)).await;
        let state = evaluate(
            view,
            r#"(()=>{
          const doc = document.querySelector('iframe')?.contentDocument;
          if (!doc || doc.URL !== "about:srcdoc" || doc.readyState !== "complete") return null;
          return !!(doc.body?.innerText?.trim() || doc.body?.querySelector('img,svg,canvas,video'));
        })()"#
                .into(),
        )
        .await?;
        if let Some(ok) = state.as_bool() {
            return Ok(ok);
        }
    }
}

pub async fn check(
    app: &AppHandle,
    root: &Path,
    pages: &[String],
    stop: &CancellationToken,
) -> Result<V> {
    let blank = tauri::Url::parse("about:blank").unwrap();
    // Wry queues JavaScript before the first document commits, dropping
    // evaluation callbacks. Wait once before inspecting any exported pages.
    let loaded = std::sync::Arc::new(tokio::sync::Notify::new());
    let ready = loaded.clone();
    let builder = WebviewBuilder::new(
        format!("web-check-{}", crate::store::id()),
        WebviewUrl::External(blank.clone()),
    )
    .focused(false)
    .incognito(true)
    .disable_drag_drop_handler()
    .on_page_load(move |_, page| {
        if matches!(page.event(), tauri::webview::PageLoadEvent::Finished) {
            ready.notify_one();
        }
    })
    .on_navigation(|url| matches!(url.as_str(), "about:blank" | "about:srcdoc"))
    .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
    .on_download(|_, _| false)
    .on_permission_request(|_, _| tauri::webview::PermissionResponse::Deny);
    #[cfg(windows)]
    let profile = crate::browser::PrivateProfile::new("leysena-verify-")?;
    #[cfg(windows)]
    let builder = profile.apply(builder);
    let view = Preview(
        app.get_window("main")
            .ok_or("主窗口已关闭")?
            .add_child(
                builder,
                PhysicalPosition::new(-4096, -4096),
                PhysicalSize::new(1200, 800),
            )
            .map_err(|_| "无法创建隔离的页面验证区域")?,
    );
    view.0.hide().map_err(crate::store::err)?;
    // Tauri skips initial navigation for about:blank. Explicitly commit the
    // same local blank document without enabling IPC or remote navigation.
    view.0
        .navigate(blank)
        .map_err(|_| "无法初始化页面验证区域")?;
    tokio::select! {
        biased;
        _ = stop.cancelled() => return Err("已停止页面验证".into()),
        _ = loaded.notified() => (),
        _ = tokio::time::sleep(Duration::from_secs(4)) => return Err("页面验证区域加载超时".into()),
    }
    let mut loaded = 0usize;
    let mut failed = vec![];
    let mut bytes = 0u64;
    let start = std::time::Instant::now();
    for name in pages.iter().take(64) {
        if stop.is_cancelled() {
            return Err("已停止页面验证".into());
        }
        if start.elapsed() > Duration::from_secs(45) {
            break;
        }
        let file = web_artifacts::output_path(root, name)?;
        let size = file.metadata().map_err(crate::store::err)?.len();
        if size > 4 * 1024 * 1024 || bytes + size > 64 * 1024 * 1024 {
            failed.push(name);
            continue;
        }
        bytes += size;
        let Ok(html) = std::fs::read_to_string(file) else {
            failed.push(name);
            continue;
        };
        let result = tokio::select! {
            _=stop.cancelled()=>return Err("已停止页面验证".into()),
            outcome=tokio::time::timeout(Duration::from_secs(4),render(&view.0,&html))=>outcome
        };
        if matches!(result, Ok(Ok(true))) {
            loaded += 1;
        } else {
            failed.push(name);
        }
    }
    Ok(
        json!({"ok": loaded>0 && loaded==pages.len(), "total":pages.len(), "loaded":loaded,
        "failedOrBlank":failed,"unchecked":pages.len()-loaded-failed.len(),
        "scope":"隔离浏览器检查静态正文，禁用脚本和外部资源，未验证交互"}),
    )
}
