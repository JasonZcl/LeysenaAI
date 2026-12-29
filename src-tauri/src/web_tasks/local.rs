//! User-selected design archives and explicit, browser-owned exports. Never accept an input path from the
//! frontend or model, expose its location, or publish a partial import.
use crate::{
    store::{connect, err, text, Result},
    web_artifacts, web_tasks,
    workspace_tools::{ensure_single_link, WorkspaceTools},
    Workspace,
};
use serde_json::{json, Value as V};
use std::time::Duration;
use std::{
    collections::HashMap,
    fs::{self, File},
    io::{self, Read},
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{AppHandle, Emitter, Manager};
#[cfg(not(feature = "smoke"))]
use tauri_plugin_dialog::DialogExt;
use tokio_util::sync::CancellationToken;

const LIMIT: u64 = 100 * 1024 * 1024;
const BAD: &str = "请选择 100 MiB 以内、未加密的原生网页 ZIP 文件";
const CANCELLED: &str = "已停止导入网页";

// In-memory progress only. A late cancel from a previous export must never
// interrupt a new request for the same chat message.
#[derive(Default)]
pub(crate) struct Imports(Mutex<HashMap<i64, Running>>);
pub(crate) fn has_imports(app: &AppHandle) -> Result<bool> {
    Ok(!app.state::<Imports>().0.lock().map_err(err)?.is_empty())
}
// Keep the idle check and the snapshot under one guard. A new export must
// never publish files between the database snapshot and the file copy.
pub(crate) fn while_idle<T>(app: &AppHandle, action: impl FnOnce() -> Result<T>) -> Result<T> {
    let state = app.state::<Imports>();
    let jobs = state.0.lock().map_err(err)?;
    if !jobs.is_empty() {
        return Err("请先等待任务和网页导出结束".into());
    }
    action()
}
struct Running {
    id: String,
    stop: CancellationToken,
    status: String,
}

pub(crate) fn status(app: &AppHandle, mid: i64) -> Result<V> {
    let jobs = app.state::<Imports>();
    let jobs = jobs.0.lock().map_err(err)?;
    Ok(jobs
        .get(&mid)
        .map(|j| json!({"id":j.id,"status":j.status}))
        .unwrap_or_default())
}
pub(crate) fn cancel(app: &AppHandle, mid: i64, id: &str) -> Result<V> {
    let jobs = app.state::<Imports>();
    let jobs = jobs.0.lock().map_err(err)?;
    if let Some(job) = jobs.get(&mid).filter(|job| job.id == id) {
        job.stop.cancel();
    }
    Ok(V::Null)
}

struct Import<'a> {
    app: &'a AppHandle,
    mid: i64,
    stop: CancellationToken,
}
impl<'a> Import<'a> {
    fn start(app: &'a AppHandle, mid: i64, parent: &CancellationToken) -> Result<Self> {
        let stop = parent.child_token();
        let jobs = app.state::<Imports>();
        let mut jobs = jobs.0.lock().map_err(err)?;
        if jobs.contains_key(&mid) {
            return Err("该消息正在导出，请等待完成或先停止".into());
        }
        jobs.insert(
            mid,
            Running {
                id: uuid::Uuid::new_v4().simple().to_string(),
                stop: stop.clone(),
                status: "正在准备导出".into(),
            },
        );
        Ok(Self { app, mid, stop })
    }
    fn notify(&self) {
        let _ = self
            .app
            .emit_to("main", "agent-event", json!({"mid":self.mid}));
    }
    fn update(&self, status: String) {
        #[cfg(feature = "smoke")]
        if self.mid == 0 {
            eprintln!("Stitch: {status}");
        }
        if let Ok(mut jobs) = self.app.state::<Imports>().0.lock() {
            if let Some(job) = jobs.get_mut(&self.mid) {
                job.status = status;
            }
        }
        self.notify();
    }
}
impl Drop for Import<'_> {
    fn drop(&mut self) {
        if let Ok(mut jobs) = self.app.state::<Imports>().0.lock() {
            jobs.remove(&self.mid);
        }
        self.notify();
    }
}

