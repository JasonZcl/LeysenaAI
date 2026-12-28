//! Chat-scoped web exports. The model and the frontend never choose the root.
pub(crate) mod chrome;
pub(crate) mod local;
pub(crate) mod stitch;
use crate::{
    store::{err, text, Result},
    web_artifacts, workspace_tools,
};
use rusqlite::{Connection, OptionalExtension};
use serde_json::{json, Value as V};
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
};
use tauri::AppHandle;
use tauri_plugin_dialog::DialogExt;

pub fn root(
    db: &Connection,
    chat: &str,
    folder: &str,
    profile: &str,
    create: bool,
) -> Result<PathBuf> {
    let file = Path::new(db.path().ok_or("会话数据库未就绪")?);
    let base = file
        .parent()
        .ok_or("工作目录不可用")?
        .canonicalize()
        .map_err(err)?;
    let hash = Sha256::digest(json!([chat, folder, profile]).to_string());
    directory(
        base,
        "WebExports",
        hash.iter().map(|b| format!("{b:02x}")).collect(),
        create,
    )
}

fn directory(mut dir: PathBuf, namespace: &str, key: String, create: bool) -> Result<PathBuf> {
    for name in [namespace.to_owned(), key] {
        dir.push(name);
        if create && !dir.exists() {
            fs::create_dir(&dir).map_err(err)?;
        }
        workspace_tools::WorkspaceTools::new(&dir)?;
        if dir.canonicalize().map_err(err)? != dir {
            return Err("导出目录已变化".into());
        }
    }
    Ok(dir)
}

// An archive selected from the user's computer belongs to the user. Keep it
// outside the read/write root available to present and future model calls.
pub(crate) fn delivery_root(
    db: &Connection,
    mid: i64,
    local: bool,
    create: bool,
) -> Result<PathBuf> {
    let root = bound(db, mid)?.ok_or("网页任务已移除")?;
    if !local {
        return Ok(root);
    }
    let base = root
        .parent()
        .and_then(Path::parent)
        .ok_or("工作目录不可用")?;
    let id = Sha256::digest(json!([root.file_name().and_then(|s| s.to_str()), mid]).to_string());
    directory(
        base.to_owned(),
        "WebImports",
        id.iter().map(|b| format!("{b:02x}")).collect(),
        create,
    )
}

pub fn bound(db: &Connection, mid: i64) -> Result<Option<PathBuf>> {
    let row = db.query_row(
        "SELECT m.chat,r.project,e.profile,r.root FROM agent_runs r JOIN messages m ON m.id=r.mid
         JOIN extras e ON e.mid=r.mid WHERE r.mid=?1 AND r.mode='web'",
        [mid], |r| Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?,r.get::<_,String>(3)?)),
    ).optional().map_err(err)?;
    let Some((chat, folder, profile, stored)) = row else {
        return Ok(None);
    };
    let actual = root(db, &chat, &folder, &profile, false)?;
    if actual != Path::new(&stored) {
        return Err("网页任务目录与会话不匹配".into());
    }
    Ok(Some(actual))
}

// Only the original URL and observation of its origin are routine. Never
// infer consent to navigate elsewhere, submit forms or interact with login.
pub fn routine(targets: &[tauri::Url], review: &V) -> bool {
    match text(review, "op") {
        "open" => targets.iter().any(|u| u.as_str() == text(review, "url")),
        "snapshot" | "scroll" | "switch" => targets
            .iter()
            .any(|u| u.origin().ascii_serialization() == text(review, "origin")),
        "tabs" => true,
        _ => false,
    }
}

