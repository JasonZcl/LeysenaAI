//! A backup is data, never an executable SQL script. Restore only the columns
//! defined by this app into a new database. The existing workspace stays live
//! until the next launch and is still available for rollback afterwards.
use crate::store::{self, err, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::{
    params_from_iter,
    types::{Value, ValueRef},
    Connection,
};
use serde_json::{json, Value as V};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashSet},
    fs::{self, File},
    io::{BufRead, BufReader, Read, Seek, Write},
    path::Path,
};
use zip::{write::SimpleFileOptions, ZipArchive, ZipReadOptions, ZipWriter};

const FILE_DIRS: [&str; 3] = ["WebExports", "WebImports", "stitch-layouts"];
const FORMAT: &str = "LeysenaAI.workspace.v1";
const MAX_ENTRIES: usize = 32_768;
const MAX_BYTES: u64 = 16 * 1024 * 1024 * 1024;
const MAX_ROW: u64 = 256 * 1024 * 1024;
const MAX_INDEX: u64 = 32 * 1024 * 1024;
const INVALID: &str = "备份格式或校验值不匹配，未更改当前工作区";
const TOO_BIG: &str = "备份超过容量限制，请先整理网页导出或过大的单条记录";

type Schema = BTreeMap<String, Vec<String>>;
fn schema(db: &Connection) -> Result<Schema> {
    let mut tables = Schema::new();
    let mut stmt = db
        .prepare(
            "SELECT name FROM sqlite_master
         WHERE type='table' AND name NOT GLOB 'sqlite_*' ORDER BY name",
        )
        .map_err(err)?;
    let names = stmt.query_map([], |r| r.get::<_, String>(0)).map_err(err)?;
    for name in names {
        let name = name.map_err(err)?;
        if !name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_') {
            return Err(INVALID.into());
        }
        let cols = db
            .prepare(&format!("SELECT * FROM \"{name}\" LIMIT 0"))
            .map_err(err)?
            .column_names()
            .map(|s| s.to_string())
            .collect();
        tables.insert(name, cols);
    }
    Ok(tables)
}
fn encode(v: ValueRef<'_>) -> Result<V> {
    Ok(match v {
        ValueRef::Null => V::Null,
        ValueRef::Integer(n) => n.into(),
        ValueRef::Real(n) => serde_json::Number::from_f64(n).ok_or(INVALID)?.into(),
        ValueRef::Text(t) => std::str::from_utf8(t).map_err(err)?.into(),
        ValueRef::Blob(b) => json!({"b":STANDARD.encode(b)}),
    })
}
fn decode(v: V) -> Result<Value> {
    Ok(match v {
        V::Null => Value::Null,
        V::Number(n) if n.is_i64() => Value::Integer(n.as_i64().ok_or(INVALID)?),
        V::Number(n) if n.is_f64() => Value::Real(n.as_f64().ok_or(INVALID)?),
        V::String(s) => Value::Text(s),
        V::Object(m) if m.len() == 1 => Value::Blob(
            STANDARD
                .decode(m.get("b").and_then(V::as_str).ok_or(INVALID)?)
                .map_err(|_| INVALID)?,
        ),
        _ => return Err(INVALID.into()),
    })
}

