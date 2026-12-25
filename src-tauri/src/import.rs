use crate::store::{chat_exists, err, now, text, Result};
use rusqlite::{params, Connection, Transaction};
use serde_json::{json, Value as V};
use std::{fs, path::Path};
use uuid::Uuid;

fn read(p: &Path) -> Result<V> {
    let meta = fs::symlink_metadata(p).map_err(err)?;
    if !meta.file_type().is_file() || meta.len() > 128 * 1024 * 1024 {
        return Err("超过单文件导入上限或为链接".into());
    }
    let raw = fs::read_to_string(p).map_err(err)?;
    serde_json::from_str(raw.trim_start_matches('\u{feff}')).map_err(err)
}
fn date(v: &V, k: &str) -> i64 {
    chrono::DateTime::parse_from_rfc3339(text(v, k))
        .map(|t| t.timestamp_millis())
        .unwrap_or_else(|_| now())
}
fn guid(v: &V) -> Result<String> {
    Uuid::parse_str(text(v, "id"))
        .map(|u| u.to_string())
        .map_err(err)
}
fn array(v: &V) -> V {
    if v.is_array() {
        v.clone()
    } else {
        json!([])
    }
}
fn reply_identity(
    m: &V,
    id: &str,
    index: &V,
    ordinals: &mut std::collections::HashMap<i64, usize>,
) -> String {
    let ticks = if index.is_null() {
        0
    } else {
        chrono::DateTime::parse_from_rfc3339(text(m, "createdAt"))
            .map(|d| {
                d.timestamp_micros() * 10
                    + i64::from((d.timestamp_subsec_nanos() / 100) % 10)
                    + 621355968000000000
            })
            .unwrap_or(0)
    };
    let ordinal = ordinals.entry(ticks).or_default();
    let suffix = if *ordinal == 0 {
        String::new()
    } else {
        format!(":{}", *ordinal)
    };
    *ordinal += 1;
    format!("reply:{}:{ticks}{suffix}", id.replace('-', ""))
}
// Explicit repair is separate from ordinary import. Match the entire original
// prefix before committing any additions. Later messages stay untouched.
fn repair_chat(
    tx: &Transaction,
    p: &Path,
    root: &Path,
    index: &V,
    metadata_only: bool,
) -> Result<bool> {
    let v = read(p)?;
    let id = guid(&v)?;
    if !id
        .replace('-', "")
        .eq_ignore_ascii_case(p.file_stem().and_then(|s| s.to_str()).unwrap_or(""))
        || !chat_exists(tx, &id)?
    {
        return Ok(false);
    }
    let msgs = v["messages"]
        .as_array()
        .filter(|m| !m.is_empty())
        .ok_or("缺少消息")?;
    let mut ordinals = std::collections::HashMap::new();
    let mut q = tx
        .prepare("SELECT id,user,body,created,model FROM messages WHERE chat=? ORDER BY id")
        .map_err(err)?;
    let mut rows = q.query([&id]).map_err(err)?;
    for m in msgs {
        let Some(row) = rows.next().map_err(err)? else {
            return Ok(false);
        };
        let user = m["isUser"] == true;
        let Some(body) = m["text"].as_str() else {
            return Ok(false);
        };
        let Ok(date) = chrono::DateTime::parse_from_rfc3339(text(m, "createdAt")) else {
            return Ok(false);
        };
        if user != row.get::<_, bool>(1).map_err(err)?
            || body != row.get::<_, String>(2).map_err(err)?
            || date.timestamp_millis() != row.get::<_, i64>(3).map_err(err)?
            || text(m, "modelLabel") != row.get::<_, String>(4).map_err(err)?
        {
            return Ok(false);
        }
        let mid: i64 = row.get(0).map_err(err)?;
        scope(tx, m, mid)?;
        if matches!(state(m), "skipped" | "partial") {
            tx.execute(
                "UPDATE messages SET state=? WHERE id=?",
                params![state(m), mid],
            )
            .map_err(err)?;
        }
        if !user && !metadata_only {
            let identity = reply_identity(m, &id, index, &mut ordinals);
            restore_artifact(tx, root, index, m, &identity, row.get(0).map_err(err)?)?;
        }
    }
    if metadata_only {
        restore_selection(tx, &id, &v)?;
    }
    Ok(true)
}
pub fn repair(db: &mut Connection, root: &Path) -> Result<V> {
    let chats = root.join("Conversations");
    if !chats.is_dir() || chats.is_symlink() || root.join("ArtifactCatalog").is_symlink() {
        return Err("请选择旧工作区根目录".into());
    }
    let index = read(&root.join("ArtifactCatalog/index.json")).unwrap_or(V::Null);
    crate::store::import_artifact_folders(db, &index)?;
    let (mut matched, mut skipped) = (0, 0);
    for file in fs::read_dir(&chats).map_err(err)? {
        let p = file.map_err(err)?.path();
        if p.extension().and_then(|s| s.to_str()) != Some("json") {
            continue;
        }
        let tx = db.transaction().map_err(err)?;
        if matches!(repair_chat(&tx, &p, root, &index, false), Ok(true)) {
            tx.commit().map_err(err)?;
            matched += 1;
        } else {
            skipped += 1;
        }
    }
    Ok(json!({"matched":matched,"skipped":skipped}))
}
fn state(m: &V) -> &'static str {
    match m["state"].as_i64().unwrap_or(0) {
        0 => "done",
        1 | 3 => "stopped",
        4 => "skipped",
        5 => "partial",
        _ => "failed",
    }
}
fn scope(tx: &Connection, m: &V, mid: i64) -> Result<()> {
    let run = Uuid::parse_str(text(m, "scheduledRunId"))
        .ok()
        .map(|u| u.to_string());
    let kind = if run.is_some() {
        "run"
    } else if m["isScheduleNote"] == true
        || m["scheduledJobId"].is_string()
        || m["scheduleBatchIds"]
            .as_array()
            .is_some_and(|a| !a.is_empty())
    {
        "note"
    } else if m["artifactEditId"].is_string() {
        "revision"
    } else if m["isCodeSuggestion"] == true {
        "private"
    } else {
        return Ok(());
    };
    tx.execute(
        "INSERT INTO message_scope(mid,kind,legacy_run) VALUES(?,?,?)
        ON CONFLICT(mid) DO UPDATE SET kind='run',legacy_run=excluded.legacy_run
        WHERE excluded.legacy_run IS NOT NULL AND message_scope.legacy_run IS NULL",
        params![mid, kind, run],
    )
    .map_err(err)?;
    if kind == "private" || kind == "revision" {
        tx.execute("INSERT OR IGNORE INTO message_scope(mid,kind) SELECT id,?2 FROM messages WHERE id=?1-1 AND user=1 AND chat=(SELECT chat FROM messages WHERE id=?1)",params![mid,kind]).map_err(err)?;
    }
    Ok(())
}
fn restore_selection(tx: &Connection, id: &str, v: &V) -> Result<()> {
    let model = text(v, "modelId");
    if !model.is_empty() && tx.execute("UPDATE chats SET profile=?1 WHERE id=?2 AND profile='' AND EXISTS(SELECT 1 FROM temp_models WHERE id=?1)",params![model,id]).map_err(err)?==1 {
        let s=&v["modelSelection"];
        if crate::model::valid_model(text(s,"model")) {
           let mut selection=crate::model::options(s,false);
           selection["model"]=s["model"].clone();
           tx.execute("INSERT OR IGNORE INTO chat_options VALUES(?,?)",params![id,selection.to_string()]).map_err(err)?;
        }
    }
    Ok(())
}
fn insert(tx: &Transaction, p: &Path, kind: &str, root: &Path, index: &V) -> Result<bool> {
    let v = read(p)?;
    let id = guid(&v)?;
    if !id
        .replace('-', "")
        .eq_ignore_ascii_case(p.file_stem().and_then(|s| s.to_str()).unwrap_or(""))
    {
        return Err("文件标识不一致".into());
    }
    if kind == "Library" {
        let n = text(&v, "name");
        let b = text(&v, "text");
        if n.trim().is_empty() || b.trim().is_empty() {
            return Err("资料不完整".into());
        }
        return Ok(tx
            .execute(
                "INSERT OR IGNORE INTO library VALUES(?,?,?,?)",
                params![id, n, b, date(&v, "importedAt")],
            )
            .map_err(err)?
            > 0);
    }
    if chat_exists(tx, &id)? {
        return Ok(false);
    }
    let msgs = v["messages"]
        .as_array()
        .filter(|m| !m.is_empty())
        .ok_or("缺少消息")?;
    let title = v["title"].as_str().ok_or("缺少标题")?;
    let project = text(&v, "projectId");
    tx.execute("INSERT INTO chats VALUES(?,?,?,?,COALESCE((SELECT id FROM folders WHERE id=?), (SELECT folder FROM temp_links WHERE chat=?),''),'')",
 params![id,title,date(&v,"updatedAt"),v["isPinned"]==true,project,id]).map_err(err)?;
    tx.execute("INSERT OR IGNORE INTO groups SELECT ?1,folder FROM temp_links WHERE chat=?1 AND folder<>(SELECT folder FROM chats WHERE id=?1)",[&id]).map_err(err)?;
    restore_selection(tx, &id, &v)?;
    let mut ordinals = std::collections::HashMap::<i64, usize>::new();
    for m in msgs {
        let state = state(m);
        let b = m["text"].as_str().ok_or("缺少正文")?;
        let imgs = array(&m["images"]);
        if imgs.as_array().unwrap().iter().any(|i| {
            !matches!(text(i, "mediaType"), "image/png" | "image/jpeg")
                || text(i, "data").len() > 4194304
        }) {
            return Err("图片无效".into());
        }
        tx.execute("INSERT INTO messages(chat,user,body,created,model,state,notice,workflow,files,images,elapsed) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
   params![id,m["isUser"]==true,b,date(m,"createdAt"),text(m,"modelLabel"),state,text(m,"notice"),m["workflow"].as_i64(),array(&m["attachments"]).to_string(),imgs.to_string(),m["elapsedMilliseconds"].as_i64()]).map_err(err)?;
        let mid = tx.last_insert_rowid();
        scope(tx, m, mid)?;
        if m["isUser"] != true {
            let identity = reply_identity(m, &id, index, &mut ordinals);
            restore_artifact(tx, root, index, m, &identity, mid)?;
            if let Some(calls) = m["usage"].as_array() {
                let count = |k: &str| calls.iter().filter_map(|c| c[k].as_i64()).sum::<i64>();
                if !calls.is_empty() {
                    tx.execute(
                        "UPDATE messages SET input=?,output=? WHERE id=?",
                        params![count("input"), count("output"), mid],
                    )
                    .map_err(err)?;
                }
            }
        }
    }
    Ok(true)
}
pub fn workspace(db: &mut Connection, root: &Path) -> Result<V> {
    let mut added = 0;
    let mut duplicates = 0;
    let mut skipped = 0;
    let mut folders = 0;
    if !root.join("Conversations").is_dir() && !root.join("Library").is_dir() {
        return Err("请选择包含 Conversations 或 Library 的旧工作区根目录".into());
    }
    db.execute_batch("CREATE TEMP TABLE IF NOT EXISTS temp_links(chat TEXT PRIMARY KEY,folder TEXT);DELETE FROM temp_links;").map_err(err)?;
    for (f, kind) in [
        ("projects.json", "project"),
        ("conversation-groups.json", "group"),
    ] {
        let path = root.join(f);
        if !path.exists() {
            continue;
        }
        if let Ok(V::Array(records)) = read(&path) {
            for item in records {
                let Ok(k) = guid(&item) else {
                    skipped += 1;
                    continue;
                };
                if text(&item, "name").trim().is_empty() {
                    skipped += 1;
                    continue;
                }
                // Code roots require a fresh native folder selection.
                folders += db
                    .execute(
                        "INSERT OR IGNORE INTO folders VALUES(?,?,?,?)",
                        params![k, text(&item, "name"), kind, text(&item, "instructions")],
                    )
                    .map_err(err)?;
                if kind == "project" {
                    db.execute(
                        "INSERT OR IGNORE INTO projects(id,docs,recent) VALUES(?,?,?)",
                        params![
                            k,
                            array(&item["sourceIds"]).to_string(),
                            item["useRecentChats"] == true
                        ],
                    )
                    .map_err(err)?;
                }
                for c in item["conversationIds"].as_array().into_iter().flatten() {
                    db.execute(
                        "INSERT OR IGNORE INTO temp_links VALUES(?,?)",
                        params![c.as_str(), k],
                    )
                    .map_err(err)?;
                }
            }
        } else {
            skipped += 1
        }
    }
    let index = if root.join("ArtifactCatalog").is_symlink() {
        V::Null
    } else {
        read(&root.join("ArtifactCatalog/index.json")).unwrap_or(V::Null)
    };
    crate::store::import_artifact_folders(db, &index)?;
    let profiles = models(db, root)?;
    for kind in ["Conversations", "Library"] {
        let folder = root.join(kind);
        if !folder.is_dir() || folder.is_symlink() {
            continue;
        }
        for file in fs::read_dir(&folder).map_err(err)? {
            let p = file.map_err(err)?.path();
            if p.extension().and_then(|x| x.to_str()) != Some("json") {
                continue;
            }
            let tx = db.transaction().map_err(err)?;
            match insert(&tx, &p, kind, root, &index) {
                Ok(true) => {
                    tx.commit().map_err(err)?;
                    added += 1
                }
                Ok(false) => {
                    if kind == "Conversations"
                        && matches!(repair_chat(&tx, &p, root, &index, true), Ok(true))
                    {
                        tx.commit().map_err(err)?;
                    }
                    duplicates += 1
                }
                Err(_) => skipped += 1,
            }
        }
    }
    let extra = settings(db, root, profiles)?;
    Ok(
        json!({"extra":extra,"added":added,"folders":folders,"duplicates":duplicates,"skipped":skipped}),
    )
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn imports_empty_artifact_folders_and_repairs_idempotently() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::create_dir_all(root.join("Conversations")).unwrap();
        fs::create_dir_all(root.join("ArtifactCatalog")).unwrap();
        let index = root.join("ArtifactCatalog/index.json");
        fs::write(
            &index,
            json!({"folders":["空文件夹","Work","work","",null,"bad\nname"],"items":{}})
                .to_string(),
        )
        .unwrap();
        let mut db = Connection::open_in_memory().unwrap();
        crate::store::setup(&db).unwrap();
        workspace(&mut db, root).unwrap();
        workspace(&mut db, root).unwrap();
        let folders = crate::store::query(&mut db, &json!({"op":"categories"})).unwrap();
        assert_eq!(folders.as_array().unwrap().len(), 2);
        fs::write(
            &index,
            json!({"folders":["空文件夹","补齐的空文件夹"],"items":{}}).to_string(),
        )
        .unwrap();
        repair(&mut db, root).unwrap();
        repair(&mut db, root).unwrap();
        assert_eq!(
            crate::store::query(&mut db, &json!({"op":"categories"}))
                .unwrap()
                .as_array()
                .unwrap()
                .len(),
            3
        );
    }
    #[test]
    fn import_is_idempotent() {
        let dir = std::env::temp_dir().join(Uuid::new_v4().to_string());
        let folder = dir.join("Conversations");
        fs::create_dir_all(&folder).unwrap();
        let k = Uuid::new_v4();
        let p = folder.join(format!("{}.json", k.simple()));
        let bytes = format!(
            "\u{feff}{}",
            json!({"id":k,"title":"旧记录","messages":[{"isUser":true,"text":"问题"},{"text":"答案","state":1}]})
        );
        fs::write(&p, &bytes).unwrap();
        fs::write(folder.join("bad.json"), "no").unwrap();
        let mut db = Connection::open_in_memory().unwrap();
        crate::store::setup(&db).unwrap();
        let result = workspace(&mut db, &dir).unwrap();
        assert_eq!(result["added"], 1);
        assert_eq!(result["skipped"], 1);
        assert_eq!(workspace(&mut db, &dir).unwrap()["duplicates"], 1);
        assert_eq!(fs::read_to_string(p).unwrap(), bytes);
        assert_eq!(
            crate::store::query(&mut db, &json!({"op":"messages","id":k})).unwrap()[1]["state"],
            "stopped"
        );
        fs::remove_dir_all(dir).unwrap();
    }
}

