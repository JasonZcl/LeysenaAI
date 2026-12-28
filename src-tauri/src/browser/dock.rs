//! Workspace-owned native children. A task can only attach a parked task tab
//! after an approved open of its exact live URL in the same conversation,
//! or to resume that exact request's still-pending user sign-in.
//! Keep the native views out of app state (a Webview holds its AppHandle).
use super::{browser_proxy, export, scope, BrowserProxy, Scope, Tab, BAD_URL, CLOSED, PREFIX};
use crate::store::{err, Result};
use reqwest::Url;
use serde_json::{json, Value as V};
use std::{
    path::PathBuf,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex,
    },
};
use tauri::{
    webview::{NewWindowResponse, PageLoadEvent, PermissionResponse, WebviewBuilder},
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, Webview, WebviewUrl,
};

const MAX_DOCKED: usize = 24;

#[derive(Clone, PartialEq)]
pub(super) struct Owner {
    pub chat: String,
    pub project: String,
    pub root: PathBuf,
    pub profile: String,
}

pub(super) struct Shared {
    pub revision: AtomicU64,
    pub downloads: export::Gate,
    pub scope: Scope,
    proxy: BrowserProxy,
    // InPrivate storage is shared only by live children of this owner.
    #[cfg(windows)]
    profile: Arc<super::PrivateProfile>,
}

struct Entry {
    key: String,
    owner: Owner,
    mid: i64,
    id: u32,
    running: bool,
    selected: u64,
    requested: Url,
    address: Url,
    title: String,
    loading: bool,
    shared: Arc<Shared>,
}

#[derive(Default)]
struct State {
    version: u64,
    tabs: Vec<Entry>,
}

#[derive(Default)]
pub(crate) struct Dock(Mutex<State>);

fn label(key: &str) -> String {
    format!("{PREFIX}{key}")
}

impl State {
    fn snapshot(&self) -> V {
        let tabs: Vec<_> = self
            .tabs
            .iter()
            .filter(|t| t.selected > 0)
            .map(|t| {
                // Redirects may carry authorization codes in the query or fragment.
                let mut address = t.address.clone();
                address.set_query(None);
                address.set_fragment(None);
                json!({"key":t.key,"chat":t.owner.chat,"mid":t.mid,"tabId":t.id,
                "url":address.as_str(),"loading":t.loading,"desktop":super::design_site(&t.address),
                "title":if super::login_url(&t.address) {""} else {&t.title},
                "selected":t.selected,"running":t.running})
            })
            .collect();
        json!({"version":self.version, "tabs":tabs})
    }
}

pub(crate) fn inventory(app: &AppHandle) -> Result<V> {
    Ok(app.state::<Dock>().0.lock().map_err(err)?.snapshot())
}

// Never call into Tauri while the registry is locked. Navigation callbacks
// can run on the UI thread while a worker is querying a live WebView.
fn change(app: &AppHandle, f: impl FnOnce(&mut State) -> Result<()>) -> Result<()> {
    let event = {
        let dock = app.state::<Dock>();
        let mut state = dock.0.lock().map_err(err)?;
        f(&mut state)?;
        state.version += 1;
        state.snapshot()
    };
    let _ = app.emit_to("main", "agent-browser", event);
    Ok(())
}

fn navigate(view: &Webview, url: &Url, loading: bool) {
    let _ = change(view.app_handle(), |s| {
        let t = s
            .tabs
            .iter_mut()
            .find(|t| label(&t.key) == view.label())
            .ok_or(CLOSED)?;
        if scope(url).as_ref() != Some(&t.shared.scope) {
            return Err(BAD_URL.into());
        }
        if loading && t.address != *url {
            t.title.clear();
        }
        t.address = url.clone();
        t.loading = loading;
        Ok(())
    });
}

fn caption(view: Webview, raw: String) {
    let title = super::tab_title(&raw);
    let _ = change(view.app_handle(), |state| {
        let tab = state
            .tabs
            .iter_mut()
            .find(|t| label(&t.key) == view.label())
            .ok_or(CLOSED)?;
        tab.title = title;
        Ok(())
    });
}

pub(super) fn registered(view: &Webview) -> bool {
    view.app_handle().state::<Dock>().0.lock().is_ok_and(|s| {
        s.tabs
            .iter()
            .any(|t| label(&t.key) == view.label() && t.running)
    })
}

pub(crate) fn lookup(main: &Webview, key: &str) -> Result<Option<Webview>> {
    if key.len() != 32 || !key.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("无效的任务标签".into());
    }
    let app = main.app_handle();
    let exists = app
        .state::<Dock>()
        .0
        .lock()
        .map_err(err)?
        .tabs
        .iter()
        .any(|t| t.key == key);
    Ok(if exists {
        app.get_webview(&label(key))
    } else {
        None
    })
}

fn forget(app: &AppHandle, name: &str) {
    let _ = change(app, |s| {
        s.tabs.retain(|t| label(&t.key) != name);
        Ok(())
    });
}

pub(crate) fn close(view: &Webview) -> Result<()> {
    view.close().map_err(|_| "无法关闭任务标签页")?;
    forget(view.app_handle(), view.label());
    Ok(())
}

pub(crate) fn close_chat(app: &AppHandle, chat: &str) {
    let dock = app.state::<Dock>();
    let Ok(state) = dock.0.lock() else { return };
    let labels = state
        .tabs
        .iter()
        .filter(|t| t.owner.chat == chat)
        .map(|t| label(&t.key))
        .collect::<Vec<_>>();
    drop(state);
    for name in labels {
        if let Some(view) = app.get_webview(&name) {
            let _ = close(&view);
        } else {
            forget(app, &name);
        }
    }
}