#[derive(Default)]
struct Index {
    files: BTreeMap<String, String>,
    seen: HashSet<String>,
    bytes: u64,
}
impl Index {
    fn account(&mut self, n: u64) -> Result<()> {
        self.bytes = self
            .bytes
            .checked_add(n)
            .filter(|v| *v <= MAX_BYTES)
            .ok_or(TOO_BIG)?;
        Ok(())
    }
    fn start(&mut self, name: &str) -> Result<()> {
        if self.seen.len() >= MAX_ENTRIES {
            return Err(TOO_BIG.into());
        }
        if !self.seen.insert(name.to_lowercase()) {
            return Err(INVALID.into());
        }
        Ok(())
    }
    fn record(&mut self, name: String, hash: Sha256) {
        self.files.insert(
            name,
            hash.finalize().iter().map(|b| format!("{b:02x}")).collect(),
        );
    }
    fn copy(&mut self, mut input: impl Read, mut output: impl Write, name: String) -> Result<u64> {
        let mut hash = Sha256::new();
        let mut buf = [0; 64 * 1024];
        let mut bytes = 0;
        loop {
            let n = input.read(&mut buf).map_err(err)?;
            if n == 0 {
                break;
            }
            self.account(n as u64)?;
            hash.update(&buf[..n]);
            output.write_all(&buf[..n]).map_err(err)?;
            bytes += n as u64;
        }
        self.record(name, hash);
        Ok(bytes)
    }
}
fn files<W: Write + Seek>(
    dir: &Path,
    name: &str,
    zip: &mut ZipWriter<W>,
    idx: &mut Index,
) -> Result<()> {
    let meta = dir.symlink_metadata().map_err(err)?;
    if crate::workspace_tools::linked(&meta) || !meta.is_dir() {
        return Err("网页目录包含链接，请先检查目录".into());
    }
    for item in fs::read_dir(dir).map_err(err)? {
        let item = item.map_err(err)?;
        let key = format!("{}/{}", name, item.file_name().to_str().ok_or(INVALID)?);
        crate::web_artifacts::validate(&key)?;
        let path = item.path();
        let meta = path.symlink_metadata().map_err(err)?;
        if crate::workspace_tools::linked(&meta) {
            return Err(INVALID.into());
        }
        if meta.is_dir() {
            files(&path, &key, zip, idx)?;
        } else if meta.is_file() {
            let file = File::open(path).map_err(err)?;
            crate::workspace_tools::ensure_single_link_file(&file)?;
            idx.start(&key)?;
            zip.start_file(
                &key,
                SimpleFileOptions::default().large_file(meta.len() >= u32::MAX as u64),
            )
            .map_err(err)?;
            if idx.copy(file, &mut *zip, key)? != meta.len() {
                return Err("备份时文件已变化，请重试".into());
            }
        } else {
            return Err(INVALID.into());
        }
    }
    Ok(())
}
fn pack(db: &Connection, root: &Path, file: &mut File) -> Result<V> {
    let snapshot = db.unchecked_transaction().map_err(err)?;
    let tables = schema(&snapshot)?;
    let mut zip = ZipWriter::new(file);
    let mut idx = Index::default();
    for (table, cols) in &tables {
        let key = format!("rows/{table}.jsonl");
        idx.start(&key)?;
        zip.start_file(&key, SimpleFileOptions::default().large_file(true))
            .map_err(err)?;
        let mut hash = Sha256::new();
        let mut query = snapshot
            .prepare(&format!("SELECT * FROM \"{table}\""))
            .map_err(err)?;
        let mut rows = query.query([]).map_err(err)?;
        while let Some(row) = rows.next().map_err(err)? {
            let values = (0..cols.len())
                .map(|i| encode(row.get_ref(i).map_err(err)?))
                .collect::<Result<Vec<_>>>()?;
            let mut buf = serde_json::to_vec(&values).map_err(err)?;
            buf.push(b'\n');
            if buf.len() as u64 > MAX_ROW {
                return Err(TOO_BIG.into());
            }
            idx.account(buf.len() as u64)?;
            hash.update(&buf);
            zip.write_all(&buf).map_err(err)?;
        }
        idx.record(key, hash);
    }
    snapshot.commit().map_err(err)?;
    for name in FILE_DIRS {
        let dir = root.join(name);
        if dir.try_exists().map_err(err)? {
            files(&dir, name, &mut zip, &mut idx)?
        }
    }
    let manifest = json!({"format":FORMAT,"created":store::now(),"version":env!("CARGO_PKG_VERSION"),"schema":tables,"entries":idx.files});
    let data = serde_json::to_vec(&manifest).map_err(err)?;
    if data.len() as u64 > MAX_INDEX {
        return Err(TOO_BIG.into());
    }
    zip.start_file("manifest.json", SimpleFileOptions::default())
        .map_err(err)?;
    zip.write_all(&data).map_err(err)?;
    zip.finish().map_err(err)?.sync_all().map_err(err)?;
    Ok(json!({"files":idx.files.len()-tables.len(),"bytes":idx.bytes}))
}