pub(crate) enum Source {
    Zip(PathBuf),
    Stitch(super::stitch::Access),
    Chrome(super::chrome::Project),
}
impl Source {
    pub fn title(&self) -> &'static str {
        match self {
            Self::Chrome(_) => "通过已登录的 Chrome 导出全部 Stitch 页面",
            Self::Zip(_) => "在本机导入网页 ZIP",
            Self::Stitch(_) => "从 Stitch 读取页面并导出",
        }
    }
}
pub(crate) fn choose(app: &AppHandle) -> Result<Option<PathBuf>> {
    pick(app, false)
}

fn pick(app: &AppHandle, preview: bool) -> Result<Option<PathBuf>> {
    #[cfg(feature = "smoke")]
    {
        // Smoke builds have no desktop file picker. Only the fixed, opt-in
        // read-only fixture is reachable through the test application.
        let _ = app;
        if preview {
            if let Some(file) = std::env::var_os("LEYSENA_TEST_PREVIEW_FILE") {
                return Ok(Some(PathBuf::from(file)));
            }
        }
        Ok(std::env::var_os("LEYSENA_TEST_DESIGN_ZIP").map(PathBuf::from))
    }
    #[cfg(not(feature = "smoke"))]
    {
        let picker = app.dialog().file();
        let picker = if preview {
            picker
                .set_title("在右侧预览 · 仅在本机处理")
                .add_filter("本地网页或设计包", &["html", "htm", "zip"])
        } else {
            picker
                .set_title("导入网站导出的 ZIP · 仅在本机处理")
                .add_filter("网页设计包", &["zip"])
        };
        picker
            .blocking_pick_file()
            .map(|f| f.into_path().map_err(|_| BAD.to_owned()))
            .transpose()
    }
}

// A new manual tab can preview a local export without a conversation, a
// model request or a persistent import. Never accept a path from the webview.
pub(crate) fn preview(app: &AppHandle) -> Result<Option<(String, String)>> {
    let Some(path) = pick(app, true)? else {
        return Ok(None);
    };
    if !path.is_absolute() || !fs::symlink_metadata(&path).is_ok_and(|m| m.is_file()) {
        return Err("请选择本地网页或 ZIP 文件".into());
    }
    ensure_single_link(&path).map_err(|_| "不支持链接文件")?;
    let title = path
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or("无效的文件名")?
        .to_owned();
    let html = match path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "html" | "htm" => web_artifacts::viewer::single(&path, &title)?,
        "zip" => {
            let root = tempfile::tempdir().map_err(err)?;
            let (temp, dir) = prepare(&path, root.path(), &CancellationToken::new())?;
            let index = web_artifacts::process(temp.path(), &json!({"op":"index","path":dir}))?;
            web_artifacts::viewer::for_app(app, temp.path(), text(&index, "path"), true)?
        }
        _ => return Err("请选择 HTML 或 ZIP 文件".into()),
    };
    Ok(Some((title, html)))
}

fn prepare(
    input: &Path,
    root: &Path,
    stop: &CancellationToken,
) -> Result<(tempfile::TempDir, String)> {
    if stop.is_cancelled() {
        return Err(CANCELLED.into());
    }
    stage_archive(open_archive(input)?, root, "site-", stop)
}

fn open_archive(input: &Path) -> Result<File> {
    if !input.is_absolute()
        || !input
            .extension()
            .is_some_and(|s| s.eq_ignore_ascii_case("zip"))
    {
        return Err(BAD.into());
    }
    let meta = fs::symlink_metadata(input).map_err(|_| BAD)?;
    if !meta.is_file() || !(1..=LIMIT).contains(&meta.len()) {
        return Err(BAD.into());
    }
    ensure_single_link(input).map_err(|_| BAD)?;
    File::open(input).map_err(|_| BAD.into())
}