pub fn deliver(app: &AppHandle, db: &Connection, a: &V) -> Result<V> {
    let mid = a["mid"].as_i64().ok_or("缺少网页任务")?;
    let root = delivery_root(db, mid, a["local"] == true, false)?;
    if a["op"] == "webTaskFolder" {
        open::that_detached(root).map_err(err)?;
        return Ok(V::Null);
    }
    let file = web_artifacts::output_path(&root, text(a, "path"))?;
    let gallery = a["gallery"] == true;
    if gallery
        && !file
            .extension()
            .is_some_and(|x| x.eq_ignore_ascii_case("html"))
    {
        return Err("请选择网页目录页".into());
    }
    let ext = file
        .extension()
        .and_then(|e| e.to_str())
        .ok_or("文件没有扩展名")?;
    let name = file
        .file_name()
        .and_then(|e| e.to_str())
        .ok_or("文件名无效")?;
    let Some(target) = app
        .dialog()
        .file()
        .set_title("另存网页成果")
        .add_filter(ext, &[ext])
        .set_file_name(if gallery { "页面总览.html" } else { name })
        .blocking_save_file()
    else {
        return Ok(V::Null);
    };
    let target = target.into_path().map_err(err)?;
    if target.extension() != file.extension() {
        return Err("另存时请保留原始文件类型".into());
    }
    let mut tmp =
        tempfile::NamedTempFile::new_in(target.parent().ok_or("请选择保存位置")?).map_err(err)?;
    if gallery {
        use std::io::Write;
        let body = web_artifacts::viewer::for_app(app, &root, text(a, "path"), true)?;
        tmp.write_all(body.as_bytes()).map_err(err)?;
    } else {
        let mut source = fs::File::open(&file).map_err(err)?;
        std::io::copy(&mut source, &mut tmp).map_err(err)?;
    }
    tmp.persist_noclobber(&target)
        .map_err(|_| "无法保存，请确认文件名未被占用且目录可写")?;
    Ok(json!(true))
}

pub async fn process(
    app: &AppHandle,
    root: &Path,
    action: &V,
    stop: &tokio_util::sync::CancellationToken,
) -> Result<V> {
    let (dir, command) = (root.to_owned(), action.clone());
    let mut result =
        tauri::async_runtime::spawn_blocking(move || web_artifacts::process(&dir, &command))
            .await
            .map_err(err)??;
    if action["op"] == "verify" && !stop.is_cancelled() {
        let pages = web_artifacts::paths(root, text(action, "path"))?;
        result["browser"] = match crate::web_verify::check(app, root, &pages, stop).await {
            Ok(info) => info,
            Err(error) => json!({"error":error,"ok":false}),
        };
        if result["browser"]["ok"] != true {
            result["ok"] = json!(false);
        }
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exports_are_isolated_by_chat_folder_and_provider() {
        let tmp = tempfile::tempdir().unwrap();
        let db = Connection::open(tmp.path().join("workspace.sqlite3")).unwrap();
        let base = root(&db, "../a", "folder", "p", true).unwrap();
        assert!(base.starts_with(tmp.path().canonicalize().unwrap().join("WebExports")));
        assert_eq!(base, root(&db, "../a", "folder", "p", false).unwrap());
        for (chat, folder, provider) in [
            ("b", "folder", "p"),
            ("../a", "f", "p"),
            ("../a", "folder", "p2"),
        ] {
            assert_ne!(base, root(&db, chat, folder, provider, true).unwrap());
        }
    }
    #[test]
    fn unattended_observations_only_cover_the_requested_site() {
        let site = "https://example.org";
        let targets = [tauri::Url::parse("https://example.org/abc").unwrap()];
        assert!(routine(
            &targets,
            &json!({"op":"open","url":targets[0].as_str()})
        ));
        assert!(routine(&targets, &json!({"op":"snapshot","origin":site})));
        assert!(!routine(
            &targets,
            &json!({"op":"open","url":"https://example.org/other"})
        ));
        assert!(!routine(
            &targets,
            &json!({"op":"snapshot","origin":"https://other.example.org"})
        ));
        for op in ["click", "fill", "login", "download", "save_html"] {
            assert!(!routine(&targets, &json!({"op":op,"origin":site})));
        }
    }
}