pub(super) fn save(path: &Path, output: &Path, base: &Path) -> Result<V> {
    let dir = output
        .parent()
        .ok_or(INVALID)?
        .canonicalize()
        .map_err(err)?;
    if dir.starts_with(base.canonicalize().map_err(err)?)
        || !output
            .extension()
            .is_some_and(|x| x.eq_ignore_ascii_case("leysena"))
    {
        return Err("请在工作区之外选择 .leysena 文件".into());
    }
    let mut temp = tempfile::NamedTempFile::new_in(dir).map_err(err)?;
    let db = store::connect(path)?;
    let result = pack(&db, path.parent().ok_or(INVALID)?, temp.as_file_mut())?;
    temp.persist_noclobber(output)
        .map_err(|_| "无法保存备份，请选择一个未使用的文件名")?;
    Ok(result)
}

fn read_table(
    src: impl Read,
    db: &Connection,
    idx: &mut Index,
    key: String,
    table: &str,
    count: usize,
) -> Result<u64> {
    let values = vec!["?"; count].join(",");
    let mut insert = db
        .prepare(&format!("INSERT INTO \"{table}\" VALUES ({values})"))
        .map_err(err)?;
    let mut hash = Sha256::new();
    let mut reader = BufReader::new(src);
    let mut line = Vec::new();
    let mut size = 0;
    loop {
        line.clear();
        let n = reader
            .by_ref()
            .take(MAX_ROW + 1)
            .read_until(b'\n', &mut line)
            .map_err(err)? as u64;
        if n == 0 {
            break;
        }
        if n > MAX_ROW || line.last() != Some(&b'\n') {
            return Err(INVALID.into());
        }
        idx.account(n)?;
        size += n;
        hash.update(&line);
        let cells: Vec<V> = serde_json::from_slice(&line).map_err(|_| INVALID)?;
        if cells.len() != count {
            return Err(INVALID.into());
        }
        let values = cells.into_iter().map(decode).collect::<Result<Vec<_>>>()?;
        insert
            .execute(params_from_iter(values))
            .map_err(|_| INVALID)?;
    }
    idx.record(key, hash);
    Ok(size)
}

// New copies must not inherit approval, live credentials, project write targets
// or execution privileges from a file selected in the restore dialog.
fn reset_access(db: &Connection) -> Result<()> {
    // The default CLI session belongs to the destination machine. In
    // particular a restored fallback with no API key would automatically
    // switch to that session on the first quota refresh. Keep only dedicated
    // member profiles, whose per-workspace sign-in directory starts empty.
    let mut billing = store::pref(db, "billing")?;
    if let Some(entries) = billing.as_object_mut() {
        entries.retain(|id, entry| {
            entry["mode"] == "member"
                && entry["isolated"] == true
                && uuid::Uuid::parse_str(id).is_ok()
        });
        store::save_pref(db, "billing", &billing)?;
    } else {
        db.execute("DELETE FROM prefs WHERE name='billing'", [])
            .map_err(err)?;
    }
    db.execute_batch(
        r#"
        UPDATE profiles SET remember=0;
        UPDATE profile_options SET options=CASE WHEN json_valid(options)
            THEN json_remove(options,'$.envKey') ELSE '{}' END;
        UPDATE projects SET root='';
        UPDATE jobs SET enabled=0;
        UPDATE chat_outbox SET reason='备份恢复后需手动确认';
        DELETE FROM prefs WHERE name IN ('proxy','approval');
        DELETE FROM model_capabilities;
        DELETE FROM code_reviews;
        UPDATE agent_runs SET root='',approval='ask';
        "#,
    )
    .map_err(|_| INVALID)?;
    Ok(())
}
pub(super) fn rebind_web(db: &Connection) -> Result<()> {
    let mut stmt = db
        .prepare(
            "SELECT a.mid,m.chat,a.project,coalesce(e.profile,'')
           FROM agent_runs a JOIN messages m ON a.mid=m.id
           LEFT JOIN extras e ON e.mid=a.mid WHERE a.mode='web'",
        )
        .map_err(err)?;
    let mut rows = stmt.query([]).map_err(err)?;
    while let Some(row) = rows.next().map_err(err)? {
        let mid: i64 = row.get(0).map_err(err)?;
        let name = |i: usize| row.get::<_, String>(i).map_err(err);
        let root = crate::web_tasks::root(db, &name(1)?, &name(2)?, &name(3)?, true)?;
        db.execute(
            "UPDATE agent_runs SET root=? WHERE mid=?",
            rusqlite::params![root.to_string_lossy(), mid],
        )
        .map_err(err)?;
    }
    Ok(())
}