fn stage_archive(
    input: File,
    root: &Path,
    prefix: &str,
    stop: &CancellationToken,
) -> Result<(tempfile::TempDir, String)> {
    if stop.is_cancelled() {
        return Err(CANCELLED.into());
    }
    let meta = input.metadata().map_err(|_| BAD)?;
    if !meta.is_file() || !(1..=LIMIT).contains(&meta.len()) {
        return Err(BAD.into());
    }
    WorkspaceTools::new(root)?;
    let temp = tempfile::Builder::new()
        .prefix(prefix)
        .tempdir_in(root)
        .map_err(err)?;
    let mut file = File::create_new(temp.path().join("source.zip")).map_err(err)?;
    let mut source = input.take(meta.len() + 1);
    if io::copy(&mut source, &mut file).map_err(|_| BAD)? != meta.len() {
        return Err(BAD.into());
    }
    drop(file);
    if stop.is_cancelled() {
        return Err(CANCELLED.into());
    }
    let extracted =
        web_artifacts::process(temp.path(), &json!({"op":"extract","path":"source.zip"}))
            .map_err(|e| format!("导入未完成，原文件已保留。{e}"))?;
    if extracted["pageCount"] == 0 {
        return Err("ZIP 中没有 HTML 页面，原文件已保留".into());
    }
    Ok((temp, text(&extracted, "path").to_owned()))
}

pub(crate) async fn process(
    app: &AppHandle,
    mid: i64,
    source: Source,
    step: Option<i64>,
    stop: &CancellationToken,
) -> Result<V> {
    let job = Import::start(app, mid, stop)?;
    let stop = &job.stop;
    let title = source.title();
    let ws = app.state::<Workspace>();
    let host = ws.path.clone();
    let root = web_tasks::delivery_root(&connect(&host)?, mid, true, true)?;
    let (temp, result) = build(app, &job, source, &root).await?;
    // The conversation may have been deleted or resumed while we were
    // downloading. Keep the staging guard and the per-message lock until a
    // receipt is durable. Failed database writes must not leave private files.
    if step.is_none() {
        ensure_idle(&ws, mid)?;
    }
    let mut db = connect(&host)?;
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(err)?;
    if root != web_tasks::delivery_root(&tx, mid, true, false)? {
        return Err("网页任务目录已变化".into());
    }
    publish(tx, temp, mid, step, title, &result, stop)?;
    Ok(result)
}

async fn build(
    app: &AppHandle,
    job: &Import<'_>,
    source: Source,
    root: &Path,
) -> Result<(tempfile::TempDir, V)> {
    let stop = &job.stop;
    let standalone = job.mid == 0;
    let ws = app.state::<Workspace>();
    let dir = root.to_owned();
    let token = stop.clone();
    let from_stitch = matches!(source, Source::Stitch(_));
    let from_chrome = matches!(source, Source::Chrome(_));
    let stage;
    let source = match source {
        Source::Zip(path) => open_archive(&path)?,
        Source::Chrome(project) => {
            job.update("正在连接 Chrome".into());
            let folder = if standalone {
                dir.clone()
            } else {
                super::chrome::folder::current(app)?
            };
            super::chrome::download(project, folder, stop, |status| job.update(status)).await?
        }
        Source::Stitch(access) => {
            job.update("正在连接 Stitch 并读取页面清单".into());
            stage = tempfile::Builder::new()
                .prefix("leysena-stitch-")
                .tempdir_in(root)
                .map_err(err)?;
            let dest = stage.path().join("screens.zip");
            tokio::time::timeout(
                Duration::from_secs(300),
                super::stitch::archive(&ws, access, &dest, stop, |current, total| {
                    job.update(format!(
                        "正在读取 Stitch 页面和参考图 · {current} / {total}"
                    ))
                }),
            )
            .await
            .map_err(|_| "Stitch 导出超时，未保存不完整的包")??;
            File::open(dest).map_err(err)?
        }
    };
    job.update("正在本机检查并解压 ZIP".into());
    let (temp, pages) = tauri::async_runtime::spawn_blocking(move || {
        let prefix = if standalone {
            format!(
                "LeysenaAI-Stitch-{}-",
                chrono::Local::now().format("%Y%m%d-%H%M%S")
            )
        } else {
            "site-".to_owned()
        };
        stage_archive(source, &dir, &prefix, &token)
    })
    .await
    .map_err(err)??;
    let perform = |op: &str| json!({"tool":"artifacts","op":op,"path":pages});
    job.update("正在隔离环境中加载并验证页面".into());
    let verified = web_tasks::process(app, temp.path(), &perform("verify"), stop).await?;
    if stop.is_cancelled() {
        return Err(CANCELLED.into());
    }
    job.update("正在生成页面目录并打包源码".into());
    let index = web_tasks::process(app, temp.path(), &perform("index"), stop).await?;
    if stop.is_cancelled() {
        return Err(CANCELLED.into());
    }
    let zip = web_tasks::process(app, temp.path(), &perform("zip"), stop).await?;
    if stop.is_cancelled() {
        return Err(CANCELLED.into());
    }
    let name = temp
        .path()
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or("导入目录不可用")?;
    // Persist only a count and generated relative paths. Do not store page
    // content, account data, user filenames or the source's absolute path.
    let result = json!({
        "localImport":true,"fromStitch":from_stitch || from_chrome, "fromChrome":from_chrome, "ok":verified["ok"],
        "source":format!("{name}/source.zip"),
        "gallery":format!("{name}/{}",text(&index,"path")),
        "bundle":format!("{name}/{}",text(&zip,"path")),
        "pageCount":verified["pageCount"],
        "loaded":verified["browser"]["loaded"].as_u64().unwrap_or_default(),
        "externalResources":verified["externalResources"]
    });
    Ok((temp, result))
}