pub(super) fn release(view: &Webview) {
    let _ = change(view.app_handle(), |s| {
        let t = s
            .tabs
            .iter_mut()
            .find(|t| label(&t.key) == view.label())
            .ok_or(CLOSED)?;
        t.running = false;
        Ok(())
    });
}

pub(super) fn select(view: &Webview) -> Result<()> {
    let url = view.url().ok().filter(|u| scope(u).is_some());
    change(view.app_handle(), |s| {
        let t = s
            .tabs
            .iter_mut()
            .find(|t| label(&t.key) == view.label())
            .ok_or(CLOSED)?;
        t.selected = s.version + 1;
        if let Some(url) = url.filter(|u| scope(u).as_ref() == Some(&t.shared.scope)) {
            t.address = url;
        }
        Ok(())
    })
}

pub(super) fn park(app: &AppHandle, mid: i64) {
    let _ = change(app, |s| {
        for t in s.tabs.iter_mut().filter(|t| t.mid == mid) {
            t.running = false;
        }
        Ok(())
    });
}

fn same_session(t: &Entry, owner: &Owner, proxy: &BrowserProxy, scope: &Scope) -> bool {
    !t.running && &t.owner == owner && &t.shared.proxy == proxy && &t.shared.scope == scope
}

pub(super) fn open(
    app: &AppHandle,
    owner: &Owner,
    mid: i64,
    id: u32,
    url: Url,
    loaded: Arc<tokio::sync::Notify>,
) -> Result<(Tab, bool)> {
    let allowed = scope(&url).ok_or(BAD_URL)?;
    let proxy = browser_proxy(app)?;
    let dock = app.state::<Dock>();
    let candidates: Vec<_> = dock
        .0
        .lock()
        .map_err(err)?
        .tabs
        .iter()
        .filter(|t| same_session(t, owner, &proxy, &allowed))
        .map(|t| (label(&t.key), t.requested.clone()))
        .collect();
    let mut outstanding = false;
    for (name, requested) in candidates {
        let Some(view) = app.get_webview(&name) else {
            forget(app, &name);
            continue;
        };
        // SPAs can change history without emitting a WebView load event.
        let Ok(live) = view.url() else { continue };
        if !super::same_destination(&url, &requested, None, &live) {
            outstanding |= super::another_login(&url, &requested, &live);
            continue;
        }
        let shared = {
            let mut state = dock.0.lock().map_err(err)?;
            let Some(t) = state.tabs.iter_mut().find(|t| {
                label(&t.key) == name
                    && t.requested == requested
                    && same_session(t, owner, &proxy, &allowed)
            }) else {
                continue;
            };
            t.mid = mid;
            t.id = id;
            t.requested = url.clone();
            t.running = true;
            t.shared.clone()
        };
        // No prior snapshot, element handles or permissions are transferred.
        select(&view)?;
        return Ok((Tab::new(view, shared, url, true), true));
    }
    if outstanding {
        return Err("该站点已有登录页，请先在右侧原标签页完成登录或关闭该标签页。".into());
    }

    #[cfg(windows)]
    let profile = {
        let existing = dock
            .0
            .lock()
            .map_err(err)?
            .tabs
            .iter()
            .find(|t| &t.owner == owner && t.shared.proxy == proxy && t.shared.scope == allowed)
            .map(|t| t.shared.profile.clone());
        if let Some(dir) = existing {
            dir
        } else {
            Arc::new(super::PrivateProfile::new("leysena-browser-")?)
        }
    };
    let shared = Arc::new(Shared {
        revision: AtomicU64::new(0),
        downloads: export::Gate::default(),
        scope: allowed,
        proxy,
        #[cfg(windows)]
        profile,
    });
    let key = uuid::Uuid::new_v4().simple().to_string();
    let name = label(&key);
    let navigation = shared.clone();
    let gate = shared.downloads.clone();
    let builder = WebviewBuilder::new(&name, WebviewUrl::External(url.clone()))
        .incognito(true)
        .focused(false)
        .disable_drag_drop_handler()
        .on_navigation(move |next| {
            if scope(next).as_ref() != Some(&navigation.scope) {
                return false;
            }
            navigation.revision.fetch_add(1, Ordering::SeqCst);
            true
        })
        .on_document_title_changed(caption)
        .on_page_load(move |view, page| {
            let done = matches!(page.event(), PageLoadEvent::Finished);
            if scope(page.url()).is_some() {
                navigate(&view, page.url(), !done);
                if done {
                    loaded.notify_one();
                }
            }
        })
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .on_permission_request(|_, _| PermissionResponse::Deny)
        .on_download(move |_, event| gate.event(event));
    #[cfg(windows)]
    let builder = shared.profile.apply(builder);
    let builder = super::with_proxy(builder, &shared.proxy);
    let window = app.get_window("main").ok_or("主窗口已关闭")?;
    {
        let mut state = dock.0.lock().map_err(err)?;
        if state.tabs.len() >= MAX_DOCKED {
            return Err("任务标签页已满，请关闭暂时不用的网页".into());
        }
        state.tabs.push(Entry {
            key,
            owner: owner.clone(),
            mid,
            id,
            running: true,
            selected: 0,
            requested: url.clone(),
            address: url.clone(),
            title: String::new(),
            loading: true,
            shared: shared.clone(),
        });
    }
    // Start outside the visible client area. The trusted workspace will bind
    // the child to the measured right pane only if its chat is foreground.
    let view = window
        .add_child(
            builder,
            PhysicalPosition::new(-4096, -4096),
            PhysicalSize::new(1150, 810),
        )
        .map_err(|_| {
            forget(app, &name);
            "无法创建右侧浏览器标签页"
        })?;
    if let Err(error) = select(&view) {
        let _ = close(&view);
        return Err(error);
    }
    Ok((Tab::new(view, shared, url, false), false))
}