pub(super) fn unpack(input: File, dir: &Path) -> Result<V> {
    crate::workspace_tools::ensure_single_link_file(&input)?;
    if input.metadata().map_err(err)?.len() > MAX_BYTES + MAX_INDEX {
        return Err(TOO_BIG.into());
    }
    let mut archive = ZipArchive::new(BufReader::new(input)).map_err(|_| INVALID)?;
    if archive.len() > MAX_ENTRIES + 1 {
        return Err(TOO_BIG.into());
    }
    let path = dir.join("workspace.sqlite3");
    File::create_new(&path).map_err(err)?;
    let mut db = store::connect(&path)?;
    store::setup(&db)?;
    let tables = schema(&db)?;
    let tx = db.transaction().map_err(err)?;
    // In this unpublished, newly created database only, replay finalized
    // children as history. The runtime dispatch trigger rejects even finished
    // children when their parent has ended. Foreign keys remain enforced at
    // commit, and setup below reinstalls the application's trigger before use.
    // Restore the migration markers from the snapshot in place of setup's seeds.
    tx.execute_batch(
        "PRAGMA defer_foreign_keys=ON;
         DROP TRIGGER require_running_child_parent;
         DELETE FROM prefs;",
    )
    .map_err(err)?;
    let mut idx = Index::default();
    let mut manifest = V::Null;
    let entries = archive.len();
    for i in 0..entries {
        let mut item = archive
            .by_index_with_options(i, ZipReadOptions::new().enforce_header_consistency(true))
            .map_err(|_| INVALID)?;
        let key = item.name().map_err(|_| INVALID)?.into_owned();
        crate::web_artifacts::validate(&key)?;
        let kind = item.unix_mode().unwrap_or(0) & 0o170000;
        if item.encrypted() || item.is_dir() || item.is_symlink() || !matches!(kind, 0 | 0o100000) {
            return Err(INVALID.into());
        }
        let length = item.size();
        if key == "manifest.json" {
            if i + 1 != entries || length > MAX_INDEX {
                return Err(INVALID.into());
            }
            let mut raw = Vec::new();
            item.take(MAX_INDEX + 1)
                .read_to_end(&mut raw)
                .map_err(err)?;
            if raw.len() as u64 != length {
                return Err(INVALID.into());
            }
            manifest = serde_json::from_slice(&raw).map_err(|_| INVALID)?;
            continue;
        }
        idx.start(&key)?;
        if length > MAX_BYTES - idx.bytes {
            return Err(TOO_BIG.into());
        }
        let actual = if let Some(table) = key
            .strip_prefix("rows/")
            .and_then(|s| s.strip_suffix(".jsonl"))
        {
            let cols = tables.get(table).ok_or(INVALID)?;
            read_table(&mut item, &tx, &mut idx, key.clone(), table, cols.len())?
        } else {
            let (folder, _) = key.split_once('/').ok_or(INVALID)?;
            if !FILE_DIRS.contains(&folder) {
                return Err(INVALID.into());
            }
            let path = dir.join(&key);
            fs::create_dir_all(path.parent().ok_or(INVALID)?).map_err(err)?;
            let out = File::create_new(path).map_err(err)?;
            idx.copy(&mut item, out, key)?
        };
        if actual != length {
            return Err(INVALID.into());
        }
    }
    if manifest["format"] != FORMAT
        || manifest["schema"] != json!(tables)
        || manifest["entries"] != json!(idx.files)
        || tables
            .keys()
            .any(|n| !idx.files.contains_key(&format!("rows/{n}.jsonl")))
    {
        return Err(INVALID.into());
    }
    reset_access(&tx)?;
    tx.commit().map_err(|_| INVALID)?;
    store::setup(&db)?;
    if db
        .query_row("PRAGMA integrity_check(1)", [], |r| r.get::<_, String>(0))
        .map_err(err)?
        != "ok"
    {
        return Err(INVALID.into());
    }
    let chats: i64 = db
        .query_row("SELECT count(*) FROM chats", [], |r| r.get(0))
        .map_err(err)?;
    Ok(json!({"chats":chats,"files":idx.files.len()-tables.len()}))
}