// Standalone exports reserve mid=0; SQL message IDs are strictly positive.
// Keep a short list of opaque receipts so neither the webview nor a model
// can choose an arbitrary folder or reader path.
#[derive(Default)]
pub(crate) struct QuickResults(Mutex<std::collections::VecDeque<(String, PathBuf, String)>>);

pub(crate) fn quick_result(app: &AppHandle, receipt: &str) -> Result<(PathBuf, String)> {
    let results = app.state::<QuickResults>();
    let data = results.0.lock().map_err(err)?;
    let (_, root, path) = data
        .iter()
        .find(|(id, _, _)| id == receipt)
        .ok_or("该次预览已结束，文件仍在系统下载目录中")?;
    WorkspaceTools::new(root)?;
    if root.canonicalize().map_err(err)? != *root {
        return Err("导出目录已变化".into());
    }
    Ok((root.clone(), path.clone()))
}

pub(crate) async fn quick(app: &AppHandle, a: &V) -> Result<V> {
    if !a.as_object().is_some_and(|args| {
        args.keys()
            .all(|k| matches!(k.as_str(), "op" | "projectId"))
    }) {
        return Err("快捷导出仅接受 Stitch 项目编号".into());
    }
    let project = super::chrome::Project::new(text(a, "projectId"))?;
    let job = Import::start(app, 0, &CancellationToken::new())?;
    let root = super::chrome::folder::current(app)?;
    let (temp, result) = build(app, &job, Source::Chrome(project), &root).await?;
    let folder = temp.path().canonicalize().map_err(err)?;
    if folder.parent() != Some(root.as_path()) {
        return Err("下载目录已变化".into());
    }
    let name = folder
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or("无效的文件夹名称")?;
    let gallery = text(&result, "gallery")
        .strip_prefix(&format!("{name}/"))
        .ok_or("页面目录无效")?
        .to_owned();
    let viewer = folder.clone();
    let index = gallery.clone();
    job.update("正在生成单文件离线总览".into());
    let profiles = web_artifacts::viewer::layouts(app);
    let edition = tauri::async_runtime::spawn_blocking(move || {
        web_artifacts::viewer::publish(&viewer, &index, &profiles, None, &viewer)
    })
    .await
    .map_err(err)?;
    // An oversized viewer must not discard a successful Chrome download.
    let offline = edition.is_ok();
    let edition = edition.unwrap_or_default();
    let receipt = uuid::Uuid::new_v4().simple().to_string();
    let results = app.state::<QuickResults>();
    let mut data = results.0.lock().map_err(err)?;
    if job.stop.is_cancelled() {
        return Err(CANCELLED.into());
    }
    let _ = temp.keep();
    data.push_front((receipt.clone(), folder.clone(), gallery));
    data.truncate(32);
    Ok(
        json!({"receipt":receipt,"folder":name,"offline":offline,"edition":edition,
        "pageCount":result["pageCount"],"loaded":result["loaded"],"ok":result["ok"]}),
    )
}