fn data(p: &Path, max: u64) -> Option<Vec<u8>> {
    let meta = fs::symlink_metadata(p).ok()?;
    if !meta.is_file()
        || meta.len() > max
        || p.parent()?.is_symlink()
        || p.parent()?.parent()?.is_symlink()
    {
        return None;
    }
    fs::read(p).ok()
}
pub(crate) fn digest(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(bytes)
        .iter()
        .map(|v| format!("{v:02x}"))
        .collect()
}
// WPF's item ID is lowercase SHA-256 of the logical identity. The catalog
// and cache filename use a second uppercase digest of that ASCII item ID.
fn catalog_key(id: &str) -> String {
    digest(id.as_bytes()).to_ascii_uppercase()
}
pub(crate) fn info<'a>(index: &'a V, id: &str) -> &'a V {
    let items = &index["items"];
    if items.is_null() {
        return &V::Null;
    }
    items
        .get(catalog_key(id))
        .or_else(|| items.get(id))
        .unwrap_or(&V::Null)
}
pub(crate) fn download_key(profile: Uuid, base: &str, container: &str, file: &str) -> String {
    let id = digest(format!("cloud:{}\n{base}\n{container}\n{file}", profile.simple()).as_bytes());
    catalog_key(&id)
}
fn restore_downloads(db: &Connection, root: &Path, message: &V) -> Result<Vec<V>> {
    use sha2::{Digest, Sha256};
    let mut files = vec![];
    let mut seen = std::collections::HashSet::new();
    for item in message["downloads"]
        .as_array()
        .into_iter()
        .flatten()
        .take(100)
    {
        let Ok(profile) = Uuid::parse_str(text(item, "connection")) else {
            continue;
        };
        let base = text(item, "baseUrl");
        if base.len() > 2048 || crate::model::valid_url(base).is_err() {
            continue;
        }
        let container = text(item, "container");
        let file = text(item, "fileId");
        let name = text(item, "name");
        if [container, file].iter().any(|s| {
            s.is_empty()
                || s.len() > 200
                || !s
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
        }) || name.trim().is_empty()
            || name.encode_utf16().count() > 240
            || name.chars().any(char::is_control)
            || name.contains(['\\', '/', ':', '*', '?', '"', '<', '>', '|'])
            || matches!(name, "." | "..")
        {
            continue;
        }
        let key = download_key(profile, base, container, file);
        if !seen.insert(key.clone()) {
            continue;
        }
        let mut cached = false;
        if let Some(blob) = data(
            &root
                .join("ArtifactCatalog/cache")
                .join(format!("{key}.bin")),
            32 * 1024 * 1024 + 32,
        ) {
            if blob.len() > 32 {
                let (sum, bytes) = blob.split_at(32);
                if &Sha256::digest(bytes)[..] == sum {
                    db.execute(
                        "INSERT OR IGNORE INTO cloud VALUES(?,?,?,?)",
                        params![format!("legacy:{key}"), container, file, bytes],
                    )
                    .map_err(err)?;
                    cached = true;
                }
            }
        }
        files.push(json!({"name":name,"id":profile,"origin":base,"file":file,"container":container,"cached":cached}));
    }
    Ok(files)
}

