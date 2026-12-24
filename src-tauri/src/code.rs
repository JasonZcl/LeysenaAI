use crate::store::{err, id, text, Result};
use rusqlite::{params, Connection};
use serde_json::{json, Value as V};
use std::{
    collections::HashMap,
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri_plugin_dialog::DialogExt;
#[derive(Default)]
pub struct Reviews(pub Mutex<HashMap<String, Review>>);
pub struct Review {
    receipt: String,
    project: String,
    root: PathBuf,
    files: HashMap<String, (String, Option<String>)>,
}
fn linked(m: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if m.file_attributes() & 0x400 != 0 {
            return true;
        }
    }
    m.file_type().is_symlink()
}
fn allowed(path: &str) -> bool {
    let name = path.to_lowercase();
    if name.contains(['\\', ':', '\0'])
        || crate::workspace_tools::protected_settings_path(&name, true)
        || name.split('/').any(|s| {
            s.is_empty()
                || s.starts_with('.')
                || s.ends_with(['.', ' '])
                || matches!(
                    s,
                    "node_modules"
                        | "target"
                        | "vendor"
                        | "build"
                        | "dist"
                        | "out"
                        | "bin"
                        | "obj"
                        | "__pycache__"
                        | "coverage"
                        | "packages"
                        | "credentials"
                        | "secrets"
                )
        })
    {
        return false;
    }
    if [
        "secrets.",
        "credential",
        "password",
        "private_key",
        "token.json",
        "service-account",
    ]
    .iter()
    .any(|p| name.contains(p))
    {
        return false;
    }
    let filename = name.rsplit('/').next().unwrap_or("");
    matches!(filename, "dockerfile" | "makefile")
        || matches!(
            name.rsplit('.').next().unwrap_or(""),
            "rs" | "ts"
                | "tsx"
                | "js"
                | "jsx"
                | "vue"
                | "svelte"
                | "css"
                | "scss"
                | "html"
                | "json"
                | "toml"
                | "xml"
                | "go"
                | "py"
                | "pyi"
                | "swift"
                | "java"
                | "kt"
                | "cs"
                | "csproj"
                | "slnx"
                | "fs"
                | "fsproj"
                | "vb"
                | "vbproj"
                | "props"
                | "targets"
                | "h"
                | "cpp"
                | "c"
                | "hpp"
                | "md"
                | "txt"
                | "yml"
                | "yaml"
                | "sql"
                | "lua"
                | "rb"
                | "php"
                | "sh"
                | "ps1"
                | "mjs"
                | "cjs"
                | "dart"
                | "xaml"
                | "gradle"
        )
}
fn validate(root: &Path, name: &str) -> Result<PathBuf> {
    if !allowed(name) || root.canonicalize().map_err(err)? != root {
        return Err("路径无效或项目已移动".into());
    }
    let mut p = root.to_owned();
    for seg in name.split('/') {
        p.push(seg);
        if linked(&fs::symlink_metadata(&p).map_err(err)?) {
            return Err("不处理链接或连接点".into());
        }
    }
    let m = p.metadata().map_err(err)?;
    let canonical = p.canonicalize().map_err(err)?;
    let relative = canonical
        .strip_prefix(root)
        .map_err(|_| "文件不在项目目录内")?;
    if !m.is_file()
        || m.len() > 96 * 1024
        || !allowed(&relative.to_string_lossy().replace('\\', "/"))
    {
        return Err("只支持 96 KB 内的项目源文件".into());
    }
    crate::workspace_tools::ensure_single_link(&canonical)?;
    Ok(canonical)
}
fn scan(dir: &Path, prefix: &str, paths: &mut Vec<String>, remaining: &mut usize) {
    if prefix.matches('/').count() > 14 {
        return;
    }
    let Ok(entries) = dir.read_dir() else { return };
    for entry in entries.flatten() {
        if *remaining == 0 || paths.len() >= 5000 {
            break;
        }
        *remaining -= 1;
        let sub = entry.file_name().to_string_lossy().into_owned();
        let path = format!("{prefix}{sub}");
        let Ok(m) = fs::symlink_metadata(entry.path()) else {
            continue;
        };
        if linked(&m) {
            continue;
        }
        if m.is_dir() && allowed(&format!("{path}/a.rs")) {
            scan(&entry.path(), &format!("{path}/"), paths, remaining)
        } else if m.is_file() && m.len() <= 96 * 1024 && allowed(&path) {
            paths.push(path)
        }
    }
}
fn write_checked(root: &Path, name: &str, expected: &str, after: &str) -> Result<()> {
    let p = validate(root, name)?;
    if after.len() > 96 * 1024 || after.contains('\0') {
        return Err("新内容超过限制或包含二进制数据".into());
    }
    let mut t = tempfile::NamedTempFile::new_in(p.parent().ok_or("无效路径")?).map_err(err)?;
    t.write_all(after.as_bytes()).map_err(err)?;
    let meta = p.metadata().map_err(err)?;
    if meta.permissions().readonly() {
        return Err("文件只读".into());
    }
    t.as_file()
        .set_permissions(meta.permissions())
        .map_err(err)?;
    t.as_file().sync_all().map_err(err)?;
    if fs::read_to_string(validate(root, name)?).map_err(err)? != expected {
        return Err(format!("{name} 已在外部修改，请重新读取后核对差异"));
    }
    t.persist(p).map_err(err)?;
    Ok(())
}
pub fn handle(app: &tauri::AppHandle, db: &Connection, reviews: &Reviews, a: &V) -> Result<V> {
    let project = text(a, "id");
    let op = text(a, "op");
    if op == "discardReview" {
        reviews.0.lock().map_err(err)?.remove(text(a, "ticket"));
        return Ok(V::Null);
    }
    if op == "bind" {
        let path = if a["clear"] == true {
            String::new()
        } else {
            let Some(p) = app
                .dialog()
                .file()
                .set_title("绑定项目目录，允许读取选中的源文件")
                .blocking_pick_folder()
            else {
                return Ok(V::Null);
            };
            let root = p.into_path().map_err(err)?.canonicalize().map_err(err)?;
            if !root.is_dir() || root.parent().is_none() {
                return Err("请选择具体项目目录".into());
            }
            root.to_string_lossy().into_owned()
        };
        let n=db.execute("INSERT INTO projects(id,root) SELECT id,?2 FROM folders WHERE id=?1 AND kind='project' ON CONFLICT(id) DO UPDATE SET root=excluded.root",params![project,path]).map_err(err)?;
        if n == 0 {
            return Err("请先保存项目".into());
        }
        reviews
            .0
            .lock()
            .map_err(err)?
            .retain(|_, v| v.project != project);
        return Ok(path.into());
    }
    let root = PathBuf::from(
        db.query_row(
            "SELECT root FROM projects WHERE id=? AND root<>''",
            [project],
            |r| r.get::<_, String>(0),
        )
        .map_err(|_| "先在项目中绑定本机目录")?,
    );
    if op == "scan" {
        if root.canonicalize().map_err(err)? != root {
            return Err("项目目录已变更".into());
        }
        let mut paths = vec![];
        scan(&root, "", &mut paths, &mut 35000);
        paths.sort();
        return Ok(json!(paths));
    }
    if op == "source" {
        let selected = a["paths"]
            .as_array()
            .filter(|v| (1..=4).contains(&v.len()))
            .ok_or("每轮选择 1 至 4 个文件")?;
        let mut files = HashMap::new();
        let mut docs = vec![];
        for value in selected {
            let path = value.as_str().ok_or("请输入相对路径")?;
            let body = fs::read_to_string(validate(&root, path)?).map_err(err)?;
            if body.contains('\0') {
                return Err("请选 UTF-8 文本文件".into());
            }
            docs.push(json!({"name":path,"text":body}));
            files.insert(path.to_owned(), (body, None));
        }
        // Inspection never grants a write capability.
        if a["readOnly"] == true {
            return Ok(json!({"ticket":"","reviewId":"","files":docs}));
        }
        let k = id();
        let receipt = id();
        let mut cache = reviews.0.lock().map_err(err)?;
        if cache.len() >= 48 {
            cache.retain(|_,r| db.query_row("SELECT EXISTS(SELECT 1 FROM code_reviews c JOIN messages m ON m.id=c.mid WHERE c.receipt=? AND m.state IN ('running','done'))",[&r.receipt],|row|row.get::<_,bool>(0)).unwrap_or(true));
        }
        if cache.len() >= 48 {
            return Err("本次打开的审阅过多，请重启应用后再试".into());
        }
        cache.insert(
            k.clone(),
            Review {
                receipt: receipt.clone(),
                project: project.into(),
                root,
                files,
            },
        );
        return Ok(json!({"ticket":k,"reviewId":receipt,"files":docs}));
    }
    // The caller holds an immediate transaction until this disk write finishes.
    crate::agent::ensure_idle(db, &root)?;
    let mut cache = reviews.0.lock().map_err(err)?;
    let review = cache
        .get_mut(text(a, "ticket"))
        .filter(|r| r.root == root && r.project == project)
        .ok_or("该次审阅已失效")?;
    check_receipt(
        db,
        a["mid"].as_i64().ok_or("缺少原始回复")?,
        project,
        &review.receipt,
    )?;
    let path = text(a, "path");
    let (before, applied) = review.files.get_mut(path).ok_or("仅能修改本轮所选文件")?;
    if op == "undoFile" {
        write_checked(&root, path, applied.as_ref().ok_or("尚未应用")?, before)?;
        *applied = None
    } else if op == "applyFile" {
        if applied.is_some() {
            return Err("已经写入，请勿重复操作".into());
        }
        let next = a["content"].as_str().ok_or("修改内容为空")?;
        write_checked(&root, path, before, next)?;
        *applied = Some(next.into())
    } else {
        return Err("未知操作".into());
    }
    Ok(V::Null)
}
fn check_receipt(db: &Connection, mid: i64, project: &str, receipt: &str) -> Result<()> {
    let valid=db.query_row("SELECT EXISTS(SELECT 1 FROM code_reviews r JOIN code_context x ON x.mid=r.mid
    JOIN messages m ON m.id=r.mid JOIN chats c ON c.id=m.chat
    WHERE r.mid=?1 AND r.receipt=?2 AND x.project=?3 AND c.folder=?3 AND x.mode IN ('apply','preview') AND m.state='done')",
    params![mid,receipt,project],|r|r.get::<_,bool>(0)).map_err(err)?;
    if !valid {
        return Err("原始审阅已失效，请重新读取并检查文件".into());
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn project_and_build_files_are_selectable_and_writable() {
        let d = tempfile::tempdir().unwrap();
        let root = d.path().canonicalize().unwrap();
        let paths = [
            "App/App.csproj",
            "App/App.slnx",
            "App/main.fs",
            "App/App.fsproj",
            "App/main.vb",
            "App/App.vbproj",
            "App/Directory.Build.props",
            "App/Directory.Build.targets",
            "types/api.pyi",
            "src/AppSettings.tsx",
            "src/AppSettings.jsx",
            "src/AppSettings.vue",
            "src/AppSettings.svelte",
            "scripts/setup.cjs",
            "Dockerfile",
            "build-tools/Makefile",
            "scripts/Dockerfile",
        ];
        for path in paths {
            let file = root.join(path);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(&file, "original").unwrap();
            assert!(allowed(path), "{path}");
        }
        for path in [
            "coverage/main.fs",
            "packages/Package.csproj",
            "secrets/Dockerfile",
            "App/appsettings.json",
            "App/AppSettings.Development.json",
            "App/AppSettings.tsx.json",
            "App/AppSettings.tsx/child.tsx",
            "credentials/AppSettings.tsx",
            ".git/Makefile",
            "App/credentials.props",
        ] {
            let file = root.join(path);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(file, "excluded").unwrap();
            assert!(!allowed(path), "{path}");
        }
        let mut actual = Vec::new();
        scan(&root, "", &mut actual, &mut 35000);
        actual.sort();
        let mut expected = paths.map(String::from).to_vec();
        expected.sort();
        assert_eq!(actual, expected);
        for path in paths {
            write_checked(&root, path, "original", "updated").unwrap();
            assert!(write_checked(&root, path, "original", "conflict").is_err());
            write_checked(&root, path, "updated", "original").unwrap();
        }
    }
    #[test]
    fn review_must_match_completed_reply_and_original_project() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch("PRAGMA foreign_keys=ON").unwrap();
        crate::store::setup(&db).unwrap();
        db.execute_batch(
            "INSERT INTO chats(id,folder) VALUES('c','project');
          INSERT INTO messages(id,chat,user,state) VALUES(1,'c',0,'running');
          INSERT INTO code_context VALUES(1,'project','preview','[]');
          INSERT INTO code_reviews VALUES(1,'first')",
        )
        .unwrap();
        assert!(check_receipt(&db, 1, "project", "first").is_err());
        db.execute_batch("UPDATE messages SET state='done'")
            .unwrap();
        check_receipt(&db, 1, "project", "first").unwrap();
        db.execute_batch("UPDATE chats SET folder='elsewhere'")
            .unwrap();
        assert!(check_receipt(&db, 1, "project", "first").is_err());
        db.execute_batch(
            "DELETE FROM chats; INSERT INTO chats(id,folder) VALUES('c','project');
          INSERT INTO messages(id,chat,user,state) VALUES(1,'c',0,'done');
          INSERT INTO code_context VALUES(1,'project','inspect','[]');
          INSERT INTO code_reviews VALUES(1,'second')",
        )
        .unwrap();
        assert!(check_receipt(&db, 1, "project", "second").is_err());
        db.execute_batch("UPDATE code_context SET mode='apply'")
            .unwrap();
        assert!(check_receipt(&db, 1, "project", "first").is_err());
        check_receipt(&db, 1, "project", "second").unwrap();
    }
    #[test]
    fn bounded_conflict_and_undo() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().canonicalize().unwrap();
        for bad in [
            "../foo.ts",
            "..\\a.rs",
            ".git/a.ts",
            "token.json",
            "secrets.prod.yaml",
            "D:/a.ts",
            "node_modules/a.js",
            "credentials/a.js",
        ] {
            assert!(!allowed(bad))
        }
        fs::write(p.join("a.rs"), "a").unwrap();
        write_checked(&p, "a.rs", "a", "b").unwrap();
        assert!(write_checked(&p, "a.rs", "a", "c").is_err());
        write_checked(&p, "a.rs", "b", "a").unwrap();
        assert_eq!(fs::read_to_string(p.join("a.rs")).unwrap(), "a");
    }
}