#[cfg(not(feature = "smoke"))]
pub(crate) fn apply_layout(app: &AppHandle, receipt: &str) -> Result<V> {
    let (root, index) = quick_result(app, receipt)?;
    let Some(file) = app
        .dialog()
        .file()
        .set_title("选择带有原始位置的离线画布 HTML")
        .add_filter("离线画布", &["html"])
        .blocking_pick_file()
    else {
        return Ok(V::Null);
    };
    let path = file.into_path().map_err(err)?;
    let profiles = web_artifacts::viewer::layouts(app);
    let edition = web_artifacts::viewer::publish(&root, &index, &profiles, Some(&path), &root)?;
    // A fresh handle prevents an already displayed automatic layout from
    // being mistaken for the newly matched one.
    let receipt = uuid::Uuid::new_v4().simple().to_string();
    let cache = app.state::<QuickResults>();
    let mut list = cache.0.lock().map_err(err)?;
    list.push_front((receipt.clone(), root, index));
    list.truncate(32);
    Ok(json!({"edition":edition,"receipt":receipt}))
}

pub(crate) fn chrome_source(db: &rusqlite::Connection, mid: i64, a: &V) -> Result<Source> {
    if a.get("stitchKey").is_some() || a["importZip"] == true || a.get("path").is_some() {
        return Err("Chrome 导出不能同时使用密钥或本地文件".into());
    }
    let id = super::stitch::bound_project(db, mid, a)?;
    Ok(Source::Chrome(super::chrome::Project::new(&id)?))
}

fn publish(
    tx: rusqlite::Transaction<'_>,
    temp: tempfile::TempDir,
    mid: i64,
    step: Option<i64>,
    title: &str,
    output: &V,
    stop: &CancellationToken,
) -> Result<()> {
    let count = if let Some(id) = step {
        tx.execute(
            "UPDATE agent_steps SET state='done',output=? WHERE mid=? AND id=?
             AND tool='artifacts' AND state='running'",
            rusqlite::params![output.to_string(), mid, id],
        )
    } else {
        tx.execute(
            "INSERT INTO agent_steps(mid,seq,title,tool,state,input,output,changes)
             SELECT ?1,COALESCE(MAX(seq),0)+1,?4,'artifacts','done',?2,?3,'[]'
             FROM agent_steps WHERE mid=?1",
            rusqlite::params![
                mid,
                json!({"op":"import"}).to_string(),
                output.to_string(),
                title
            ],
        )
    }
    .map_err(err)?;
    if count != 1 {
        return Err("网页任务已结束，未保存本次导出".into());
    }
    if stop.is_cancelled() {
        return Err(CANCELLED.into());
    }
    tx.commit().map_err(err)?;
    let _ = temp.keep();
    Ok(())
}

fn ensure_idle(ws: &Workspace, mid: i64) -> Result<()> {
    if ws
        .active
        .lock()
        .map_err(err)?
        .values()
        .any(|r| r.mid == mid)
    {
        return Err("请先完成或停止当前任务".into());
    }
    Ok(())
}

pub(crate) fn message(output: &V) -> String {
    let count = output["pageCount"].as_u64().unwrap_or_default();
    let loaded = output["loaded"].as_u64().unwrap_or_default();
    let scope = if output["ok"] == true {
        "全部通过静态检查"
    } else {
        "有页面未完成静态检查，请核对源码包"
    };
    let action = if output["fromChrome"] == true {
        "已通过 Chrome 从 Stitch 全选导出"
    } else if output["fromStitch"] == true {
        "已从 Stitch 获取"
    } else {
        "已从你选择的 ZIP 导入"
    };
    format!("{action} {count} 个 HTML 页面，隔离浏览器加载了 {loaded} 页。{scope}。可在下方预览或另存文件。未执行网页脚本或加载外部资源。")
}