fn restore_artifact(
    tx: &Transaction,
    root: &Path,
    index: &V,
    m: &V,
    reply_key: &str,
    mid: i64,
) -> Result<()> {
    let mut media = vec![];
    let mut title = String::new();
    let mut tool = match m["tool"].as_i64() {
        Some(1) => "search",
        Some(2) => "compute",
        Some(3) => "auto",
        Some(4) => "image",
        Some(5) => "voice",
        _ => "",
    };
    let key = if let Ok(doc) = guid(&m["artifact"]) {
        let name = text(&m["artifact"], "fileName");
        title = name.into();
        let ext = name.rsplit('.').next().unwrap_or("").to_lowercase();
        if matches!(
            ext.as_str(),
            "docx" | "xlsx" | "pptx" | "pdf" | "md" | "txt" | "csv" | "tsv"
        ) {
            if let Some(bytes) = data(
                &root
                    .join("Artifacts")
                    .join(format!("{}.{ext}", doc.replace('-', ""))),
                33554432,
            ) {
                tx.execute(
                    "INSERT OR IGNORE INTO archive VALUES(?,?,?)",
                    params![mid, name, bytes],
                )
                .map_err(err)?;
            }
        }
        format!("document:{}", doc.replace('-', ""))
    } else if let Ok(pic) = Uuid::parse_str(text(m, "pictureId")) {
        if let Some(p) = data(
            &root.join("Images").join(format!("{}.png", pic.simple())),
            20971520,
        )
        .and_then(|b| crate::media::picture(&b).ok())
        {
            media.push(p);
            tool = "image";
        }
        format!("picture:{}", pic.simple())
    } else {
        reply_key.to_owned()
    };
    let files = restore_downloads(tx, root, m)?;
    if !files.is_empty() && tool.is_empty() {
        tool = "compute";
    }
    if tool.is_empty()
        && index.is_null()
        && title.is_empty()
        && media.is_empty()
        && files.is_empty()
    {
        return crate::snippets::index(tx, mid, text(m, "text"), Some((m, index, "")));
    }
    let primary = digest(key.as_bytes());
    crate::snippets::index(tx, mid, text(m, "text"), Some((m, index, &primary)))?;
    let item = info(index, &primary);
    if !text(item, "name").is_empty() {
        title = text(item, "name").to_owned()
    }
    if item["favorite"] == true {
        tx.execute("UPDATE messages SET favorite=1 WHERE id=?", [mid])
            .map_err(err)?;
    }
    if !files.is_empty() || !item.is_null() || !media.is_empty() || !title.is_empty() {
        tx.execute(
            "INSERT INTO extras(mid,tool,title,category,trashed,media,downloads) VALUES(?,?,?,?,?,?,?)
 ON CONFLICT(mid) DO UPDATE SET
 title=CASE WHEN extras.title='' OR extras.title=?8 THEN excluded.title ELSE extras.title END,
 tool=coalesce(nullif(extras.tool,''),excluded.tool),
 category=coalesce(nullif(extras.category,''),excluded.category),
 trashed=max(extras.trashed,excluded.trashed),
 media=CASE WHEN extras.media='[]' THEN excluded.media ELSE extras.media END,
 downloads=CASE WHEN extras.downloads='[]' THEN excluded.downloads ELSE extras.downloads END",
            params![
                mid,
                tool,
                title,
                text(item, "folder"),
                item["removed"] == true,
                json!(media).to_string(),json!(files).to_string(),text(&m["artifact"],"fileName")
            ],
        )
        .map_err(err)?;
    }
    if !item["revisions"].is_array()
        || tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM edits WHERE message=?)",
                [mid],
                |r| r.get::<_, bool>(0),
            )
            .map_err(err)?
    {
        return Ok(());
    }
    for v in item["revisions"].as_array().into_iter().flatten() {
        let hash = text(v, "digest");
        if hash.len() != 64 || !hash.bytes().all(|b| b.is_ascii_hexdigit()) {
            continue;
        }
        if let Some(bytes) = data(
            &root
                .join("ArtifactCatalog/versions")
                .join(format!("{hash}.txt")),
            4194304,
        ) {
            if digest(&bytes) != hash.to_lowercase() {
                continue;
            }
            if let Ok(body) = String::from_utf8(bytes) {
                tx.execute(
                    "INSERT OR IGNORE INTO edits SELECT id,1,body,created FROM messages WHERE id=?",
                    [mid],
                )
                .map_err(err)?;
                tx.execute(
                    "INSERT INTO edits SELECT ?1,max(revision)+1,?2,?3 FROM edits WHERE message=?1",
                    params![mid, body, date(v, "createdAt")],
                )
                .map_err(err)?;
            }
        }
    }
    Ok(())
}
fn models(db: &mut Connection, root: &Path) -> Result<usize> {
    let tx = db.transaction().map_err(err)?;
    let mut profiles = 0;
    tx.execute_batch(
        "CREATE TEMP TABLE IF NOT EXISTS temp_models(id TEXT PRIMARY KEY);DELETE FROM temp_models;",
    )
    .map_err(err)?;
    if let Ok(raw) = read(&root.join("models.json")) {
        for item in raw["items"].as_array().into_iter().flatten() {
            let p = &item["profile"];
            let (Ok(k), Ok(url)) = (guid(p), crate::model::valid_url(text(p, "baseUrl"))) else {
                continue;
            };
            let protocol = match p["provider"].as_u64() {
                Some(1) => "responses",
                Some(2) => "chat",
                Some(3) => "claude",
                Some(4) => "gemini",
                _ => continue,
            };
            let name = if text(p, "name").is_empty() {
                protocol
            } else {
                text(p, "name")
            };
            let added = tx
                .execute(
                    "INSERT OR IGNORE INTO profiles VALUES(?,?,?,?,?,0)",
                    params![k, name, protocol, url, text(p, "model")],
                )
                .map_err(err)?;
            profiles += added;
            tx.execute("INSERT OR IGNORE INTO temp_models SELECT id FROM profiles WHERE id=? AND url=? AND protocol=?",params![k,url,protocol]).map_err(err)?;
            if added != 0 {
                tx.execute(
                    "INSERT INTO profile_options VALUES(?,?)",
                    params![k, crate::model::options(p, false).to_string()],
                )
                .map_err(err)?;
            }
        }
    }
    tx.commit().map_err(err)?;
    Ok(profiles)
}
fn settings(db: &mut Connection, root: &Path, profiles: usize) -> Result<V> {
    let tx = db.transaction().map_err(err)?;
    let (mut plans, mut usage) = (0, 0);
    let compatible = |binding: &V| -> Option<(String, String)> {
        let id = binding["connectionId"].as_str()?;
        let (protocol, url): (String, String) = tx
            .query_row("SELECT protocol,url FROM profiles WHERE id=?", [id], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .ok()?;
        let provider = match protocol.as_str() {
            "responses" => "OpenAI",
            "chat" => "Compatible",
            "claude" => "Claude",
            "gemini" => "Gemini",
            _ => return None,
        };
        if !digest(format!("{provider}\n{url}").as_bytes())
            .eq_ignore_ascii_case(text(binding, "endpoint"))
        {
            return None;
        }
        Some((id.into(), text(binding, "model").into()))
    };
    if let Ok(raw) = read(&root.join("schedules.json")) {
        for item in raw["jobs"].as_array().into_iter().flatten() {
            let Ok(k) = guid(item) else { continue };
            let repeat = match item["frequency"].as_i64() {
                Some(1) => "daily",
                Some(2) => "weekdays",
                Some(3) => "weekly",
                Some(4) => "interval",
                _ => "once",
            };
            let count=tx.execute("INSERT OR IGNORE INTO jobs(id,name,prompt,profile,workflow,repeat,at,enabled) VALUES(?,?,?,?,?,?,?,0)",params![k,text(item,"name"),text(item,"prompt"),text(item,"modelId"),item["workflow"].as_i64(),repeat,if item["nextRunAt"].is_string(){date(item,"nextRunAt")}else{0}]).map_err(err)?;
            // Only repair unbound, paused plans from a prior import with matching identity.
            let repair=count==0&&tx.query_row("SELECT EXISTS(SELECT 1 FROM jobs j JOIN job_context x ON x.job=j.id LEFT JOIN bindings b ON b.job=j.id WHERE j.id=? AND j.enabled=0 AND b.job IS NULL AND x.locked=1 AND j.profile=? AND j.name=? AND j.prompt=? AND j.repeat=?)",params![k,text(item,"modelId"),text(item,"name"),text(item,"prompt"),repeat],|r|r.get::<_,bool>(0)).map_err(err)?;
            if count != 0 || repair {
                plans += count;
                let selection = &item["modelSelection"];
                let profile = text(item, "modelId");
                let binding = json!({"connectionId":profile,"endpoint":item["executionEndpoint"],"model":selection["model"]});
                let main = compatible(&binding).filter(|(_, m)| crate::model::valid_model(m));
                let service = if item["webSearch"] == true {
                    compatible(&item["searchService"]).filter(|(_, m)| crate::model::valid_model(m))
                } else {
                    main.clone()
                };
                let quote_job = crate::stock::register_legacy(&tx, &k, text(item, "prompt"))?;
                let locked = !(quote_job || main.is_some() && service.is_some());
                tx.execute(
                    "INSERT OR REPLACE INTO job_context VALUES(?,?,?,?)",
                    params![
                        k,
                        text(item, "projectId"),
                        locked,
                        crate::model::options(selection, false).to_string()
                    ],
                )
                .map_err(err)?;
                if let (Some((_, m)), Some((service, sm))) = (main, service) {
                    tx.execute(
                        "INSERT INTO bindings VALUES(?,?,?,?)",
                        params![k, m, service, sm],
                    )
                    .map_err(err)?;
                }
                tx.execute(
                    "INSERT OR IGNORE INTO plans VALUES(?,?,?,?,?)",
                    params![
                        k,
                        item["intervalMinutes"].as_i64().unwrap_or(5),
                        text(item, "deliveryConversationId"),
                        array(&item["documentIds"]).to_string(),
                        if item["webSearch"] == true {
                            "search"
                        } else {
                            ""
                        }
                    ],
                )
                .map_err(err)?;
            }
        }
        for item in raw["runs"].as_array().into_iter().flatten() {
            let started = date(item, "startedAt");
            let job = text(item, "jobId");
            let Ok(legacy) = guid(item) else { continue };
            if tx.query_row("SELECT EXISTS(SELECT 1 FROM message_scope WHERE legacy_run=? AND kind='removed_run')",[&legacy],|r|r.get::<_,bool>(0)).map_err(err)? {continue}
            let elapsed = if item["finishedAt"].is_string() {
                Some((date(item, "finishedAt") - started).max(0))
            } else {
                None
            };
            let mid:Option<i64>=tx.query_row("SELECT CASE WHEN count(*)=1 THEN min(id) END FROM (SELECT m.id FROM message_scope s JOIN messages m ON m.id=s.mid WHERE s.legacy_run=?1 AND m.user=0 UNION ALL SELECT m.id FROM messages m WHERE m.chat=?1 AND m.user=0 AND NOT EXISTS(SELECT 1 FROM message_scope WHERE mid=m.id OR legacy_run=?1))",[&legacy],|r|r.get(0)).map_err(err)?;
            // Earlier imports associated each run with the last reply in the destination.
            let existing:Option<i64>=tx.query_row("SELECT min(r.id) FROM runs r LEFT JOIN run_info i ON i.run=r.id WHERE i.legacy_id=?1 OR (i.run IS NULL AND r.job=?2 AND r.started=?3 AND r.error IS NOT NULL)",params![legacy,job,started],|r|r.get(0)).map_err(err)?;
            let run = if let Some(run) = existing {
                tx.execute("UPDATE runs SET mid=? WHERE id=?", params![mid, run])
                    .map_err(err)?;
                run
            } else {
                tx.execute(
                    "INSERT INTO runs(job,title,started,mid,error) VALUES(?,?,?,?,?)",
                    params![
                        job,
                        text(item, "jobName"),
                        started,
                        mid,
                        text(item, "notice")
                    ],
                )
                .map_err(err)?;
                tx.last_insert_rowid()
            };
            tx.execute(
                "INSERT OR REPLACE INTO run_info VALUES(?,?,?,?)",
                params![run, legacy, state(item), elapsed],
            )
            .map_err(err)?;
        }
    }
    for path in fs::read_dir(root).map_err(err)?.flatten().map(|e| e.path()) {
        let file = path.file_name().unwrap_or_default().to_string_lossy();
        if !file.starts_with("usage-") || !file.ends_with(".jsonl") {
            continue;
        }
        let Some(bytes) = data(&path, 64 * 1024 * 1024) else {
            continue;
        };
        for (n, line) in String::from_utf8_lossy(&bytes).lines().enumerate() {
            let Ok(v) = serde_json::from_str::<V>(line.trim_start_matches('\u{feff}')) else {
                continue;
            };
            if !v["At"].is_string() {
                continue;
            }
            let legacy_id = format!("legacy:{file}:{n}:{}", digest(line.as_bytes()));
            let member = v["ChatGptPlan"] == true;
            let reported = v["Reported"] != false;
            let activity = if member {
                "member"
            } else {
                text(&v, "Activity")
            };
            let input = if reported { v["Input"].as_i64() } else { None };
            let cached = if reported { v["Cached"].as_i64() } else { None };
            let output = if reported { v["Output"].as_i64() } else { None };
            let cost = if member { None } else { v["Cost"].as_f64() };
            // Repair only the identical source record imported by an earlier preview.
            if v["Reported"].is_boolean() || v["ChatGptPlan"].is_boolean() {
                tx.execute(
                    "UPDATE ledger SET tool=?2,input=?3,cached=?4,output=?5,cost=?6 WHERE id=?1",
                    params![legacy_id, activity, input, cached, output, cost],
                )
                .map_err(err)?;
            }
            usage += tx
                .execute(
                    "INSERT OR IGNORE INTO ledger VALUES(?,NULL,?,?,?,?,?,?,?,?,?)",
                    params![
                        legacy_id,
                        date(&v, "At"),
                        text(&v, "ConnectionId"),
                        text(&v, "Provider"),
                        text(&v, "Model"),
                        activity,
                        input,
                        cached,
                        output,
                        cost
                    ],
                )
                .map_err(err)?;
        }
    }

    let preferences = read(&root.join("usage-settings.json")).unwrap_or(V::Null);
    let currency = preferences["rate"]
        .as_f64()
        .filter(|r| *r >= 0.01 && *r <= 1000.0)
        .unwrap_or(6.698593);
    if !preferences.is_null() && crate::store::pref(&tx, "currency")?.is_null() {
        crate::store::save_pref(
            &tx,
            "currency",
            &json!({"rate":currency,"unit":if preferences["yuan"]==true{"CNY"}else{"USD"}}),
        )?
    }
    if let Some(scopes) = preferences["budgets"].as_object() {
        if crate::store::pref(&tx, "budgets")?.is_null() {
            let mut budgets = json!({});
            for (k, value) in scopes {
                let key = if k == "all" {
                    k.clone()
                } else if let Some(uid) = k.strip_prefix("c:").and_then(|s| Uuid::parse_str(s).ok())
                {
                    uid.to_string()
                } else if let Some(provider) = k.strip_prefix("p:") {
                    provider.to_string()
                } else {
                    continue;
                };
                if let Some(amount) = value["amount"].as_f64() {
                    budgets[key] =
                        json!({"amount":amount,"unit":if value["yuan"]==true{"CNY"}else{"USD"}});
                }
            }
            crate::store::save_pref(&tx, "budgets", &budgets)?
        }
    }
    if crate::store::pref(&tx, "tools")?.is_null() {
        if let Ok(v) = read(&root.join("tool-services.json")) {
            let mut tools = json!({});
            for (source, target) in [
                ("search", "search"),
                ("analyze", "compute"),
                ("image", "image"),
                ("voice", "voice"),
            ] {
                if let Some((id, model)) = compatible(&v[source]) {
                    tools[target] = json!({"id":id,"model":model})
                }
            }
            crate::store::save_pref(&tx, "tools", &tools)?
        }
    }
    if crate::store::pref(&tx, "prices")?.is_null() {
        if let Ok(V::Array(list)) = read(&root.join("model-prices.json")) {
            let mut prices = json!({});
            for item in list {
                if let Some((id, model)) = compatible(&item["target"]) {
                    let mut rate = json!({"unit":if item["yuan"]==true{"CNY"}else{"USD"}});
                    for k in ["input", "output", "cached"] {
                        if let Some(x) = item["rates"][k].as_f64() {
                            rate[k] = x.into()
                        }
                    }
                    prices[format!("{id}/{model}")] = rate;
                }
            }
            crate::store::save_pref(&tx, "prices", &prices)?
        }
    }

    if let Ok(v) = read(&root.join("budget.json")) {
        if v.is_number() && crate::store::pref(&tx, "budgets")?.is_null() {
            crate::store::save_pref(&tx, "budgets", &json!({"all":v}))?
        }
    }
    tx.commit().map_err(err)?;
    Ok(json!({"profiles":profiles,"plans":plans,"usage":usage}))
}

#[cfg(test)]
mod legacy_tests {
    use super::*;
    use crate::store::{query, setup};

    #[test]
    fn repair_only_identical_transcripts_without_overwriting_edits() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        for dir in ["Conversations", "ArtifactCatalog/versions"] {
            fs::create_dir_all(root.join(dir)).unwrap();
        }
        let chat = Uuid::new_v4();
        let file = root.join(format!("Conversations/{}.json", chat.simple()));
        let stamp = "2026-12-16T00:00:00.1234567Z";
        let msgs = json!({"id":chat,"title":"旧版","messages":[{"createdAt":stamp,"text":"one"},{"createdAt":stamp,"text":"two"},{"createdAt":stamp,"text":"last","isUser":true}]});
        fs::write(&file, msgs.to_string()).unwrap();
        let mut db = Connection::open_in_memory().unwrap();
        setup(&db).unwrap();
        workspace(&mut db, root).unwrap();
        let key = catalog_key(&digest(
            format!("reply:{}:639329760001234567:1", chat.simple()).as_bytes(),
        ));
        let hash = digest(b"v2").to_ascii_uppercase();
        fs::write(
            root.join(format!("ArtifactCatalog/versions/{hash}.txt")),
            b"v2",
        )
        .unwrap();
        fs::write(root.join("ArtifactCatalog/index.json"),json!({"items":{key:{"folder":"旧分类","favorite":true,"revisions":[{"digest":hash}]}}}).to_string()).unwrap();
        let mut mismatch = msgs.clone();
        mismatch["messages"][2]["text"] = json!("different");
        fs::write(&file, mismatch.to_string()).unwrap();
        assert_eq!(repair(&mut db, root).unwrap()["matched"], 0);
        assert_eq!(
            db.query_row("SELECT count(*) FROM edits", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            0
        );
        fs::write(&file, msgs.to_string()).unwrap();
        assert_eq!(repair(&mut db, root).unwrap()["matched"], 1);
        assert_eq!(
            query(&mut db, &json!({"op":"versions","mid":2})).unwrap()[0]["body"],
            "v2"
        );
        query(
            &mut db,
            &json!({"op":"organize","ids":[2],"category":"新分类"}),
        )
        .unwrap();
        query(&mut db, &json!({"op":"revise","mid":2,"body":"v3"})).unwrap();
        repair(&mut db, root).unwrap();
        let versions = query(&mut db, &json!({"op":"versions","mid":2})).unwrap();
        assert_eq!(versions.as_array().unwrap().len(), 3);
        assert_eq!(versions[0]["body"], "v3");
        assert_eq!(
            query(&mut db, &json!({"op":"result","mid":2})).unwrap()[0]["category"],
            "新分类"
        );
    }
    #[test]
    fn cloud_cache_headers_and_origins() {
        use sha2::{Digest, Sha256};
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let cache = root.join("ArtifactCatalog/cache");
        fs::create_dir_all(&cache).unwrap();
        let db = Connection::open_in_memory().unwrap();
        setup(&db).unwrap();
        let id = "12345678-1234-1234-1234-123456789abc";
        let file = json!({"connection":id,"baseUrl":"https://example.org/v1","container":"c1","fileId":"f1","name":"报价.xlsx"});
        let message = json!({"downloads":[file,file,{"name":"../../invalid.exe"}]});
        let key = digest(
            digest(b"cloud:12345678123412341234123456789abc\nhttps://example.org/v1\nc1\nf1")
                .as_bytes(),
        )
        .to_ascii_uppercase();
        let path = cache.join(format!("{key}.bin"));
        fs::write(&path, vec![0; 38]).unwrap();
        assert_eq!(
            restore_downloads(&db, root, &message).unwrap()[0]["cached"],
            false
        );
        let bytes = b"fixture";
        fs::write(path, [&Sha256::digest(bytes)[..], bytes].concat()).unwrap();
        let entries = restore_downloads(&db, root, &message).unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0]["cached"], true);
        assert_eq!(
            db.query_row(
                "SELECT data FROM cloud WHERE profile=?",
                [format!("legacy:{key}")],
                |r| r.get::<_, Vec<u8>>(0)
            )
            .unwrap(),
            bytes
        );
        assert_ne!(
            key,
            download_key(
                Uuid::parse_str(id).unwrap(),
                "https://other.example.org/v1",
                "c1",
                "f1"
            )
        );
    }
    #[test]
    fn legacy_usage_preserves_reported_zero_and_membership() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        fs::create_dir(root.join("Conversations")).unwrap();
        let entries = [
            json!({"At":"2026-01-01T09:30:00Z","Model":"unknown","Activity":"聊天","Reported":false,"Input":0,"Cached":0,"Output":0}),
            json!({"At":"2026-01-01T09:30:00Z","Model":"zero","Activity":"聊天","Reported":true,"Input":0,"Cached":0,"Output":0,"Cost":0}),
            json!({"At":"2026-01-01T09:30:00Z","Model":"member","Activity":"聊天","Reported":true,"Input":4,"Cached":0,"Output":2,"ChatGptPlan":true,"Cost":5}),
            json!({"At":"2026-01-01T09:30:00Z","Model":"early","Input":3,"Output":1}),
        ];
        fs::write(
            root.join("usage-2026-01.jsonl"),
            entries
                .iter()
                .map(V::to_string)
                .collect::<Vec<_>>()
                .join("\n"),
        )
        .unwrap();
        let mut db = Connection::open_in_memory().unwrap();
        setup(&db).unwrap();
        assert_eq!(workspace(&mut db, root).unwrap()["extra"]["usage"], 4);
        let check = |db: &Connection| {
            let rows = crate::store::list(
                db,
                "SELECT model,tool,input,output,cost FROM ledger ORDER BY model",
                [],
            )
            .unwrap();
            assert_eq!(rows[0]["input"], 3);
            assert_eq!(rows[1]["tool"], "member");
            assert_eq!(rows[1]["input"], 4);
            assert!(rows[1]["cost"].is_null());
            assert!(rows[2]["input"].is_null());
            assert!(rows[2]["output"].is_null());
            assert_eq!(rows[3]["input"], 0);
            assert_eq!(rows[3]["cost"], 0.0);
        };
        check(&db);
        // Emulate records imported before the flags were supported, then re-import.
        db.execute_batch("UPDATE ledger SET input=0,output=0 WHERE model='unknown'; UPDATE ledger SET tool='聊天',cost=5 WHERE model='member'").unwrap();
        assert_eq!(workspace(&mut db, root).unwrap()["extra"]["usage"], 0);
        check(&db);
    }
    #[test]
    fn preserves_legacy_data_without_activating_it() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        for dir in [
            "Library",
            "Conversations",
            "ArtifactCatalog/versions",
            "Artifacts",
        ] {
            fs::create_dir_all(root.join(dir)).unwrap()
        }
        let (p, m, c, j, d, g, a) = (
            Uuid::new_v4(),
            Uuid::new_v4(),
            Uuid::new_v4(),
            Uuid::new_v4(),
            Uuid::new_v4(),
            Uuid::new_v4(),
            Uuid::new_v4(),
        );
        let write = |path: &str, v: V| fs::write(root.join(path), v.to_string()).unwrap();
        write(
            "models.json",
            json!({"items":[{"profile":{"id":m,"model":"demo","provider":2,"name":"模拟","baseUrl":"https://example.com/v1"},"key":"private"}]}),
        );
        write(
            "projects.json",
            json!([{"id":p,"name":"项目","instructions":"只使用提供的材料","sourceIds":[d],"useRecentChats":true,"codeFolder":"C:/sensitive"}]),
        );
        write(
            "conversation-groups.json",
            json!([{"id":g,"name":"分组","conversationIds":[c]}]),
        );
        write(
            &format!("Library/{}.json", d.simple()),
            json!({"id":d,"name":"参考","text":"reference"}),
        );
        write(
            &format!("Conversations/{}.json", c.simple()),
            json!({"id":c,"title":"测试","projectId":p,"messages":[{"isUser":false,"text":"正文","isCodeSuggestion":true,"codeArtifacts":[{"name":"示例-改动.md","text":"改动预览"}],"artifact":{"id":a,"fileName":"档案.md"},"workflow":0}]}),
        );
        let key = digest(format!("document:{}", a.simple()).as_bytes());
        let snippet_key = digest(format!("code:{key}:0:改动预览").as_bytes());
        let key = digest(key.as_bytes()).to_ascii_uppercase();
        let snippet_key = digest(snippet_key.as_bytes()).to_ascii_uppercase();
        let hash = digest(b"version two").to_ascii_uppercase();
        write(
            "ArtifactCatalog/index.json",
            json!({"schema":1,"folders":["代码","重要"],"items":{snippet_key:{"name":"源码说明","folder":"代码","favorite":true},key:{"name":"文件","favorite":true,"folder":"重要","revisions":[{"digest":hash}]}}}),
        );
        fs::write(
            root.join(format!("ArtifactCatalog/versions/{hash}.txt")),
            b"version two",
        )
        .unwrap();
        fs::write(
            root.join(format!("Artifacts/{}.md", a.simple())),
            b"original",
        )
        .unwrap();
        write(
            "schedules.json",
            json!({"jobs":[{"id":j,"modelId":m,"name":"测试计划","frequency":4,"intervalMinutes":10,"prompt":"检查","enabled":true,"documentIds":[d],"deliveryConversationId":c}]}),
        );
        write(
            "usage-2026-01.jsonl",
            json!({"At":"2026-01-01T09:30:00Z","Model":"demo","Input":420,"Output":10,"Cost":1.2}),
        );
        let mut db = Connection::open_in_memory().unwrap();
        setup(&db).unwrap();
        let v = workspace(&mut db, root).unwrap();
        assert_eq!(v["extra"]["usage"], 1);
        assert_eq!(v["extra"]["profiles"], 1);
        assert_eq!(v["extra"]["plans"], 1);
        let v = workspace(&mut db, root).unwrap();
        assert_eq!(v["extra"]["usage"], 0);
        let meta = query(&mut db, &json!({"op":"overview"})).unwrap();
        assert_eq!(meta["jobs"][0]["enabled"], 0);
        assert_eq!(meta["jobs"][0]["delivery"], c.to_string());
        assert_eq!(meta["profiles"][0]["remember"], 0);
        assert!(!meta.to_string().contains("private"));
        assert!(!meta.to_string().contains("sensitive"));
        let rows = query(&mut db, &json!({"op":"chats","id":g})).unwrap();
        assert_eq!(rows[0]["folder"], p.to_string());
        let docs = query(
            &mut db,
            &json!({"op":"artifacts","kind":"favorites","category":"重要"}),
        )
        .unwrap();
        assert_eq!(docs[0]["title"], "文件");
        let code = query(
            &mut db,
            &json!({"op":"artifacts","kind":"snippet","category":"代码"}),
        )
        .unwrap();
        assert_eq!(code[0]["title"], "源码说明");
        assert_eq!(code[0]["favorite"], 1);
        let versions = query(&mut db, &json!({"op":"versions","mid":docs[0]["id"]})).unwrap();
        assert_eq!(versions[0]["body"], "version two");
        assert_eq!(versions[1]["body"], "正文");
        assert_eq!(
            db.query_row("SELECT data FROM archive", [], |r| r.get::<_, Vec<u8>>(0))
                .unwrap(),
            b"original"
        );
    }
}
