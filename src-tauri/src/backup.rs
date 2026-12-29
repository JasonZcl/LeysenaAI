//! An app-level lock protects all generations, including a pending switch.
//! No frontend, model or backup file gets to choose the destination directory.
mod archive;
#[cfg(test)]
mod tests;
use crate::{
    store::{self, err, text, Result},
    Workspace,
};
use serde_json::{json, Value as V};
use std::{
    fs::{self, File},
    io::Write,
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::DialogExt;

const STATE: &str = "workspace-selection.json";
const ORIGINAL: &str = "original";
const INVALID: &str = "工作区索引无效，原数据仍保留在本机";
pub struct Workspaces {
    base: PathBuf,
    current: String,
    busy: Mutex<()>,
}
fn root(base: &Path, id: &str) -> Result<PathBuf> {
    if id == ORIGINAL {
        return Ok(base.to_owned());
    }
    if uuid::Uuid::parse_str(id).map_err(|_| INVALID)?.to_string() != id {
        return Err(INVALID.into());
    }
    let dir = base.join(format!("workspace-{id}"));
    if dir
        .symlink_metadata()
        .map_err(err)
        .map(|m| !m.is_dir() || crate::workspace_tools::linked(&m))?
    {
        return Err(INVALID.into());
    }
    Ok(dir)
}
fn read_index(base: &Path) -> Result<Vec<String>> {
    let path = base.join(STATE);
    if !path.try_exists().map_err(err)? {
        return Ok(vec![ORIGINAL.into()]);
    }
    let meta = path.symlink_metadata().map_err(err)?;
    if meta.len() > 1024 * 1024 || !meta.is_file() || crate::workspace_tools::linked(&meta) {
        return Err(INVALID.into());
    }
    let entries: Vec<String> =
        serde_json::from_slice(&fs::read(path).map_err(err)?).map_err(|_| INVALID)?;
    if entries.is_empty() || !entries.iter().any(|id| id == ORIGINAL) {
        return Err(INVALID.into());
    }
    Ok(entries)
}
impl Workspaces {
    // A known copy must already contain an app database. Never let SQLite
    // create an empty replacement if files went missing between restarts.
    fn check_db(path: &Path) -> Result<()> {
        let meta = path.symlink_metadata().map_err(|_| INVALID)?;
        if !meta.is_file() || meta.len() == 0 || crate::workspace_tools::linked(&meta) {
            return Err(INVALID.into());
        }
        crate::workspace_tools::ensure_single_link_file(&File::open(path).map_err(err)?)?;
        let db = rusqlite::Connection::open_with_flags(
            path,
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NOFOLLOW,
        )
        .map_err(|_| INVALID)?;
        db.prepare("SELECT id FROM chats LIMIT 0")
            .map_err(|_| INVALID)?;
        Ok(())
    }
    pub fn load(base: PathBuf) -> Result<(Self, PathBuf)> {
        let current = read_index(&base)?.remove(0);
        let path = root(&base, &current)?.join("workspace.sqlite3");
        if current != ORIGINAL || base.join(STATE).try_exists().map_err(err)? {
            Self::check_db(&path)?;
        }
        Ok((
            Self {
                base,
                current,
                busy: Mutex::new(()),
            },
            path,
        ))
    }
    pub fn credentials(&self) {
        if self.current != ORIGINAL {
            let _ = crate::model::CREDENTIAL_SCOPE
                .set(format!("com.leysenaai.desktop2.{}", self.current));
        }
    }
    fn status(&self) -> Result<V> {
        let ids = read_index(&self.base)?;
        let items = ids.iter().filter_map(|id| {
            let path = root(&self.base,id).ok()?.join("workspace.sqlite3");
            let time = path.metadata().ok()?.modified().ok()?
                .duration_since(std::time::UNIX_EPOCH).ok()?.as_millis() as u64;
            Some(json!({
                "id":id, "modified":time, "active":self.current==*id, "next":ids.first()==Some(id)
            }))
        }).collect::<Vec<_>>();
        Ok(json!({"items":items,"pending":ids[0]!=self.current}))
    }
    fn activate(&self, id: &str, new: bool) -> Result<()> {
        let mut ids = read_index(&self.base)?;
        if !new && !ids.iter().any(|v| v == id) {
            return Err(INVALID.into());
        }
        let db = root(&self.base, id)?.join("workspace.sqlite3");
        Self::check_db(&db)?;
        ids.retain(|other| other != id);
        ids.insert(0, id.into());
        let mut index = tempfile::NamedTempFile::new_in(&self.base).map_err(err)?;
        index
            .write_all(&serde_json::to_vec(&ids).map_err(err)?)
            .map_err(err)?;
        index.as_file().sync_all().map_err(err)?;
        index.persist(self.base.join(STATE)).map_err(err)?;
        Ok(())
    }
    fn restore(&self, src: File) -> Result<V> {
        let id = store::id();
        let staging = tempfile::Builder::new()
            .prefix("restore-")
            .tempdir_in(&self.base)
            .map_err(err)?;
        let result = archive::unpack(src, staging.path())?;
        let dest = self.base.join(format!("workspace-{id}"));
        // Directory names include the final workspace ID in web task bindings.
        // Resolve those against the final location before publishing the pointer.
        fs::rename(staging.path(), &dest).map_err(err)?;
        let finalize = || -> Result<()> {
            let db = store::connect(&dest.join("workspace.sqlite3"))?;
            archive::rebind_web(&db)?;
            drop(db);
            self.activate(&id, true)
        };
        if let Err(error) = finalize() {
            // Only our just-created temporary directory can be rolled back.
            let _ = fs::rename(&dest, staging.path());
            return Err(error);
        }
        Ok(result)
    }
}
// Keep the app lock while presenting a failed startup. No credential scope,
// agents, background cleanup or scheduler may start until a DB opens normally.
pub struct StartupFailure {
    base: PathBuf,
    _lock: File,
}
impl StartupFailure {
    pub fn new(base: PathBuf, lock: File) -> Self {
        Self { base, _lock: lock }
    }
    pub fn can_return(&self) -> bool {
        read_index(&self.base).is_ok_and(|ids| ids[0] != ORIGINAL)
            && Workspaces::check_db(&self.base.join("workspace.sqlite3")).is_ok()
    }
    pub fn return_to_original(&self, confirmed: bool) -> Result<()> {
        if !confirmed || !self.can_return() {
            return Err(INVALID.into());
        }
        // Reuse the regular atomic switch. Retain every copy in the index.
        Workspaces {
            base: self.base.clone(),
            current: ORIGINAL.to_owned(),
            busy: Mutex::new(()),
        }
        .activate(ORIGINAL, false)
    }
}

pub fn handle(app: &AppHandle, a: &V) -> Result<V> {
    let state = app.state::<Workspaces>();
    let op = text(a, "op");
    if op == "workspaceCopies" {
        return state.status();
    }
    let _guard = state
        .busy
        .try_lock()
        .map_err(|_| "正在处理工作区，请稍后再试")?;
    let ws = app.state::<Workspace>();
    let ready = || -> Result<()> {
        if !ws.active.lock().map_err(err)?.is_empty() || crate::web_tasks::local::has_imports(app)?
        {
            return Err("请先等待任务和网页导出结束".into());
        }
        Ok(())
    };
    ready()?;
    if op == "switchWorkspace" {
        if a["confirmed"] != true {
            return Err("请先确认切换工作区".into());
        }
        state.activate(text(a, "id"), false)?;
        return state.status();
    }
    if op == "restartWorkspace" && a["confirmed"] == true && state.status()?["pending"] == true {
        #[cfg(not(feature = "smoke"))]
        app.request_restart();
        return Ok(V::Null);
    }
    if state.status()?["pending"] == true {
        return Err("请先重启应用或取消待生效的切换".into());
    }
    let picker = app.dialog().file().add_filter("LeysenaAI", &["leysena"]);
    match op {
        "backupWorkspace" => {
            let name = format!(
                "LeysenaAI-{}.leysena",
                chrono::Local::now().format("%Y%m%d-%H%M%S")
            );
            let Some(file) = picker.set_file_name(name).blocking_save_file() else {
                return Ok(V::Null);
            };
            let output = file.into_path().map_err(err)?;
            // Hold neither lock while the native picker is open. After the
            // user returns, exclude new runs and new imports until publication.
            let runs = ws.active.lock().map_err(err)?;
            if !runs.is_empty() {
                return Err("请先等待任务和网页导出结束".into());
            }
            crate::web_tasks::local::while_idle(app, || {
                archive::save(&ws.path, &output, &state.base)
            })
        }
        "restoreWorkspace" if a["confirmed"] == true => {
            let Some(file) = picker.blocking_pick_file() else {
                return Ok(V::Null);
            };
            let path = file.into_path().map_err(err)?;
            if !path
                .extension()
                .is_some_and(|x| x.eq_ignore_ascii_case("leysena"))
            {
                return Err("请选择 .leysena 备份".into());
            }
            ready()?;
            state.restore(File::open(path).map_err(err)?)
        }
        _ => Err("请先确认工作区操作".into()),
    }
}