// A finished web turn can be recovered without running the model again.
// Append a clearly labelled local operation, leaving prior receipts intact.
pub(crate) async fn recover(app: &AppHandle, mid: i64, a: &V) -> Result<V> {
    let ws = app.state::<Workspace>();
    let check = || -> Result<()> {
        let db = connect(&ws.path)?;
        web_tasks::bound(&db, mid)?.ok_or("网页任务已移除")?;
        ensure_idle(&ws, mid)
    };
    check()?;
    let input = if a["op"] == "exportStitchChrome" {
        chrome_source(&connect(&ws.path)?, mid, a)?
    } else if a["op"] == "exportStitch" {
        Source::Stitch(super::stitch::access(&connect(&ws.path)?, mid, a)?)
    } else {
        let picker = app.clone();
        let Some(path) = tauri::async_runtime::spawn_blocking(move || choose(&picker))
            .await
            .map_err(err)??
        else {
            return Ok(V::Null);
        };
        Source::Zip(path)
    };
    check()?;
    process(app, mid, input, None, &CancellationToken::new()).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use zip::{write::SimpleFileOptions, ZipWriter};

    #[test]
    fn cancelled_failed_or_stale_imports_do_not_leave_files_or_receipts() {
        let root = tempfile::tempdir().unwrap();
        let mut db = rusqlite::Connection::open_in_memory().unwrap();
        db.execute_batch(
            "CREATE TABLE agent_steps(id INTEGER PRIMARY KEY, mid,seq,title,tool,state,input,output,changes);
             INSERT INTO agent_steps(id,mid,seq,tool,state) VALUES(4,7,1,'artifacts','running');"
        ).unwrap();
        for (step, cancel, fail) in [
            (None, true, false),
            (Some(4), true, false),
            (Some(5), false, false),
            (None, false, true),
        ] {
            let temp = tempfile::tempdir_in(root.path()).unwrap();
            fs::write(temp.path().join("source.zip"), b"private sample").unwrap();
            let token = CancellationToken::new();
            if cancel {
                token.cancel();
            }
            if fail {
                db.execute_batch("CREATE TRIGGER fail_write BEFORE INSERT ON agent_steps BEGIN SELECT RAISE(ABORT,'failed'); END;").unwrap();
            }
            assert!(publish(
                db.transaction().unwrap(),
                temp,
                7,
                step,
                "test",
                &V::Null,
                &token
            )
            .is_err());
            assert_eq!(fs::read_dir(root.path()).unwrap().count(), 0);
            let state: (i64, String) = db
                .query_row("SELECT COUNT(*), MIN(state) FROM agent_steps", [], |row| {
                    Ok((row.get(0)?, row.get(1)?))
                })
                .unwrap();
            assert_eq!(state, (1, "running".into()));
        }
    }

    #[test]
    fn imports_use_an_isolated_copy_and_remove_rejected_staging_files() {
        let input = tempfile::tempdir().unwrap();
        let target = tempfile::tempdir().unwrap();
        let path = input.path().join("example.ZIP");
        let token = CancellationToken::new();
        for name in ["../traversal.html", "text.txt", "page.html"] {
            let mut zip = ZipWriter::new(File::create(&path).unwrap());
            zip.start_file(name, SimpleFileOptions::default()).unwrap();
            zip.write_all(b"<!doctype html><title>Offline</title><p>Page</p>")
                .unwrap();
            zip.finish().unwrap();
            let original = fs::read(&path).unwrap();
            let result = prepare(&path, target.path(), &token);
            assert_eq!(result.is_ok(), name == "page.html");
            drop(result);
            assert_eq!(fs::read(&path).unwrap(), original);
            assert_eq!(fs::read_dir(target.path()).unwrap().count(), 0);
        }
        token.cancel();
        assert!(prepare(&path, target.path(), &token).is_err());
    }
}
