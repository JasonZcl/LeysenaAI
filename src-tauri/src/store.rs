use rusqlite::{params, Connection, OptionalExtension, Params};
use serde_json::{json, Value as V};
use std::{collections::HashSet, path::Path, time::Duration};
use uuid::Uuid;

pub type Result<T> = std::result::Result<T, String>;
pub fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
pub fn id() -> String {
    Uuid::new_v4().to_string()
}
pub fn now() -> i64 {
    chrono::Utc::now().timestamp_millis()
}
pub fn text<'a>(v: &'a V, k: &str) -> &'a str {
    v[k].as_str().unwrap_or("")
}
pub fn name(v: &V) -> Result<String> {
    let s = text(v, "name").trim();
    if s.is_empty() || s.chars().count() > 120 {
        return Err("名称长度为 1 至 120 个字符".into());
    }
    Ok(s.into())
}
pub fn connect(p: &Path) -> Result<Connection> {
    let db = Connection::open(p).map_err(err)?;
    db.busy_timeout(Duration::from_secs(8)).map_err(err)?;
    db.execute_batch("PRAGMA foreign_keys=ON; PRAGMA synchronous=NORMAL;")
        .map_err(err)?;
    Ok(db)
}
pub fn setup(db: &Connection) -> Result<()> {
    // SQLite requires journal mode changes to happen outside a transaction.
    db.execute_batch("PRAGMA journal_mode=WAL;").map_err(err)?;
    let tx = db.unchecked_transaction().map_err(err)?;
    setup_workspace(&tx)?;
    tx.commit().map_err(err)
}

fn setup_workspace(db: &rusqlite::Transaction<'_>) -> Result<()> {
    db.execute_batch("
 CREATE TABLE IF NOT EXISTS profiles(id TEXT PRIMARY KEY,name TEXT,protocol TEXT,url TEXT,model TEXT,remember INTEGER);
 CREATE TABLE IF NOT EXISTS folders(id TEXT PRIMARY KEY,name TEXT,kind TEXT,instructions TEXT);
 CREATE TABLE IF NOT EXISTS chats(id TEXT PRIMARY KEY,title TEXT,updated INTEGER,pinned INTEGER DEFAULT 0,folder TEXT,profile TEXT);
 CREATE INDEX IF NOT EXISTS recent ON chats(pinned DESC,updated DESC);
 CREATE TABLE IF NOT EXISTS messages(id INTEGER PRIMARY KEY,chat TEXT REFERENCES chats(id) ON DELETE CASCADE,
 user INTEGER,body TEXT,created INTEGER,model TEXT,state TEXT,notice TEXT,workflow INTEGER,files TEXT DEFAULT '[]',images TEXT DEFAULT '[]',
 favorite INTEGER DEFAULT 0, input INTEGER, output INTEGER,elapsed INTEGER);
 CREATE INDEX IF NOT EXISTS unfinished ON messages(state) WHERE state='running'; CREATE INDEX IF NOT EXISTS by_chat ON messages(chat,id);
 CREATE INDEX IF NOT EXISTS by_role ON messages(user,id DESC);
 CREATE TABLE IF NOT EXISTS library(id TEXT PRIMARY KEY, name TEXT,body TEXT,created INTEGER);
 CREATE INDEX IF NOT EXISTS by_import ON library(created DESC);
 CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,name TEXT,prompt TEXT,profile TEXT,workflow INTEGER,repeat TEXT,at INTEGER,enabled INTEGER,last_chat TEXT);
 CREATE TABLE IF NOT EXISTS edits(message INTEGER REFERENCES messages(id) ON DELETE CASCADE,revision INTEGER,body TEXT,created INTEGER,PRIMARY KEY(message,revision));
 CREATE TABLE IF NOT EXISTS prefs(name TEXT PRIMARY KEY, value TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY REFERENCES folders(id) ON DELETE CASCADE,root TEXT DEFAULT '',docs TEXT DEFAULT '[]',recent INTEGER DEFAULT 0);
 CREATE TABLE IF NOT EXISTS groups(chat TEXT PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE,folder TEXT REFERENCES folders(id) ON DELETE CASCADE);
 CREATE TABLE IF NOT EXISTS plans(id TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,minutes INTEGER,delivery TEXT,docs TEXT,tool TEXT);
 CREATE TABLE IF NOT EXISTS bindings(job TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,model TEXT,service TEXT,service_model TEXT);
 CREATE TABLE IF NOT EXISTS job_search_queries(job TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,query TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS runs(id INTEGER PRIMARY KEY,job TEXT,title TEXT,started INTEGER,mid INTEGER,error TEXT);
 CREATE INDEX IF NOT EXISTS by_run_message ON runs(mid);
 CREATE INDEX IF NOT EXISTS by_run_job ON runs(job,mid);
 CREATE TRIGGER IF NOT EXISTS protect_running_job BEFORE DELETE ON jobs
 WHEN EXISTS (SELECT 1 FROM runs r JOIN messages m ON m.id=r.mid WHERE r.job=OLD.id AND m.state='running')
 BEGIN SELECT RAISE(ABORT,'所选计划正在运行，请完成或停止后再删除'); END;
 CREATE TABLE IF NOT EXISTS extras(mid INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,tool TEXT DEFAULT '',title TEXT DEFAULT '',category TEXT DEFAULT '',trashed INTEGER DEFAULT 0,media TEXT DEFAULT '[]',downloads TEXT DEFAULT '[]',profile TEXT DEFAULT '');
 CREATE TABLE IF NOT EXISTS artifact_folders(name TEXT PRIMARY KEY COLLATE NOCASE);
 CREATE TABLE IF NOT EXISTS filed_artifacts(mid INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE);
 CREATE TABLE IF NOT EXISTS ledger(id TEXT PRIMARY KEY,mid INTEGER,created INTEGER,profile TEXT,provider TEXT,model TEXT,tool TEXT,input INTEGER,cached INTEGER,output INTEGER,cost REAL);
 CREATE INDEX IF NOT EXISTS ledger_time ON ledger(created);
 CREATE INDEX IF NOT EXISTS ledger_message ON ledger(mid);
 CREATE TABLE IF NOT EXISTS ledger_fees(ledger_id TEXT PRIMARY KEY REFERENCES ledger(id) ON DELETE CASCADE,amount REAL NOT NULL CHECK(amount>0));
 CREATE TABLE IF NOT EXISTS snippets(id INTEGER PRIMARY KEY AUTOINCREMENT,mid INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,ordinal INTEGER,filename TEXT,body TEXT,title TEXT,category TEXT,favorite INTEGER,trashed INTEGER,UNIQUE(mid,ordinal));
 CREATE TABLE IF NOT EXISTS cloud(profile TEXT,container TEXT,file TEXT,data BLOB,PRIMARY KEY(profile,container,file));
 CREATE TABLE IF NOT EXISTS archive(mid INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,name TEXT,data BLOB);
 ").map_err(err)?;
    db.execute_batch(include_str!("upgrade.sql")).map_err(err)?;
    db.execute(
        "UPDATE messages SET state='stopped', notice=CASE
           WHEN EXISTS(SELECT 1 FROM reply_checkpoints WHERE mid=messages.id)
             THEN '上次运行被中断，已保留部分回复'
           ELSE '上次运行被中断' END WHERE state='running'",
        [],
    )
    .map_err(err)?;
    crate::stock::migrate_legacy(db)?;
    crate::snippets::upgrade(db)?;
    sync_artifact_folders(db)
}
fn sync_artifact_folders(db: &Connection) -> Result<()> {
    db.execute_batch(
        "INSERT OR IGNORE INTO artifact_folders SELECT category FROM extras WHERE category<>'';
      INSERT OR IGNORE INTO artifact_folders SELECT category FROM snippets WHERE category<>'';
      INSERT OR IGNORE INTO filed_artifacts SELECT mid FROM extras WHERE category<>'';",
    )
    .map_err(err)
}
fn artifact_folder_name(value: &str) -> Result<&str> {
    let name = value.trim();
    if name.is_empty() || name.chars().count() > 100 || name.chars().any(char::is_control) {
        return Err("文件夹名称需要 1 至 100 个字符，不能包含控制字符".into());
    }
    Ok(name)
}
pub(crate) fn import_artifact_folders(db: &Connection, index: &V) -> Result<()> {
    for value in index["folders"]
        .as_array()
        .into_iter()
        .flatten()
        .take(10000)
    {
        if let Some(value) = value.as_str() {
            if let Ok(name) = artifact_folder_name(value) {
                db.execute("INSERT OR IGNORE INTO artifact_folders VALUES(?)", [name])
                    .map_err(err)?;
            }
        }
    }
    Ok(())
}
pub fn list(db: &Connection, sql: &str, p: impl Params) -> Result<V> {
    let mut stmt = db.prepare(sql).map_err(err)?;
    let keys = stmt.column_names().map(str::to_owned).collect::<Vec<_>>();
    let mut rows = stmt.query(p).map_err(err)?;
    let mut data = Vec::new();
    while let Some(row) = rows.next().map_err(err)? {
        let mut item = json!({});
        for (i, k) in keys.iter().enumerate() {
            use rusqlite::types::ValueRef::*;
            item[k] = match row.get_ref(i).map_err(err)? {
                Null => V::Null,
                Integer(n) => n.into(),
                Real(n) => n.into(),
                Text(t) => String::from_utf8_lossy(t).into_owned().into(),
                Blob(_) => return Err("不支持的字段类型".into()),
            }
        }
        data.push(item);
    }
    Ok(V::Array(data))
}
fn validate_job_references(
    db: &Connection,
    project: &str,
    delivery: &str,
    docs: &str,
) -> Result<()> {
    if !project.is_empty()
        && !db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM projects WHERE id=?)",
                [project],
                |r| r.get::<_, bool>(0),
            )
            .map_err(err)?
    {
        return Err("关联项目不存在，请重新编辑计划".into());
    }
    if !delivery.is_empty() && !chat_exists(db, delivery)? {
        return Err("结果接收会话已删除，请重新绑定".into());
    }
    let expected = serde_json::from_str::<Vec<String>>(docs)
        .map_err(|_| "计划引用资料格式无效，请重新编辑")?;
    if expected.len() > 4 || expected.iter().any(|id| id.trim().is_empty()) {
        return Err("请重新选择计划引用的资料，最多可引用 4 份".into());
    }
    if !expected.is_empty() {
        let found = db
            .query_row(
                "SELECT count(*) FROM library WHERE id IN (SELECT value FROM json_each(?))",
                [docs],
                |r| r.get::<_, i64>(0),
            )
            .map_err(err)?;
        if found != expected.len() as i64 {
            return Err("引用资料已删除或重复，请重新选择".into());
        }
    }
    Ok(())
}

fn job_schedule(at: i64, repeat: &str, minutes: i64, enabled: bool) -> Result<i64> {
    if at <= 0
        || chrono::DateTime::from_timestamp_millis(at).is_none()
        || !matches!(repeat, "once" | "daily" | "weekdays" | "weekly" | "interval")
        || (repeat == "interval" && !(1..=525600).contains(&minutes))
    {
        return Err("请检查计划的执行时间、周期和间隔".into());
    }
    let current = now();
    if !enabled || at > current {
        return Ok(at);
    }
    let next = if repeat == "interval" {
        crate::runner::interval(at, current, minutes)
    } else {
        crate::runner::next(at, repeat, current)
    };
    next.filter(|time| {
        *time > current && chrono::DateTime::from_timestamp_millis(*time).is_some()
    })
    .ok_or_else(|| "请为启用的计划选择有效的未来执行时间".to_owned())
}

// Resolve the effective tool account both on save and when resuming an
// existing plan. No credentials are read from the vault in the editor.
fn job_search<'a>(
    db: &Connection,
    session: &HashSet<String>,
    service: &str,
    standalone: bool,
    prompt: &str,
    query: &'a str,
) -> Result<Option<&'a str>> {
    let billing = pref(db, "billing")?;
    let rows = list(
        db,
        "SELECT p.id,p.protocol,p.url,p.remember,json_extract(o.options,'$.envKey') envKey
         FROM profiles p LEFT JOIN profile_options o ON o.profile=p.id AND json_valid(o.options)
         WHERE p.id=?",
        [service],
    )?;
    let p = &rows[0];
    let mode = text(&billing[service], "mode");
    crate::tool_providers::member_tool(
        mode,
        mode == "fallback" && !crate::model::api_configured(p, session),
        "search",
        standalone,
    )?;
    if p["protocol"] == "chat" && crate::tool_providers::vendor(text(p, "url")) == "kimi" {
        if !query.trim().is_empty() {
            return Ok(Some(crate::media::search_query(query)?));
        }
        crate::media::search_query(prompt)?;
    }
    Ok(None)
}

fn resume(db: &Connection, key: &str, session: &HashSet<String>) -> Result<usize> {
    let rows = list(
        db,
        "SELECT j.*,p.minutes,p.delivery,p.docs,p.tool,x.project,x.locked,
                b.model,b.service,b.service_model,(SELECT query FROM job_search_queries WHERE job=j.id) searchQuery
         FROM jobs j LEFT JOIN plans p ON p.id=j.id
         LEFT JOIN job_context x ON x.job=j.id
         LEFT JOIN bindings b ON b.job=j.id WHERE j.id=?",
        [key],
    )?;
    let job = &rows[0];
    if job.is_null() || job["locked"] == 1 {
        return Err("请先编辑计划并确认模型和服务".into());
    }
    let prompt = text(job, "prompt").trim();
    if prompt.is_empty() || prompt.chars().count() > 128000 {
        return Err("请重新编辑计划的任务要求".into());
    }
    // Only explicitly migrated quote jobs can run without model bindings.
    if !crate::stock::is_job(db, key)? {
        let available = db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM profiles p JOIN profiles s ON s.id=?2
                 WHERE p.id=?1 AND p.protocol<>'acp' AND s.protocol<>'acp')",
                params![text(job, "profile"), text(job, "service")],
                |r| r.get::<_, bool>(0),
            )
            .map_err(err)?;
        if !available
            || !crate::model::valid_model(text(job, "model"))
            || !crate::model::valid_model(text(job, "service_model"))
        {
            return Err("请重新绑定计划的模型和服务".into());
        }
        if job["tool"] == "search" {
            job_search(
                db,
                session,
                text(job, "service"),
                job["profile"] == job["service"] && job["model"] == job["service_model"],
                prompt,
                text(job, "searchQuery"),
            )?;
        }
    }
    let docs = match &job["docs"] {
        V::Null => "[]",
        V::String(value) => value.as_str(),
        _ => return Err("计划引用资料格式无效，请重新编辑".into()),
    };
    validate_job_references(db, text(job, "project"), text(job, "delivery"), docs)?;
    let minutes = if job["minutes"].is_null() {
        5
    } else {
        job["minutes"].as_i64().ok_or("请检查执行间隔")?
    };
    let at = job_schedule(
        job["at"].as_i64().unwrap_or_default(),
        text(job, "repeat"),
        minutes,
        true,
    )?;
    db.execute(
        "UPDATE jobs SET enabled=1,at=? WHERE id=?",
        params![at, key],
    )
    .map_err(err)
}
fn set_chat_selection(db: &Connection, a: &V) -> Result<usize> {
    let selection = crate::model::selection(a)?;
    db.execute(
        "INSERT INTO chat_options SELECT id,?1 FROM chats WHERE id=?2 AND profile=?3
         ON CONFLICT(chat) DO UPDATE SET options=excluded.options",
        params![selection.to_string(), text(a, "id"), text(a, "profile")],
    )
    .map_err(err)
}

fn move_chat(tx: &rusqlite::Transaction<'_>, a: &V) -> Result<()> {
    let key = text(a, "id");
    let folder = text(a, "folder");
    let secondary = text(a, "secondary");
    let moved = tx
        .execute(
            "UPDATE chats SET folder=?1 WHERE id=?2 AND (?1='' OR EXISTS(SELECT 1 FROM folders WHERE id=?1))",
            params![folder, key],
        )
        .map_err(err)?;
    if moved != 1 {
        return Err("会话或目标项目、分组已不存在，请刷新后重试".into());
    }
    if secondary.is_empty() {
        tx.execute("DELETE FROM groups WHERE chat=?", [key])
            .map_err(err)?;
    } else {
        let joined = tx
            .execute(
                "INSERT INTO groups(chat,folder) SELECT ?1,id FROM folders WHERE id=?2 AND kind='group'
                 AND EXISTS(SELECT 1 FROM folders WHERE id=?3 AND kind='project')
                 ON CONFLICT(chat) DO UPDATE SET folder=excluded.folder",
                params![key, secondary, folder],
            )
            .map_err(err)?;
        if joined != 1 {
            return Err("目标项目或附加分组无效，请重新选择".into());
        }
    }
    Ok(())
}

const CHAT_FIELDS: &str = "c.*,CASE WHEN json_valid(o.options) THEN json_extract(o.options,'$.model') END fixedModel,
    CASE WHEN json_valid(o.options) THEN json_extract(o.options,'$.reasoningEffort') END reasoningEffort,
    CASE WHEN json_valid(o.options) THEN json_extract(o.options,'$.serviceTier') END serviceTier,
    CASE WHEN json_valid(o.options) THEN json_extract(o.options,'$.gatewayOptions') END gatewayOptions,
    (SELECT folder FROM groups WHERE chat=c.id) secondary";

fn chat_page(db: &Connection, a: &V, folder: &str, term: &str, offset: i64) -> Result<V> {
    let limit = a["limit"].as_i64().unwrap_or(50).clamp(1, 500);
    let cols = format!(
        "SELECT {CHAT_FIELDS},f.name AS folderName FROM chats c
         LEFT JOIN chat_options o ON o.chat=c.id LEFT JOIN folders f ON f.id=c.folder"
    );
    let order = "ORDER BY c.pinned DESC,c.updated DESC,c.id DESC LIMIT ? OFFSET ?";
    if !term.is_empty() {
        return list(
            db,
            &format!(
                "{cols} WHERE (?1='' OR c.folder=?1 OR EXISTS(
                SELECT 1 FROM groups WHERE chat=c.id AND folder=?1))
              AND (instr(lower(c.title),lower(?2)) OR instr(lower(f.name),lower(?2))
                OR EXISTS(SELECT 1 FROM groups g JOIN folders gf ON gf.id=g.folder
                          WHERE g.chat=c.id AND instr(lower(gf.name),lower(?2)))
                OR EXISTS(SELECT 1 FROM visible_chat_messages m
                          WHERE m.chat=c.id AND instr(lower(m.body),lower(?2))))
              {order}"
            ),
            params![folder, term, limit, offset],
        );
    }
    if !folder.is_empty() {
        // Seek directly into both membership indexes. A primary chat beyond
        // the requested prefix cannot enter the page by adding more candidates.
        // IN also de-duplicates legacy rows with both memberships.
        return list(
            db,
            &format!(
                "{cols} WHERE c.id IN (
                SELECT id FROM (
                    SELECT id FROM chats WHERE coalesce(folder,'')=?1
                    ORDER BY pinned DESC,updated DESC,id DESC LIMIT ?2
                )
                UNION ALL SELECT chat FROM groups WHERE folder=?1
             ) {order}"
            ),
            params![folder, offset.saturating_add(limit), limit, offset],
        );
    }
    let scope = if a["personal"] == true {
        "WHERE coalesce(c.folder,'')='' AND NOT EXISTS(SELECT 1 FROM groups WHERE chat=c.id)"
    } else {
        ""
    };
    list(
        db,
        &format!("{cols} {scope} {order}"),
        params![limit, offset],
    )
}

pub fn query(db: &mut Connection, a: &V) -> Result<V> {
    query_in_session(db, a, &HashSet::new())
}

pub fn query_in_session(db: &mut Connection, a: &V, session: &HashSet<String>) -> Result<V> {
    let op = text(a, "op");
    let key = text(a, "id");
    let term = text(a, "q").trim();
    let offset = a["offset"].as_i64().unwrap_or(0).max(0);
    let mid = a["mid"].as_i64().unwrap_or(-1);
    let changed;
    match op {
  "taskCleanup" | "saveTaskCleanup" | "cleanTasks" | "pinTask" => return crate::task_center::handle(db, a),
  "pref"=>return pref(db,key),
  "saveToolSettings"=>return save_tool_settings(db,a),
  "savePref"=>{
     if !matches!(key,"tools"|"prices"|"budgets"|"currency"|"billing"|"approval"|"services"|"subagentConcurrency")||a["value"].to_string().len()>PREF_LIMIT{return Err("设置无效".into())}
     save_pref(db,key,&a["value"])?;return Ok(V::Null)
  }
  "choices"=>{
    // Keep the original limit for callers that do not request a page.
    let limit=if a["offset"].as_i64().is_some(){50}else{300};
    return list(db,"SELECT c.id,coalesce(nullif(c.title,''),'未命名会话')||coalesce(' · '||f.name,'')||coalesce(' · '||g.name,'') title
      FROM chats c LEFT JOIN folders f ON f.id=c.folder LEFT JOIN groups s ON s.chat=c.id LEFT JOIN folders g ON g.id=s.folder
      WHERE ?1='' OR instr(lower(c.title),lower(?1)) OR instr(lower(f.name),lower(?1)) OR instr(lower(g.name),lower(?1))
      ORDER BY c.updated DESC,c.id DESC LIMIT ?2 OFFSET ?3",params![term,limit,offset])
  },
  "docChoices"=>return list(db,"SELECT id,name FROM library ORDER BY name",[]),
  "removeRun"=>{
    let tx=db.transaction().map_err(err)?;
    let run=a["run"].as_i64().ok_or("请选择运行记录")?;
    let deleted=tx.execute("DELETE FROM runs WHERE id=?1 AND job=?2 AND started=?3
      AND (mid IS NOT NULL OR error IS NOT NULL OR EXISTS(SELECT 1 FROM run_info WHERE run=?1 AND state IS NOT NULL))
      AND NOT EXISTS(SELECT 1 FROM messages WHERE id=runs.mid AND state IN ('running','paused','waiting','queued','pending'))
      AND NOT EXISTS(SELECT 1 FROM run_info WHERE run=?1 AND state IN ('running','paused','waiting','queued','pending'))
      AND mid IS ?4",params![run,key,a["started"].as_i64(),a["mid"].as_i64()]).map_err(err)?;
    if deleted!=1{return Err("该记录已变化或仍在运行".into())}
    if mid>0{
      tx.execute("INSERT INTO message_scope(mid,kind) SELECT ?1,'removed_run' WHERE NOT EXISTS(SELECT 1 FROM runs WHERE mid=?1)
        ON CONFLICT(mid) DO UPDATE SET kind='removed_run'",[mid]).map_err(err)?;
    }
    tx.commit().map_err(err)?;
    return Ok(V::Null)
  }
  "runs"=>{
    // Preserve the existing 200-row response for callers without pagination.
    let limit=if a["offset"].as_i64().is_some(){50}else{200};
    return list(db,"WITH history AS (
      SELECT r.*,m.chat,coalesce(i.elapsed,m.elapsed) elapsed,
        CASE WHEN m.state='running' AND m.chat IN(SELECT value FROM json_each(?2)) THEN 'paused'
             WHEN m.state IN ('running','paused') THEN m.state
             WHEN m.state IN ('waiting','queued','pending') THEN 'running'
             ELSE coalesce(i.state,m.state,CASE WHEN r.mid IS NULL AND r.error IS NULL THEN 'running' ELSE 'failed' END)
        END AS state,coalesce(nullif(r.error,''),m.notice) AS detail
      FROM runs r LEFT JOIN messages m ON m.id=r.mid LEFT JOIN run_info i ON i.run=r.id
      WHERE ?1='' OR r.job=?1
    ) SELECT * FROM history WHERE ?3='' OR state=?3 ORDER BY id DESC LIMIT ?4 OFFSET ?5",
      params![key,a["paused"].to_string(),text(a,"state"),limit,offset])
  },
  "ledger"=>return list(db,"SELECT date(created/1000,'unixepoch','localtime') day,
       profile,provider,model,tool,count(*) calls,
       count(CASE WHEN input IS NOT NULL AND output IS NOT NULL THEN 1 END) reported,
       sum(input+output) tokens,
       count(CASE WHEN (input IS NULL)<>(output IS NULL) THEN 1 END) partial,
       sum(CASE WHEN (input IS NULL)<>(output IS NULL) THEN coalesce(input,output) END) partialTokens,
       sum(CASE WHEN output IS NOT NULL THEN input END) input,
       sum(CASE WHEN input IS NOT NULL AND output IS NOT NULL THEN cached END) cached,
       sum(CASE WHEN input IS NOT NULL THEN output END) output,
       sum(coalesce(cost,f.amount)) cost,count(cost) priced,
       sum(f.amount) toolCost,count(CASE WHEN cost IS NULL THEN f.amount END) feeOnly
     FROM ledger LEFT JOIN ledger_fees f ON f.ledger_id=ledger.id
     WHERE created>=? AND created<? GROUP BY day,profile,provider,model,tool ORDER BY day",[a["from"].as_i64().unwrap_or(0),a["to"].as_i64().unwrap_or(i64::MAX)]),
  "pendingOriginals"=>return list(db,"SELECT m.id,m.workflow,m.body FROM archive_queue q JOIN messages m ON m.id=q.mid ORDER BY m.id",[]),
  "saveOriginal"=>{
    use base64::{engine::general_purpose::STANDARD,Engine};
    let tx=db.transaction().map_err(err)?;
    let bytes=STANDARD.decode(text(a,"encoded")).map_err(err)?;
    if bytes.is_empty()||bytes.len()>40*1024*1024{return Err("原件大小无效".into())}
    let ext=match a["workflow"].as_i64(){Some(4)=>"pptx",Some(5)=>"docx",Some(6)=>"xlsx",Some(7)=>"pdf",Some(8)=>"csv",_=>return Err("原件格式无效".into())};
    changed=tx.execute("INSERT OR IGNORE INTO archive SELECT m.id,?,? FROM archive_queue q JOIN messages m ON m.id=q.mid WHERE m.id=? AND m.workflow=? AND m.body=?",params![format!("成果-{mid}.{ext}"),bytes,mid,a["workflow"].as_i64(),text(a,"body")]).map_err(err)?;
    if changed>0{tx.execute("DELETE FROM archive_queue WHERE mid=?",[mid]).map_err(err)?;}
    tx.commit().map_err(err)?;
  }
  "saveAnalysis"=>{
    use base64::{engine::general_purpose::STANDARD,Engine};
    let bytes=STANDARD.decode(text(a,"encoded")).map_err(err)?;
    if bytes.is_empty()||bytes.len()>32*1024*1024{return Err("文件大小无效".into())}
    let ordinal=a["ordinal"].as_i64().ok_or("请指定文件")?;
    let tx=db.transaction().map_err(err)?;
    let items=list(&tx,"SELECT downloads FROM extras WHERE mid=?",[mid])?;
    let files:V=serde_json::from_str(text(&items[0],"downloads")).map_err(err)?;
    let file=&files[ordinal as usize];
    if file.is_null()||file!=&a["file"]{return Err("分析文件已变化".into())}
    let name=text(file,"name").rsplit(['/','\\']).next().unwrap_or("");
    if name.len()>512||!matches!(name.rsplit_once('.').map(|(_,ext)|ext.to_lowercase()).as_deref(),Some("csv"|"tsv"|"md"|"txt"|"docx"|"xlsx"|"pptx"|"pdf"|"json"|"png"|"jpg"|"webp"|"zip")){return Err("该格式请使用批量 ZIP 导出".into())}
    let existing:Option<i64>=tx.query_row("SELECT mid FROM analysis_files WHERE source=? AND ordinal=?",params![mid,ordinal],|r|r.get(0)).optional().map_err(err)?;
    let child=if let Some(k)=existing{k}else{
        tx.execute("INSERT INTO messages(chat,user,body,created,model,state,notice) SELECT chat,0,?, ?,model,'done','' FROM messages WHERE id=?",params![name,now(),mid]).map_err(err)?;
        let k=tx.last_insert_rowid();
        tx.execute("INSERT INTO analysis_files VALUES(?,?,?)",params![mid,ordinal,k]).map_err(err)?;
        tx.execute("INSERT INTO message_scope(mid,kind,source) VALUES(?,'file',?)",params![k,mid]).map_err(err)?;
        tx.execute("INSERT INTO extras(mid,tool,title) VALUES(?,'analysisFile',?)",params![k,name]).map_err(err)?;
        k
    };
    tx.execute("INSERT INTO file_versions SELECT ?1,coalesce(max(revision),0)+1,?2,?3 FROM file_versions WHERE mid=?1 HAVING NOT EXISTS(SELECT 1 FROM archive WHERE mid=?1 AND data=?2)",params![child,bytes,now()]).map_err(err)?;
    tx.execute("INSERT OR REPLACE INTO archive VALUES(?,?,?)",params![child,name,bytes]).map_err(err)?;
    tx.commit().map_err(err)?;
    return Ok(child.into())
  }
  "fileVersions"=>return list(db,"SELECT revision,created FROM file_versions WHERE mid=? ORDER BY revision DESC",[mid]),
  "replaceFile"=>{
    use base64::{engine::general_purpose::STANDARD,Engine};
    let bytes=STANDARD.decode(text(a,"encoded")).map_err(err)?;
    if bytes.is_empty()||bytes.len()>32*1024*1024{return Err("文件大小无效".into())}
    let tx=db.transaction().map_err(err)?;
    changed=tx.execute("UPDATE archive SET data=? WHERE mid=? AND name=? AND EXISTS(SELECT 1 FROM analysis_files WHERE mid=archive.mid)",params![bytes,mid,text(a,"name")]).map_err(err)?;
    if changed>0{tx.execute("INSERT INTO file_versions SELECT ?1,max(revision)+1,?2,?3 FROM file_versions WHERE mid=?1",params![mid,bytes,now()]).map_err(err)?;}
    tx.commit().map_err(err)?;
  }
  "restoreFile"=>{
    let tx=db.transaction().map_err(err)?;
    changed=tx.execute("UPDATE archive SET data=(SELECT data FROM file_versions WHERE mid=?1 AND revision=?2) WHERE mid=?1 AND EXISTS(SELECT 1 FROM file_versions WHERE mid=?1 AND revision=?2)",params![mid,a["revision"].as_i64()]).map_err(err)?;
    if changed>0{tx.execute("INSERT INTO file_versions SELECT ?1,max(revision)+1,(SELECT data FROM archive WHERE mid=?1),?2 FROM file_versions WHERE mid=?1",params![mid,now()]).map_err(err)?;}
    tx.commit().map_err(err)?;
  }
  "media"=>return list(db,"SELECT media,downloads,profile FROM extras WHERE mid=?",[mid]),
  "categories"=>{
    sync_artifact_folders(db)?;
    return list(db,"SELECT name AS category FROM artifact_folders ORDER BY name",[])
  }
  "artifactFolder"=>{
    let tx=db.transaction().map_err(err)?;
    sync_artifact_folders(&tx)?;
    let action=text(a,"action");
    let replacement=if action=="delete"{""}else{artifact_folder_name(text(a,"name"))?};
    let previous=text(a,"previous");
    if !matches!(action,"create"|"rename"|"delete"){return Err("未知的文件夹操作".into())}
    if action!="create" && !tx.query_row("SELECT EXISTS(SELECT 1 FROM artifact_folders WHERE name=?)",[previous],|r|r.get::<_,bool>(0)).map_err(err)?{
      return Err("文件夹已移除，请刷新后重试".into())
    }
    if action!="delete" && tx.query_row("SELECT EXISTS(SELECT 1 FROM artifact_folders WHERE name=?1 AND (?2='create' OR name<>?3 COLLATE NOCASE))",params![replacement,action,previous],|r|r.get::<_,bool>(0)).map_err(err)?{
      return Err("已有同名文件夹".into())
    }
    if action=="create" {
      tx.execute("INSERT INTO artifact_folders VALUES(?)",[replacement]).map_err(err)?;
    }else{
      tx.execute("UPDATE extras SET category=?1 WHERE category=?2 COLLATE NOCASE",params![replacement,previous]).map_err(err)?;
      tx.execute("UPDATE snippets SET category=?1 WHERE category=?2 COLLATE NOCASE",params![replacement,previous]).map_err(err)?;
      if action=="delete"{tx.execute("DELETE FROM artifact_folders WHERE name=?",[previous]).map_err(err)?;}
      else{tx.execute("UPDATE artifact_folders SET name=? WHERE name=?",params![replacement,previous]).map_err(err)?;}
    }
    tx.commit().map_err(err)?;
    return Ok(V::Null)
  }
  "organize"=>{
    let tx=db.transaction().map_err(err)?;
    sync_artifact_folders(&tx)?;
    let category=a["category"].as_str().map(|v|if v.trim().is_empty(){Ok("")}else{artifact_folder_name(v)}).transpose()?;
    if let Some(name)=category.filter(|v|!v.is_empty()) {
      tx.execute("INSERT OR IGNORE INTO artifact_folders VALUES(?)",[name]).map_err(err)?;
    }
    for v in a["ids"].as_array().ok_or("请选择成果")? {
      let m=v.as_i64().ok_or("无效记录")?;
      if m< -1{
      tx.execute("UPDATE snippets SET title=coalesce(?1,title),category=coalesce(?2,category),trashed=coalesce(?3,trashed) WHERE id=-?4-1",params![a["title"].as_str(),category,a["trashed"].as_bool(),m]).map_err(err)?;
      continue;
      }
      tx.execute("INSERT OR IGNORE INTO extras(mid) SELECT id FROM messages WHERE id=? AND user=0",[m]).map_err(err)?;
      tx.execute("UPDATE extras SET title=coalesce(?1,title),category=coalesce(?2,category),trashed=coalesce(?3,trashed) WHERE mid=?4",params![a["title"].as_str(),category,a["trashed"].as_bool(),m]).map_err(err)?;
    }
    sync_artifact_folders(&tx)?;
    tx.commit().map_err(err)?;return Ok(V::Null)
  }
  "membership"=>return list(db,"SELECT c.folder,coalesce(g.folder,'') AS secondary FROM chats c LEFT JOIN groups g ON g.chat=c.id WHERE c.id=?",[key]),
  "bindPlans"=>{
    let tx=db.transaction().map_err(err)?;
    let ids=a["ids"].as_array().filter(|v|!v.is_empty()).ok_or("请选择计划")?;
    let dest=if key.is_empty()&&a["remove"]!=true{
      let dest=id();tx.execute("INSERT INTO chats VALUES(?,'定时任务播报',?,0,coalesce((SELECT id FROM folders WHERE id=?),''),'')",params![dest,now(),text(a,"folder")]).map_err(err)?;dest
    }else if chat_exists(&tx,key)?{key.to_owned()}else{return Err("目标会话不存在".into())};
    for item in ids{
      let jid=item.as_str().ok_or("无效计划")?;
      if let Some(expected)=a.get("expected"){
        let old=&expected[jid];
        if !tx.query_row("SELECT EXISTS(SELECT 1 FROM jobs j LEFT JOIN plans p ON p.id=j.id WHERE j.id=? AND j.name=? AND coalesce(p.delivery,'')=?)",
           params![jid,text(old,"name"),text(old,"delivery")],|r|r.get::<_,bool>(0)).map_err(err)?{
             return Err("计划名称或接收会话已变更，请重新打开后核对".into())
        }
      }
      let n=if a["remove"]==true{
       tx.execute("DELETE FROM jobs WHERE id=?1 AND EXISTS(SELECT 1 FROM plans WHERE id=?1 AND delivery=?2)",params![jid,dest])
      }else{
       tx.execute("INSERT INTO plans(id,minutes,delivery,docs,tool) SELECT id,5,?2,'[]','' FROM jobs WHERE id=?1 ON CONFLICT(id) DO UPDATE SET delivery=excluded.delivery",params![jid,dest])
      }.map_err(err)?;
      if n!=1{return Err("计划已删除或不属于此会话".into())}
    }
    tx.commit().map_err(err)?;return Ok(dest.into())
  }
  "jobBatch"=>{
    let tx=db.transaction().map_err(err)?;
    let selected=a["ids"].as_array().filter(|v|!v.is_empty()).ok_or("请选择计划")?;
    let mut skipped=vec![];
    for item in selected{
      let k=item.as_str().ok_or("无效计划")?;
      match text(a,"mode") {
       "remove"=>tx.execute("DELETE FROM jobs WHERE id=?",[k]),
       "resume"=>{
         if tx.query_row("SELECT EXISTS(SELECT 1 FROM jobs WHERE id=? AND enabled=1)",[k],|r|r.get::<_,bool>(0)).map_err(err)?{continue}
         let expired=tx.query_row("SELECT EXISTS(SELECT 1 FROM jobs WHERE id=? AND enabled=0 AND repeat='once' AND at<=?)",params![k,now()],|r|r.get::<_,bool>(0)).map_err(err)?;
         if expired {skipped.push(k);}else{resume(&tx,k,session)?;}
         continue
       },
       "pause"=>tx.execute("UPDATE jobs SET enabled=0 WHERE id=?",[k]),
       _=>return Err("未知操作".into())
      }.map_err(err)?;
    }
    if skipped.len()==selected.len(){return Err("单次计划已过期，请先重新设置时间".into())}
    tx.commit().map_err(err)?;return Ok(json!({"skipped":skipped}))
  }
  "overview"=>{
   let billing=pref(db,"billing")?;
   let tools=pref(db,"tools")?;
   let mut profiles=list(db,"SELECT p.*,
    json_extract(o.options,'$.access') access,json_extract(o.options,'$.family') family,
    json_extract(o.options,'$.requestStreamUsage') requestStreamUsage,json_extract(o.options,'$.envKey') envKey,
    json_extract(o.options,'$.serviceTier') serviceTier,json_extract(o.options,'$.reasoningEffort') reasoningEffort
    FROM profiles p LEFT JOIN profile_options o ON o.profile=p.id AND json_valid(o.options)
    ORDER BY p.rowid",[])?;
   for p in profiles.as_array_mut().into_iter().flatten(){
       let mode=text(&billing[text(p,"id")],"mode");
       p["member"]=i64::from(mode=="member").into();
       if mode=="fallback" && !crate::model::api_configured(p,session) {
           p["memberToolsOnly"]=true.into();
       }
   }
   return Ok(json!({
   "profiles":profiles,
   "folders":list(db,"SELECT f.*,p.root,p.docs,p.recent FROM folders f LEFT JOIN projects p ON p.id=f.id ORDER BY f.name",[])?,
   "searchService":text(&tools["search"],"id"),
   "searchModel":text(&tools["search"],"model"),
   "jobs":list(db,"SELECT j.*,p.minutes,p.delivery,p.docs,p.tool,x.project,x.locked,b.model fixedModel,b.service,b.service_model,(SELECT query FROM job_search_queries WHERE job=j.id) searchQuery,EXISTS(SELECT 1 FROM legacy_quote_jobs q WHERE q.job=j.id AND q.prompt=j.prompt) quoteJob FROM jobs j LEFT JOIN plans p ON p.id=j.id LEFT JOIN job_context x ON x.job=j.id LEFT JOIN bindings b ON b.job=j.id ORDER BY at",[])?,
  }))},
  "chats"=>return chat_page(db,a,key,term,offset),
  "chat"=>return list(db,&format!("SELECT {CHAT_FIELDS} FROM chats c LEFT JOIN chat_options o ON o.chat=c.id WHERE c.id=?"),[key]),
  "chatMatches"=>{
   if term.is_empty(){return Ok(json!([]))}
   if term.chars().count()>128 {return Err("搜索内容过长".into())}
   return list(db,"SELECT id,user,created,substr(body,max(1,pos-24),min(24,pos-1)) AS prefix,
    substr(body,pos,length(?2)) AS hit,substr(body,pos+length(?2),64) AS suffix
    FROM (SELECT id,user,created,body,instr(lower(body),lower(?2)) AS pos
      FROM visible_chat_messages WHERE chat=?1)
    WHERE pos>0 ORDER BY id DESC LIMIT 50 OFFSET ?3",params![key,term,offset])
  }
  "messages"=>{
   let after=a["after"].as_i64();
   // Bound a forward/centered page using visible IDs in this chat. IDs can be
   // interleaved with other chats and hidden analysis results.
   let before=if let Some(start)=after.or_else(||a["around"].as_i64()){
    let (lower,step)=if after.is_some(){(start.saturating_add(1),40)}else{(start,20)};
    db.query_row("SELECT id FROM visible_chat_messages WHERE chat=? AND id>=? ORDER BY id LIMIT 1 OFFSET ?",
     params![key,lower,step],|r|r.get::<_,i64>(0)).optional().map_err(err)?.unwrap_or(i64::MAX)
   }else{a["before"].as_i64().unwrap_or(i64::MAX)};
   // One extra visible row distinguishes a full final page without another query.
   let mut page=list(db,"SELECT * FROM (SELECT id,user,body,created,model,state,notice,workflow,coalesce((SELECT m.favorite FROM message_scope s JOIN messages m ON m.id=s.source WHERE s.mid=messages.id AND s.kind='delivery'),favorite) favorite,input,output,elapsed,
    CASE WHEN user=0 THEN (SELECT count(*) FROM ledger WHERE mid=messages.id) END usageCalls,
    CASE WHEN user=0 AND (input IS NULL OR output IS NULL) THEN
      (SELECT sum(coalesce(input+output,input,output)) FROM ledger WHERE mid=messages.id) END knownTokens,
    (SELECT source FROM message_scope WHERE mid=messages.id AND kind='delivery') source,
    (SELECT receipt FROM code_reviews WHERE mid=messages.id) reviewId,
    CASE WHEN state IN ('failed','stopped') AND user=0 THEN
      EXISTS(SELECT 1 FROM extras x JOIN chats c ON c.id=messages.chat AND c.profile=x.profile
        WHERE x.mid=messages.id AND x.tool='')
      AND NOT EXISTS(SELECT 1 FROM message_scope WHERE mid=messages.id)
      AND NOT EXISTS(SELECT 1 FROM runs WHERE mid=messages.id)
    ELSE 0 END canRetry,
    EXISTS(SELECT 1 FROM chat_only k JOIN messages r ON r.id=k.mid AND r.chat=messages.chat
       WHERE k.mid=messages.id+messages.user AND r.user=0) chatOnly,
    EXISTS(SELECT 1 FROM automatic_workflows w JOIN messages r ON r.id=w.mid AND r.chat=messages.chat
       WHERE w.mid=messages.id+messages.user AND r.user=0) autoWorkflow,
    (SELECT a.mode FROM agent_runs a JOIN chats c ON c.id=messages.chat AND c.folder=a.project
       LEFT JOIN projects p ON p.id=c.folder AND p.root=a.root AND p.root<>'' WHERE a.mid=messages.id AND
       (p.root IS NOT NULL OR (a.mode='web' AND EXISTS(SELECT 1 FROM extras e WHERE e.mid=a.mid AND e.profile=c.profile)))) projectMode,
    (SELECT CASE
       WHEN x.tool='' AND NOT EXISTS(SELECT 1 FROM message_scope WHERE mid=x.mid)
          AND NOT EXISTS(SELECT 1 FROM chat_only WHERE mid=x.mid) THEN 'chat'
       WHEN x.tool='agent' AND a.approval='fullAccess' AND a.mode IN ('apply','inspect')
          AND a.project=c.folder AND a.root=p.root AND NOT EXISTS(
            SELECT 1 FROM agent_steps WHERE mid=x.mid AND state='denied')
         THEN CASE WHEN a.mode='inspect' AND t.task=(SELECT body FROM messages WHERE id=x.mid-1)
              THEN 'inspection' ELSE 'project' END END
      FROM extras x JOIN chats c ON c.id=messages.chat AND c.profile=x.profile
      JOIN projects p ON p.id=c.folder AND p.root<>'' LEFT JOIN agent_runs a ON a.mid=x.mid
      LEFT JOIN agent_tasks t ON t.mid=x.mid WHERE x.mid=messages.id AND messages.user=0) resumeKind,
    (SELECT json_group_array(json_extract(f.value,'$.name'))
     FROM json_each(CASE WHEN json_valid(messages.files) THEN messages.files ELSE '[]' END) AS f
     WHERE CASE WHEN typeof(f.key)='integer' AND f.type='object' THEN
       json_type(f.value,'$.name')='text'
       AND trim(json_extract(f.value,'$.name'),?4)<>''
       AND json_type(f.value,'$.text')='text'
     ELSE 0 END) AS filenames,
    CASE WHEN json_valid(images) THEN json_array_length(images) ELSE 0 END AS pictures,
    (SELECT tool FROM extras WHERE mid=messages.id) tool
    FROM visible_chat_messages AS messages WHERE chat=?1 AND id<?2 AND id>?3 ORDER BY id DESC LIMIT 41) ORDER BY id",params![key,before,after.unwrap_or(i64::MIN)," \t\n\r\u{b}\u{c}\u{a0}\u{1680}\u{2000}\u{2001}\u{2002}\u{2003}\u{2004}\u{2005}\u{2006}\u{2007}\u{2008}\u{2009}\u{200a}\u{2028}\u{2029}\u{202f}\u{205f}\u{3000}\u{feff}"])?;
   if let V::Array(rows)=&mut page {
    let more=rows.len()>40;
    if more { rows.remove(0); }
    if let Some(first)=rows.first_mut() {
     // Forward pages are bounded to 40 rows before fetching. Check the
     // visible history preceding the cursor instead of relying on a 41st row.
     let has_older=if let Some(cursor)=after {
      db.query_row("SELECT EXISTS(SELECT 1 FROM visible_chat_messages WHERE chat=?1 AND id<=?2)",
       params![key,cursor],|r|r.get::<_,bool>(0)).map_err(err)?
     }else{more};
     first["hasOlder"]=has_older.into();
    }
   }
   return Ok(page)
  }
  "codeContext"=>return list(db,"SELECT x.mode,x.paths,coalesce(t.task,u.body) body,(a.mid IS NOT NULL) agent
    FROM code_context x JOIN messages m ON m.id=x.mid
    JOIN messages u ON u.id=m.id-1 AND u.chat=m.chat AND u.user=1
    JOIN chats c ON c.id=m.chat AND c.folder=x.project
    LEFT JOIN agent_runs a ON a.mid=m.id LEFT JOIN agent_tasks t ON t.mid=a.mid
    WHERE m.id=? AND m.chat=? AND m.state IN ('done','failed','stopped')
    AND (a.mid IS NULL OR (a.project=x.project AND EXISTS(
      SELECT 1 FROM projects p WHERE p.id=a.project AND p.root=a.root AND p.root<>'')))",params![mid,key]),
  "attachments"=>return list(db,"SELECT files,images FROM messages WHERE id=? AND user=1",[mid]),
  "document"=>return list(db,"SELECT id,name,body AS text FROM library WHERE id=?",[key]),
  "versions" if mid< -1=>return list(db,"SELECT revision,body,created FROM snippet_versions WHERE snippet=-?1-1 ORDER BY revision DESC",[mid]),
  "versions"=>return list(db,"SELECT revision,body,created FROM edits WHERE message=? ORDER BY revision DESC",[mid]),
  "result" if mid< -1=>return list(db,"SELECT -s.id-1 AS id,m.chat,m.model,s.body,m.state,s.favorite,coalesce(nullif(s.title,''),s.filename) title,'snippet' tool,s.category,s.filename FROM snippets s JOIN messages m ON m.id=s.mid WHERE s.id=-?1-1",[mid]),
  "result"=>return list(db,"SELECT m.id,chat,model,workflow,body,state,notice,elapsed,favorite,(SELECT receipt FROM code_reviews WHERE mid=m.id) reviewId,(SELECT mode FROM code_context WHERE mid=m.id) fileMode,x.title,x.tool,x.category,(SELECT name FROM archive WHERE mid=m.id) original FROM messages m LEFT JOIN extras x ON x.mid=m.id WHERE m.id=?",[mid]),
  "tasks"=>return list(db,include_str!("tasks.sql"),params![term,key,offset,text(a,"kind"),a["paused"].to_string(),text(a,"category"),text(a,"project"),a["from"].as_i64().unwrap_or(0),a["to"].as_i64().unwrap_or(i64::MAX),text(a,"model"),text(a,"chat")]),
  "library" | "libraryFeed" | "artifacts"=>{
   let documents="SELECT id,name,created,length(body) AS length,substr(body,1,90) AS preview FROM library WHERE ?1='' OR instr(lower(name),lower(?1)) OR instr(lower(body),lower(?1))";
   if op=="library" {
    return list(db,&format!("{documents} ORDER BY created DESC,id DESC LIMIT 50 OFFSET ?2"),params![term,offset]);
   }
   let extra=crate::snippets::LIBRARY;
   let cond="(m.favorite=1 OR (m.state='done' AND (m.workflow IS NOT NULL OR x.tool IN ('image','code','compute') OR x.downloads<>'[]' OR x.title<>'' OR x.category<>'' OR EXISTS(SELECT 1 FROM filed_artifacts WHERE mid=m.id) OR EXISTS(SELECT 1 FROM archive WHERE mid=m.id) OR EXISTS(SELECT 1 FROM edits WHERE message=m.id)))) AND coalesce(x.trashed,0)=?4";
   let artifacts=format!("SELECT m.id AS id,m.chat,m.model,m.created,m.state,m.workflow,m.favorite,m.notice,m.elapsed,m.input,m.output,coalesce(nullif(x.title,''),c.title) title,x.category,x.tool,c.folder,substr(m.body,1,130) AS preview,(SELECT job FROM runs WHERE mid=m.id LIMIT 1) job,m.id AS parent FROM messages m JOIN chats c ON c.id=m.chat LEFT JOIN extras x ON x.mid=m.id WHERE m.user=0 AND NOT EXISTS(SELECT 1 FROM message_scope WHERE mid=m.id AND kind IN ('delivery','note','revision')) AND {cond}
    AND (?1='' OR instr(lower(c.title||m.model||coalesce(x.title,'')||m.body),lower(?1))) AND (?2='' OR CASE WHEN m.state='running' AND m.chat IN (SELECT value FROM json_each(?12)) THEN 'paused' ELSE m.state END=?2)
    AND (?5='' OR (?5='favorites' AND m.favorite=1) OR (?5='docs' AND m.workflow IS NOT NULL) OR (?5='scheduled' AND job IS NOT NULL) OR (?5='special' AND (m.workflow IS NOT NULL OR x.tool<>'' OR job IS NOT NULL)) OR x.tool=?5 AND ?5<>'favorites')
    AND (?6='' OR x.category=?6 COLLATE NOCASE) AND (?13=0 OR coalesce(x.category,'')='') AND (?7='' OR c.folder=?7) AND m.created>=?8 AND m.created<?9 AND (?10='' OR m.model=?10) AND (?11='' OR m.chat=?11)
    {extra}");
   // Merge before pagination so neither source can hide newer entries from the other.
   // Keep the original tables and identifiers intact; only previews are returned.
   let sql=if op=="libraryFeed" {
    format!("WITH docs AS ({documents}), results AS ({artifacts})
     SELECT 'document' AS entryType,id,name,created,length,preview,0 AS favorite,NULL AS tool,NULL AS parent FROM docs
     UNION ALL
     SELECT 'artifact',id,title,created,NULL,preview,favorite,tool,parent FROM results
     ORDER BY created DESC,entryType ASC,parent DESC,id DESC LIMIT 50 OFFSET ?3")
   } else {
    format!("{artifacts} ORDER BY parent DESC,id DESC LIMIT 50 OFFSET ?3")
   };
   return list(db,&sql,params![term,key,offset,op=="artifacts" && a["trash"]==true,text(a,"kind"),text(a,"category"),text(a,"project"),a["from"].as_i64().unwrap_or(0),a["to"].as_i64().unwrap_or(i64::MAX),text(a,"model"),text(a,"chat"),a["paused"].to_string(),a["unfiled"]==true])
  }
  "usage"=>return list(db,"SELECT model,count(*) AS calls,count(input) AS metered,sum(input) AS input,sum(output) AS output FROM messages WHERE user=0 AND NOT EXISTS(SELECT 1 FROM message_scope WHERE mid=messages.id AND kind IN ('file','delivery')) AND created>=? GROUP BY model ORDER BY calls DESC",[a["since"].as_i64().unwrap_or(0)]),
  "setSelection"=>changed=set_chat_selection(db,a)?,
  "clearSelection"=>changed=db.execute("DELETE FROM chat_options WHERE chat=?",[key]).map_err(err)?,
  "pin"=>changed=db.execute("UPDATE chats SET pinned=1-pinned WHERE id=?",[key]).map_err(err)?,
  "rename"=>changed=db.execute("UPDATE chats SET title=? WHERE id=?",params![name(a)?,key]).map_err(err)?,
  "editChat"|"move"=>{
   let tx=db.transaction().map_err(err)?;
   if op=="editChat"{
     if a.get("name").is_some() && tx.execute("UPDATE chats SET title=? WHERE id=?",params![name(a)?,key]).map_err(err)?!=1 {
       return Err("会话不存在，请刷新后重试".into())
     }
     if let Some(model)=a.get("model"){
       let updated=if model==""{
         tx.execute("DELETE FROM chat_options WHERE chat=?1 AND EXISTS(SELECT 1 FROM chats WHERE id=?1 AND profile=?2)",params![key,text(a,"profile")]).map_err(err)?
       }else{set_chat_selection(&tx,a)?};
       if updated!=1{return Err("会话或连接已变化，请刷新后重试".into())}
     }
   }
   if op=="move" || a.get("folder").is_some(){move_chat(&tx,a)?;}
   tx.commit().map_err(err)?;
   return Ok(V::Null)
  }
  "folder"=>{
   let kind=if text(a,"kind")=="project"{"project"}else{"group"};
   let prompt=text(a,"instructions");
   if prompt.chars().count()>4000{return Err("项目指令最多 4000 字".into())}
   let fid=if key.is_empty(){id()}else{key.into()};
   let tx=db.transaction().map_err(err)?;
   changed=tx.execute("INSERT INTO folders VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,instructions=excluded.instructions",params![fid,name(a)?,kind,prompt]).map_err(err)?;
   if kind=="project" {
     tx.execute("INSERT INTO projects(id,docs,recent) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET docs=excluded.docs,recent=excluded.recent",params![fid,ids(&a["docs"],100)?,a["recent"]==true||a["recent"]==1]).map_err(err)?;
   }
   tx.commit().map_err(err)?;
  }
  "ungroup"=>{
   let tx=db.transaction().map_err(err)?;
   tx.execute("UPDATE chats SET folder='' WHERE folder=?",[key]).map_err(err)?;
   changed=tx.execute("DELETE FROM folders WHERE id=?",[key]).map_err(err)?;
   tx.commit().map_err(err)?;
  }
  "deleteChat"=>changed=db.execute("DELETE FROM chats WHERE id=? AND NOT EXISTS(SELECT 1 FROM messages WHERE chat=?1 AND state='running')",[key]).map_err(err)?,
  "bookmark" if mid< -1=>changed=db.execute("UPDATE snippets SET favorite=1-favorite WHERE id=-?1-1",[mid]).map_err(err)?,
  "bookmark"=>changed=db.execute("UPDATE messages SET favorite=1-favorite WHERE id=? AND user=0",[mid]).map_err(err)?,
  "revise" if mid< -1=>{
   let body=text(a,"body");
   if body.trim().is_empty()||body.len()>400000{return Err("请检查代码内容和大小".into())}
   let tx=db.transaction().map_err(err)?;
   tx.execute("INSERT OR IGNORE INTO snippet_versions SELECT s.id,1,s.body,m.created FROM snippets s JOIN messages m ON m.id=s.mid WHERE s.id=-?1-1",[mid]).map_err(err)?;
   changed=tx.execute("INSERT INTO snippet_versions SELECT snippet,max(revision)+1,?2,?3 FROM snippet_versions WHERE snippet=-?1-1 GROUP BY snippet",params![mid,body,now()]).map_err(err)?;
   tx.commit().map_err(err)?;
  }
  "revise"=>{
   let body=text(a,"body");if body.trim().is_empty() {return Err("内容不能为空".into())}
   let tx=db.transaction().map_err(err)?;
   tx.execute("INSERT OR IGNORE INTO edits SELECT id,1,body,created FROM messages WHERE id=? AND user=0 AND state='done'",[mid]).map_err(err)?;
   changed=tx.execute("INSERT INTO edits SELECT ?1,max(revision)+1,?2,?3 FROM edits WHERE message=?1 HAVING count(*)>0",params![mid,body,now()]).map_err(err)?;
   tx.commit().map_err(err)?;
  }
  "addDoc"=>{
   let body=text(a,"text");
   if body.trim().is_empty()||body.chars().count()>96000{return Err("请提供 1 至 96000 字的正文".into())}
   changed=db.execute("INSERT INTO library VALUES(?,?,?,?)",params![id(),name(a)?,body,now()]).map_err(err)?;
  }
  "renameDoc"=>changed=db.execute("UPDATE library SET name=? WHERE id=?",params![name(a)?,key]).map_err(err)?,
  "deleteDoc"=>changed=db.execute("DELETE FROM library WHERE id=?",[key]).map_err(err)?,
  "job"=>{
   let at=a["at"].as_i64().unwrap_or(0);let repeat=text(a,"repeat");
   let prompt=text(a,"prompt").trim();let profile=text(a,"profile");
   if prompt.is_empty()||prompt.chars().count()>128000{return Err("请检查计划的任务要求".into())}
   let jid=if key.is_empty(){id()}else{key.into()};
   let minutes=match a.get("minutes") {
       None|Some(V::Null)=>5,
       Some(value)=>value.as_i64().ok_or("请检查执行间隔")?,
   };
   if !(1..=525600).contains(&minutes){return Err("请检查执行间隔".into())}
   let delivery=text(a,"delivery");
   let project=text(a,"project");
   let tx=db.transaction().map_err(err)?;
   if a["editing"]==true && !tx.query_row("SELECT EXISTS(SELECT 1 FROM jobs WHERE id=?)",[&jid],|r|r.get::<_,bool>(0)).map_err(err)?{
       return Err("计划已删除，请关闭编辑器".into())
   }
   let enabled=match a.get("enabled") {
       None=>tx.query_row("SELECT enabled FROM jobs WHERE id=?",[&jid],|r|r.get::<_,bool>(0)).optional().map_err(err)?.unwrap_or(true),
       Some(V::Bool(value))=>*value,
       Some(value) if value.as_i64()==Some(0)=>false,
       Some(value) if value.as_i64()==Some(1)=>true,
       _=>return Err("请检查计划的启用状态".into()),
   };
   let at=job_schedule(at,repeat,minutes,enabled)?;
   let docs=ids(&a["docs"],4)?;
   validate_job_references(&tx,project,delivery,&docs)?;
   // Resolve the actual service before validating it. A disabled search tool
   // must not retain a previous search connection or model.
   let search=text(a,"tool")=="search";
   let fixed=text(a,"fixedModel").trim();
   let routes=if search {pref(&tx,"tools")?} else {V::Null};
   let route=&routes["search"];
   let service=if !search {profile}
       else if !text(a,"service").is_empty(){text(a,"service")}
       else if !text(route,"id").is_empty(){text(route,"id")}
       else {profile};
   let requested=text(a,"service_model").trim();
   let sm=if !search {fixed}
       else if !requested.is_empty(){requested}
       else if service==text(route,"id") || (text(a,"service").is_empty() && text(route,"id").is_empty()){text(route,"model").trim()}
       else {""};
   let sm=if sm.is_empty() && service==profile {fixed} else {sm};
   let (model,service_model,acp):(String,String,bool)=tx.query_row(
       "SELECT coalesce(nullif(?3,''),p.model,''),coalesce(nullif(?4,''),s.model,''),
               coalesce(p.protocol='acp' OR s.protocol='acp',0)
        FROM profiles p JOIN profiles s ON s.id=?2 WHERE p.id=?1",
       params![profile,service,fixed,sm],
       |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?)),
   ).optional().map_err(err)?.ok_or("请重新选择定时任务的模型和工具连接")?;
   if acp{return Err("官方客户端连接使用当前登录账号，不支持后台定时任务".into())}
   let search_query=if search {
       if a["expectedSearchService"].as_str().is_some_and(|id|id!=service) {
            return Err("搜索连接已变更，请刷新计划后重新确认".into());
       }
       job_search(&tx,session,service,profile==service && model==service_model,prompt,text(a,"searchQuery"))?
   } else { None };
   if !crate::model::valid_model(&model){return Err("请检查计划的模型 ID".into())}
   if !crate::model::valid_model(&service_model){return Err("请检查计划的搜索模型 ID".into())}
   changed=tx.execute("INSERT INTO jobs(id,name,prompt,profile,workflow,repeat,at,enabled) SELECT ?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM profiles WHERE id=?4) ON CONFLICT(id) DO UPDATE SET name=excluded.name,prompt=excluded.prompt,profile=excluded.profile,workflow=excluded.workflow,repeat=excluded.repeat,at=excluded.at,enabled=excluded.enabled",params![jid,name(a)?,prompt,profile,a["workflow"].as_i64(),repeat,at,enabled]).map_err(err)?;
   if changed>0{
      // Preserve valid choices in priority order. CASE keeps malformed legacy
      // JSON away from SQLite's JSON functions even if predicates are reordered.
      tx.execute(
        "INSERT OR REPLACE INTO job_context(job,project,options) VALUES(?1,?2,coalesce(
          (SELECT o.options FROM chat_options o JOIN chats c ON o.chat=c.id
           WHERE c.id=?4 AND c.profile=?3 AND CASE WHEN json_valid(o.options) THEN
             json_type(o.options,'$.model')='text' AND json_extract(o.options,'$.model')=?5
           ELSE 0 END),
          (SELECT x.options FROM job_context x JOIN bindings b ON b.job=x.job
           WHERE x.job=?1 AND b.model=?5 AND x.locked=0 AND CASE WHEN json_valid(x.options) THEN
             json_type(x.options)='object' AND (json_type(x.options,'$.model') IS NULL OR
               (json_type(x.options,'$.model')='text' AND json_extract(x.options,'$.model')=?5))
           ELSE 0 END),
          (SELECT options FROM profile_options WHERE profile=?3 AND CASE WHEN json_valid(options) THEN
             json_type(options)='object'
           ELSE 0 END)
        ))",
        params![jid,project,profile,text(a,"originChat"),fixed],
      ).map_err(err)?;
      tx.execute(
          "INSERT OR REPLACE INTO bindings(job,model,service,service_model) VALUES(?1,?2,?3,?4)",
          params![jid,model,service,service_model],
      ).map_err(err)?;
      tx.execute("INSERT OR REPLACE INTO plans VALUES(?,?,?,?,?)",params![jid,minutes,delivery,docs,text(a,"tool")]).map_err(err)?;
      tx.execute("DELETE FROM job_search_queries WHERE job=?",[&jid]).map_err(err)?;
      if let Some(query)=search_query {
          tx.execute("INSERT INTO job_search_queries(job,query) VALUES(?,?)",params![jid,query]).map_err(err)?;
      }
   }
   tx.commit().map_err(err)?;
  }
  "toggleJob"=>{
    let tx=db.transaction().map_err(err)?;
    // A stale click must never reverse an earlier pause or resume. The task
    // center also checks the latest run, while the plan list checks its date.
    if a.get("expected").is_some() || a.get("run").is_some() || a.get("expectedAt").is_some(){
       let expected=a["expected"].as_i64().filter(|v| matches!(*v,0|1)).ok_or("请核对计划的启用状态")?;
       let run=a.get("run").map(|v|v.as_i64().ok_or("请核对最新运行记录")).transpose()?;
       let at=a.get("expectedAt").map(|v|v.as_i64().ok_or("请核对计划的执行时间")).transpose()?;
       if (run.is_none() && at.is_none()) || !tx.query_row(
           "SELECT EXISTS(SELECT 1 FROM jobs WHERE id=?1 AND enabled=?2
            AND (?3 IS NULL OR (SELECT id FROM runs WHERE job=?1 ORDER BY started DESC,id DESC LIMIT 1)=?3)
            AND (?4 IS NULL OR at=?4))",
           params![key,expected,run,at],|r|r.get::<_,bool>(0)).map_err(err)? {
           return Err("计划状态、执行时间或最新记录已变化，请刷新后重试".into())
       }
    }
    changed=if tx.execute("UPDATE jobs SET enabled=0 WHERE id=? AND enabled=1",[key]).map_err(err)?==1{1}else{resume(&tx,key,session)?};
    tx.commit().map_err(err)?;
  }
  "deleteJob"=>changed=db.execute("DELETE FROM jobs WHERE id=?",[key]).map_err(err)?,
  _=>return Err("未知的工作区操作".into())
 }
    if changed == 0 {
        Err("操作未完成，请检查记录是否存在、是否仍在运行或需要重新设置时间".into())
    } else {
        Ok(V::Null)
    }
}
pub fn chat_exists(db: &Connection, key: &str) -> Result<bool> {
    Ok(db
        .query_row("SELECT 1 FROM chats WHERE id=?", [key], |_| Ok(()))
        .optional()
        .map_err(err)?
        .is_some())
}

pub fn pref(db: &Connection, key: &str) -> Result<V> {
    let raw: Option<String> = db
        .query_row("SELECT value FROM prefs WHERE name=?", [key], |r| r.get(0))
        .optional()
        .map_err(err)?;
    let value = raw
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or(V::Null);
    // Never interpret an unrecognized value from an older or damaged database
    // as permission to skip approval. Missing preferences keep the ask default.
    if key == "approval" && !valid_approval(&value)
        || key == "subagentConcurrency" && !valid_concurrency(&value)
    {
        return Ok(V::Null);
    }
    Ok(value)
}
fn valid_approval(value: &V) -> bool {
    matches!(
        value.as_str(),
        Some("ask" | "assist" | "full" | "fullAccess")
    )
}
fn valid_concurrency(value: &V) -> bool {
    // Zero selects the automatic policy. This value is never an allocation
    // size or a constraint on the number of items the model may submit.
    value.as_u64().is_some_and(|v| v <= i32::MAX as u64)
}
const PREF_LIMIT: usize = 128_000;

fn save_tool_settings(db: &mut Connection, a: &V) -> Result<V> {
    let tools = &a["tools"];
    if !tools.is_object() || tools.to_string().len() > PREF_LIMIT {
        return Err("工具服务设置无效".into());
    }
    let tx = db.transaction().map_err(err)?;
    save_pref(&tx, "tools", tools)?;
    // The composer may have changed this preference since the panel opened.
    if let Some(approval) = a.get("approval") {
        save_pref(&tx, "approval", approval)?;
    }
    save_pref(&tx, "subagentConcurrency", &a["subagentConcurrency"])?;
    tx.commit().map_err(err)?;
    Ok(V::Null)
}

pub fn save_pref(db: &Connection, key: &str, value: &V) -> Result<()> {
    if key == "subagentConcurrency" && !valid_concurrency(value) {
        return Err("子智能体并发数应为正整数，自动模式使用 0".into());
    }
    if key == "approval" && !valid_approval(value) {
        return Err("无效的操作权限".into());
    }
    db.execute(
        "INSERT OR REPLACE INTO prefs VALUES(?,?)",
        params![key, value.to_string()],
    )
    .map_err(err)?;
    Ok(())
}

#[test]
fn job_resume_rejects_invalid_settings_and_rolls_back_batch_changes() {
    let mut db = Connection::open_in_memory().unwrap();
    db.execute_batch("PRAGMA foreign_keys=ON").unwrap();
    setup(&db).unwrap();
    db.execute_batch(
        "INSERT INTO profiles(id,protocol,model) VALUES
             ('main','responses','main-model'),
             ('search','chat','search-model'),
             ('official','acp','official-model');
         INSERT INTO folders(id,name,kind) VALUES('project','测试项目','project');
         INSERT INTO projects(id) VALUES('project');
         INSERT INTO chats(id,title) VALUES('dest','接收会话');
         INSERT INTO library(id,name,body) VALUES('doc','测试资料','正文');",
    )
    .unwrap();
    let mut job = json!({
        "op":"job", "id":"a", "name":"恢复测试", "prompt":"整理资料",
        "profile":"main", "tool":"search", "service":"search",
        "project":"project", "delivery":"dest", "docs":["doc"],
        "at":now()-3600000, "repeat":"interval", "minutes":5, "enabled":false
    });
    query(&mut db, &job).unwrap();
    job["id"] = json!("b");
    job["at"] = json!(now()+3600000);
    let toggle = json!({"op":"toggleJob","id":"b"});
    let batch = json!({"op":"jobBatch","mode":"resume","ids":["a","b"]});
    let status = |db: &Connection| {
        list(db, "SELECT id,enabled,at FROM jobs ORDER BY id", []).unwrap()
    };
    for invalid in [
        "UPDATE jobs SET profile='official' WHERE id='b'",
        "UPDATE jobs SET profile='missing' WHERE id='b'",
        "UPDATE jobs SET prompt='   ' WHERE id='b'",
        "UPDATE jobs SET repeat='unknown' WHERE id='b'",
        "UPDATE jobs SET at=-1 WHERE id='b'",
        "UPDATE jobs SET at=9223372036854775807 WHERE id='b'",
        "UPDATE plans SET minutes=0 WHERE id='b'",
        "UPDATE plans SET minutes=525601 WHERE id='b'",
        "UPDATE plans SET minutes='invalid' WHERE id='b'",
        "UPDATE plans SET delivery='missing' WHERE id='b'",
        "UPDATE plans SET docs='{broken' WHERE id='b'",
        "UPDATE plans SET docs='null' WHERE id='b'",
        "UPDATE plans SET docs='[1]' WHERE id='b'",
        r#"UPDATE plans SET docs='["missing"]' WHERE id='b'"#,
        r#"UPDATE plans SET docs='["doc","doc"]' WHERE id='b'"#,
        r#"UPDATE plans SET docs='[" "]' WHERE id='b'"#,
        "UPDATE job_context SET project='missing' WHERE job='b'",
        "UPDATE job_context SET locked=1 WHERE job='b'",
        "UPDATE bindings SET model='bad model' WHERE job='b'",
        "UPDATE bindings SET service='official' WHERE job='b'",
        "UPDATE bindings SET service='missing' WHERE job='b'",
        "UPDATE bindings SET service_model='bad model' WHERE job='b'",
        "UPDATE bindings SET service_model=NULL WHERE job='b'",
        "DELETE FROM bindings WHERE job='b'",
    ] {
        query(&mut db, &job).unwrap();
        db.execute(invalid, []).unwrap();
        let before = status(&db);
        assert!(query(&mut db, &toggle).is_err(), "accepted {invalid}");
        assert_eq!(status(&db), before, "single resume changed {invalid}");
        assert!(query(&mut db, &batch).is_err(), "batch accepted {invalid}");
        assert_eq!(status(&db), before, "batch failed to roll back {invalid}");
    }
    query(&mut db, &job).unwrap();
    assert_eq!(query(&mut db, &batch).unwrap()["skipped"], json!([]));
    let resumed = status(&db);
    assert_eq!(resumed[0]["enabled"], 1);
    assert!(resumed[0]["at"].as_i64().unwrap() > now());
    assert_eq!(resumed[1]["enabled"], 1);
    assert_eq!(resumed[1]["at"], job["at"]);
    assert_eq!(list(&db, "SELECT id FROM runs", []).unwrap(), json!([]));
}

#[test]
fn job_resume_only_exempts_registered_legacy_quotes_from_model_bindings() {
    let mut db = Connection::open_in_memory().unwrap();
    db.execute_batch("PRAGMA foreign_keys=ON").unwrap();
    setup(&db).unwrap();
    let prompt = "交易日行情播报 https://qt.gtimg.cn/q=sh600000,sz000001";
    let future = now() + 3600000;
    db.execute(
        "INSERT INTO jobs(id,prompt,repeat,at,enabled) VALUES
             ('legacy',?1,'daily',?2,0),('ordinary',?1,'daily',?2,0)",
        params![prompt, future],
    )
    .unwrap();
    db.execute_batch(
        "INSERT INTO job_context(job,locked) VALUES('legacy',0),('ordinary',0);",
    )
    .unwrap();
    assert!(crate::stock::register_legacy(&db, "legacy", prompt).unwrap());
    setup(&db).unwrap();
    let legacy = json!({"op":"toggleJob","id":"legacy"});
    let ordinary = json!({"op":"toggleJob","id":"ordinary"});
    assert!(query(&mut db, &ordinary).is_err());
    query(&mut db, &legacy).unwrap();
    assert_eq!(
        list(&db, "SELECT id,enabled FROM jobs ORDER BY id", []).unwrap(),
        json!([{"id":"legacy","enabled":1},{"id":"ordinary","enabled":0}])
    );
    query(&mut db, &legacy).unwrap();
    db.execute(
        "UPDATE jobs SET prompt='普通模型任务' WHERE id='legacy'",
        [],
    )
    .unwrap();
    assert!(!crate::stock::is_job(&db, "legacy").unwrap());
    assert!(query(&mut db, &legacy).is_err());
    assert_eq!(
        list(&db, "SELECT id FROM jobs WHERE enabled=1", []).unwrap(),
        json!([])
    );
}

#[test]
fn job_validates_resolved_search_connections_and_preserves_saved_bindings() {
    let mut db = Connection::open_in_memory().unwrap();
    db.execute_batch("PRAGMA foreign_keys=ON").unwrap();
    setup(&db).unwrap();
    db.execute_batch(
        "INSERT INTO profiles(id,protocol,model) VALUES
             ('main','responses','main-model'),
             ('search','chat','search-model'),
             ('official','acp','official-model'),
             ('invalid','chat','bad model');",
    )
    .unwrap();
    let mut job = json!({
        "op":"job", "id":"j", "name":"搜索测试", "prompt":"整理资料",
        "profile":"main", "tool":"search", "at":now()+3600000,
        "repeat":"daily", "enabled":false
    });
    let saved = |db: &Connection| {
        list(
            db,
            "SELECT j.name,j.enabled,p.tool,b.model,b.service,b.service_model
             FROM jobs j JOIN plans p ON p.id=j.id JOIN bindings b ON b.job=j.id
             WHERE j.id='j'",
            [],
        )
        .unwrap()
    };
    save_pref(&db, "tools", &json!({"search":{"id":"official"}})).unwrap();
    assert!(query(&mut db, &job).unwrap_err().contains("官方客户端"));
    assert_eq!(list(&db, "SELECT id FROM jobs", []).unwrap(), json!([]));

    job["service"] = json!("search");
    job["service_model"] = json!("  custom-search  ");
    query(&mut db, &job).unwrap();
    let original = saved(&db);
    assert_eq!(
        original,
        json!([{"name":"搜索测试","enabled":0,"tool":"search","model":"main-model",
            "service":"search","service_model":"custom-search"}])
    );
    for (field, value) in [
        ("profile", json!("official")),
        ("profile", json!("invalid")),
        ("profile", json!("missing")),
        ("service", json!("official")),
        ("service", json!("missing")),
        ("service", json!("")),
        ("fixedModel", json!("bad model")),
        ("service_model", json!("bad model")),
        ("service_model", json!("x".repeat(201))),
    ] {
        let mut change = job.clone();
        change["editing"] = json!(true);
        change["name"] = json!("不应保存");
        change["enabled"] = json!(true);
        change[field] = value;
        assert!(query(&mut db, &change).is_err(), "accepted invalid {field}");
        assert_eq!(saved(&db), original, "changed saved job for {field}");
    }

    job["service"] = json!("");
    job["service_model"] = json!("");
    for route in [
        json!({"id":"missing"}),
        json!({"id":"invalid"}),
        json!({"id":"search","model":"bad model"}),
    ] {
        save_pref(&db, "tools", &json!({"search":route})).unwrap();
        assert!(query(&mut db, &job).is_err());
        assert_eq!(saved(&db), original);
    }
    save_pref(
        &db,
        "tools",
        &json!({"search":{"id":"search","model":"  route-model  "}}),
    )
    .unwrap();
    query(&mut db, &job).unwrap();
    assert_eq!(saved(&db)[0]["service"], "search");
    assert_eq!(saved(&db)[0]["service_model"], "route-model");
    job["service"] = json!("main");
    query(&mut db, &job).unwrap();
    assert_eq!(saved(&db)[0]["service"], "main");
    assert_eq!(saved(&db)[0]["service_model"], "main-model");

    save_pref(&db, "tools", &json!({"search":{"id":"official"}})).unwrap();
    job["tool"] = json!("");
    job["service"] = json!("official");
    job["service_model"] = json!("bad model");
    job["fixedModel"] = json!("  selected-model  ");
    query(&mut db, &job).unwrap();
    assert_eq!(
        saved(&db),
        json!([{"name":"搜索测试","enabled":0,"tool":"","model":"selected-model",
            "service":"main","service_model":"selected-model"}])
    );
}

#[test]
fn job_options_skip_damaged_sources_and_preserve_valid_choices() {
    let mut db = Connection::open_in_memory().unwrap();
    db.execute_batch("PRAGMA foreign_keys=ON").unwrap();
    setup(&db).unwrap();
    db.execute_batch(
        "INSERT INTO profiles(id,protocol,model) VALUES('p','responses','model-a');
         INSERT INTO chats(id,profile) VALUES('c','p');
         INSERT INTO jobs(id,profile,enabled) VALUES('j','p',0);
         INSERT INTO bindings(job,model,service,service_model) VALUES('j','model-a','p','model-a');
         INSERT INTO job_context(job) VALUES('j');",
    )
    .unwrap();
    let defaults = r#"{"reasoningEffort":"medium"}"#;
    let previous = r#"{"reasoningEffort":"high"}"#;
    let selected = r#"{"model":"model-a","reasoningEffort":"low"}"#;
    let other = r#"{"model":"model-b","reasoningEffort":"high"}"#;
    let job = json!({
        "op":"job", "id":"j", "name":"配置测试", "prompt":"整理资料",
        "profile":"p", "originChat":"c", "fixedModel":" model-a ",
        "at":now()+3600000, "repeat":"daily", "enabled":false
    });
    for (chat, old, locked, profile, expected) in [
        (selected, previous, 0, defaults, Some(selected)),
        ("{broken", previous, 0, defaults, Some(previous)),
        (other, selected, 0, defaults, Some(selected)),
        ("{broken", "{broken", 0, defaults, Some(defaults)),
        ("false", "false", 0, defaults, Some(defaults)),
        ("[]", "[]", 0, defaults, Some(defaults)),
        ("null", other, 0, defaults, Some(defaults)),
        ("{}", previous, 1, defaults, Some(defaults)),
        ("{}", r#"{"model":false}"#, 0, defaults, Some(defaults)),
        ("{broken", "{broken", 0, "{broken", None),
        ("null", "null", 0, "false", None),
    ] {
        db.execute(
            "INSERT OR REPLACE INTO chat_options(chat,options) VALUES('c',?)",
            [chat],
        )
        .unwrap();
        db.execute(
            "UPDATE job_context SET options=?1,locked=?2 WHERE job='j'",
            params![old, locked],
        )
        .unwrap();
        db.execute(
            "INSERT OR REPLACE INTO profile_options(profile,options) VALUES('p',?)",
            [profile],
        )
        .unwrap();
        query(&mut db, &job).unwrap();
        let saved = list(
            &db,
            "SELECT x.options,x.locked,b.model,j.enabled FROM job_context x
             JOIN bindings b ON b.job=x.job JOIN jobs j ON j.id=x.job WHERE x.job='j'",
            [],
        )
        .unwrap();
        assert_eq!(
            saved,
            json!([{"options":expected,"locked":0,"model":"model-a","enabled":0}]),
            "chat={chat}, old={old}, locked={locked}, profile={profile}"
        );
        assert_eq!(
            list(&db, "SELECT options FROM chat_options WHERE chat='c'", []).unwrap()[0]["options"],
            chat
        );
        assert_eq!(
            list(&db, "SELECT options FROM profile_options WHERE profile='p'", []).unwrap()[0]["options"],
            profile
        );
    }
}

#[test]
fn legacy_run_scope_looks_up_pairs_without_scanning_the_chat_for_every_message() {
    let db = Connection::open_in_memory().unwrap();
    setup(&db).unwrap();
    db.execute_batch(
        "INSERT INTO chats(id,title) VALUES('c','长会话'),('other','长会话');
         WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM seq WHERE i<1000)
         INSERT INTO messages(id,chat,user,body,state)
           SELECT i,'c',i%2,'长会话','done' FROM seq;
         UPDATE messages SET notice='定时投递 · 提醒' WHERE id=998;
         UPDATE messages SET chat='other' WHERE id=995;
         UPDATE messages SET body='不同的标题' WHERE id=993;
         INSERT INTO message_scope(mid,kind,legacy_run) VALUES(992,'run','old-id');
         INSERT INTO runs(id,mid,error) VALUES(1,1000,NULL),(2,998,NULL),(3,996,NULL),
           (4,994,NULL),(5,992,NULL),(6,990,'失败');",
    )
    .unwrap();
    // Count operations instead of relying on machine-dependent timing.
    let sql = include_str!("upgrade.sql")
        .split(';')
        .find(|statement| statement.contains("SELECT u.id,'run' FROM runs"))
        .unwrap();
    let mut migration = db.prepare(sql).unwrap();
    assert_eq!(migration.execute([]).unwrap(), 1);
    let steps = migration.get_status(rusqlite::StatementStatus::VmStep);
    assert!(steps < 10_000, "legacy plan lookup used {steps} VM steps");
    assert_eq!(
        list(
            &db,
            "SELECT mid FROM message_scope WHERE legacy_run IS NULL",
            []
        )
        .unwrap(),
        json!([{"mid":999}])
    );
    assert_eq!(migration.execute([]).unwrap(), 0);
}

#[test]
fn startup_preserves_malformed_options_and_upgrades_valid_fallbacks() {
    let mut db = Connection::open_in_memory().unwrap();
    db.execute_batch("PRAGMA foreign_keys=ON").unwrap();
    setup(&db).unwrap();
    db.execute_batch(
        r#"INSERT INTO profiles(id,protocol) VALUES
             ('valid','responses'),('broken','responses'),('scalar','responses');
           INSERT INTO model_capabilities(profile,ticket,controls) VALUES
             ('valid','t','{"gpt-6.3-astra":{"declared":false,"levels":["low","medium","high","xhigh","max","ultra"]}}'),
             ('broken','t','{invalid'),
             ('scalar','t','{"gpt-6.3-astra":"invalid"}');
           INSERT INTO chats(id,title,profile) VALUES
             ('good','正常会话','valid'),('bad','损坏配置','valid'),('other','其他会话','scalar');
           INSERT INTO chat_options(chat,options) VALUES
             ('good','{"model":"gpt-6.3-astra","gatewayOptions":true,"reasoningEffort":"ultra"}'),
             ('bad','{invalid'),
             ('other','{"model":"gpt-6.3-astra","gatewayOptions":true,"reasoningEffort":"ultra"}');
           INSERT INTO jobs(id,profile) VALUES ('good-job','valid'),('bad-job','valid');
           INSERT INTO job_context(job,options) VALUES
             ('good-job','{"model":"gpt-6.3-astra","gatewayOptions":true,"reasoningEffort":"ultra"}'),
             ('bad-job','{invalid');"#,
    )
    .unwrap();
    setup(&db).unwrap();
    setup(&db).unwrap();
    let chats = query(&mut db, &json!({"op":"chats"})).unwrap();
    assert_eq!(chats.as_array().unwrap().len(), 3);
    let bad = query(&mut db, &json!({"op":"chat","id":"bad"})).unwrap();
    assert_eq!(bad[0]["title"], "损坏配置");
    for field in ["fixedModel", "reasoningEffort", "serviceTier", "gatewayOptions"] {
        assert!(bad[0][field].is_null());
    }
    let good = query(&mut db, &json!({"op":"chat","id":"good"})).unwrap();
    assert_eq!(good[0]["reasoningEffort"], "max");
    let other = query(&mut db, &json!({"op":"chat","id":"other"})).unwrap();
    assert_eq!(other[0]["reasoningEffort"], "ultra");
    assert_eq!(
        list(&db, "SELECT json_extract(options,'$.reasoningEffort') effort FROM job_context WHERE job='good-job'", []).unwrap()[0]["effort"],
        "max"
    );
    for sql in [
        "SELECT options raw FROM chat_options WHERE chat='bad'",
        "SELECT options raw FROM job_context WHERE job='bad-job'",
        "SELECT controls raw FROM model_capabilities WHERE profile='broken'",
    ] {
        assert_eq!(list(&db, sql, []).unwrap()[0]["raw"], "{invalid");
    }
}

#[test]
fn failed_startup_rolls_back_recovery_and_migration_markers() {
    let db = Connection::open_in_memory().unwrap();
    db.execute_batch("PRAGMA foreign_keys=ON").unwrap();
    setup(&db).unwrap();
    db.execute_batch(
        "INSERT INTO chats(id) VALUES('c');
         INSERT INTO messages(id,chat,user,state,notice) VALUES(1,'c',0,'running','原始状态');
         INSERT INTO extras(mid,category) VALUES(1,'待归档');
         INSERT INTO runs(id,job,started) VALUES(1,'j',1000);
         DELETE FROM prefs WHERE name='snippetIndex';
         DROP TRIGGER clear_legacy_quote_type;
         DROP TABLE legacy_quote_jobs;
         CREATE TRIGGER reject_startup BEFORE INSERT ON filed_artifacts
         BEGIN SELECT RAISE(ABORT,'模拟升级末尾失败'); END;",
    )
    .unwrap();
    assert!(setup(&db).unwrap_err().contains("模拟升级末尾失败"));
    assert!(db.is_autocommit());
    assert_eq!(
        list(&db, "SELECT state,notice FROM messages WHERE id=1", []).unwrap(),
        json!([{"state":"running","notice":"原始状态"}])
    );
    assert!(list(&db, "SELECT error FROM runs WHERE id=1", []).unwrap()[0]["error"].is_null());
    assert_eq!(pref(&db, "snippetIndex").unwrap(), V::Null);
    assert_eq!(
        list(&db, "SELECT name FROM sqlite_master WHERE name='legacy_quote_jobs'", []).unwrap(),
        json!([])
    );
    assert_eq!(list(&db, "SELECT name FROM artifact_folders", []).unwrap(), json!([]));
    db.execute_batch("DROP TRIGGER reject_startup").unwrap();
    setup(&db).unwrap();
    setup(&db).unwrap();
    assert_eq!(list(&db, "SELECT state FROM messages WHERE id=1", []).unwrap()[0]["state"], "stopped");
    assert!(!list(&db, "SELECT error FROM runs WHERE id=1", []).unwrap()[0]["error"].is_null());
    assert_eq!(pref(&db, "snippetIndex").unwrap(), true);
    assert_eq!(list(&db, "SELECT mid FROM filed_artifacts", []).unwrap(), json!([{"mid":1}]));
}

#[test]
fn tool_settings_commit_together_and_preserve_unchanged_approval() {
    let mut db = Connection::open_in_memory().unwrap();
    setup(&db).unwrap();
    let mut settings = json!({
        "op":"saveToolSettings", "tools":{"search":{"id":"first"}},
        "approval":"assist", "subagentConcurrency":5
    });
    query(&mut db, &settings).unwrap();
    assert_eq!(pref(&db, "approval").unwrap(), "assist");
    save_pref(&db, "approval", &json!("ask")).unwrap();
    settings.as_object_mut().unwrap().remove("approval");
    settings["subagentConcurrency"] = json!(0);
    query(&mut db, &settings).unwrap();
    assert_eq!(pref(&db, "approval").unwrap(), "ask");
    assert_eq!(pref(&db, "subagentConcurrency").unwrap(), 0);

    db.execute_batch(
        "CREATE TRIGGER reject_concurrency BEFORE INSERT ON prefs
         WHEN NEW.name='subagentConcurrency'
         BEGIN SELECT RAISE(ABORT,'写入失败'); END;",
    )
    .unwrap();
    settings["approval"] = json!("fullAccess");
    settings["tools"]["search"]["id"] = json!("second");
    settings["subagentConcurrency"] = json!(7);
    assert!(query(&mut db, &settings).unwrap_err().contains("写入失败"));
    assert_eq!(pref(&db, "tools").unwrap()["search"]["id"], "first");
    assert_eq!(pref(&db, "approval").unwrap(), "ask");
    assert_eq!(pref(&db, "subagentConcurrency").unwrap(), 0);
}

#[test]
fn subagent_concurrency_uses_a_persistent_integer_or_automatic() {
    let mut db = Connection::open_in_memory().unwrap();
    setup(&db).unwrap();
    let key = "subagentConcurrency";
    assert_eq!(pref(&db, key).unwrap(), V::Null);
    for value in [0, 1, 7, 57, i32::MAX] {
        query(&mut db, &json!({"op":"savePref","id":key,"value":value})).unwrap();
        assert_eq!(pref(&db, key).unwrap(), value);
    }
    for bad in [
        V::Null,
        json!(-1),
        json!(0.5),
        json!("8"),
        json!(false),
        json!(2147483648u64),
    ] {
        assert!(query(&mut db, &json!({"op":"savePref","id":key,"value":bad})).is_err());
        assert_eq!(pref(&db, key).unwrap(), i32::MAX);
    }
    db.execute("UPDATE prefs SET value='-1' WHERE name=?", [key])
        .unwrap();
    assert_eq!(pref(&db, key).unwrap(), V::Null);
}

#[test]
fn overview_isolates_malformed_billing_and_connection_options() {
    let mut db = Connection::open_in_memory().unwrap();
    db.execute_batch("PRAGMA foreign_keys=ON").unwrap();
    setup(&db).unwrap();
    db.execute_batch(
        r#"INSERT INTO profiles(id,name,protocol) VALUES
             ('good','正常连接','responses'),('bad','异常连接','chat'),('old','旧连接','chat');
           INSERT INTO profile_options(profile,options) VALUES
             ('good','{"access":"api","family":"openai","requestStreamUsage":true,"envKey":true,"serviceTier":"fast","reasoningEffort":"high"}'),
             ('bad','{invalid');
           INSERT OR REPLACE INTO prefs(name,value) VALUES
             ('billing','{"good":{"mode":"member"},"bad":"invalid","old":null}');"#,
    )
    .unwrap();
    let overview = query(&mut db, &json!({"op":"overview"})).unwrap();
    let profiles = overview["profiles"].as_array().unwrap();
    assert_eq!(profiles.len(), 3);
    assert_eq!(profiles[0]["member"], 1);
    assert_eq!(profiles[0]["access"], "api");
    assert_eq!(profiles[0]["family"], "openai");
    assert_eq!(profiles[0]["requestStreamUsage"], 1);
    assert_eq!(profiles[0]["envKey"], 1);
    assert_eq!(profiles[0]["serviceTier"], "fast");
    assert_eq!(profiles[0]["reasoningEffort"], "high");
    for profile in &profiles[1..] {
        assert_eq!(profile["member"], 0);
        for field in ["access", "family", "requestStreamUsage", "envKey", "serviceTier", "reasoningEffort"] {
            assert!(profile[field].is_null());
        }
    }
    db.execute("UPDATE prefs SET value='{broken' WHERE name='billing'", [])
        .unwrap();
    let overview = query(&mut db, &json!({"op":"overview"})).unwrap();
    let profiles = overview["profiles"].as_array().unwrap();
    assert_eq!(profiles.len(), 3);
    assert!(profiles.iter().all(|p| p["member"] == 0));
    assert_eq!(profiles[0]["reasoningEffort"], "high");
    assert_eq!(
        list(&db, "SELECT options FROM profile_options WHERE profile='bad'", []).unwrap()[0]["options"],
        "{invalid"
    );
    assert_eq!(
        list(&db, "SELECT value FROM prefs WHERE name='billing'", []).unwrap()[0]["value"],
        "{broken"
    );
}

#[test]
fn message_pages_isolate_malformed_attachment_metadata() {
    let mut db = Connection::open_in_memory().unwrap();
    setup(&db).unwrap();
    db.execute_batch(
        r#"INSERT INTO chats(id,title) VALUES('c','附件测试');
           INSERT INTO messages(id,chat,user,body,files,images) VALUES
             (1,'c',1,'正常附件','[{"name":"正常.txt","text":"内容"}]','[{"name":"图片.png"}]'),
             (2,'c',1,'损坏数据','{invalid','[broken'),
             (3,'c',1,'格式不符','{"name":"错误.txt"}','{"name":"错误.png"}'),
             (4,'c',1,'混合数据','[{"name":"保留.txt","text":"正文"},"旧数据",null,{},42,{"name":{"text":"private-name"},"text":"private-body"},{"name":"损坏.txt","text":false},{"name":"缺少正文.md"},{"name":"   ","text":"空白名称"},{"name":"\t\u3000\n","text":"空白名称"},{"name":"第二份.md","text":"内容"}]','[]'),
             (5,'c',1,'空值',NULL,NULL),
             (6,'c',0,'正常回复','[]','[]');"#,
    )
    .unwrap();
    let rows = query(&mut db, &json!({"op":"messages","id":"c"})).unwrap();
    let rows = rows.as_array().unwrap();
    assert_eq!(rows.len(), 6);
    let names = |i: usize| serde_json::from_str::<V>(text(&rows[i], "filenames")).unwrap();
    assert_eq!(names(0), json!(["正常.txt"]));
    assert_eq!(rows[0]["pictures"], 1);
    for i in [1, 2, 4, 5] {
        assert_eq!(names(i), json!([]));
        assert_eq!(rows[i]["pictures"], 0);
    }
    assert_eq!(names(3), json!(["保留.txt", "第二份.md"]));
    assert_eq!(rows[5]["body"], "正常回复");
    assert_eq!(
        list(&db, "SELECT files,images FROM messages WHERE id=2", []).unwrap(),
        json!([{"files":"{invalid","images":"[broken"}])
    );
}

#[test]
fn message_pages_mark_the_oldest_visible_row_without_an_empty_last_page() {
    let mut db = Connection::open_in_memory().unwrap();
    setup(&db).unwrap();
    db.execute_batch(
        "INSERT INTO chats(id) VALUES ('a'),('b');
         INSERT INTO messages(id,chat,user) VALUES (1,'b',1);
         WITH RECURSIVE seq(i) AS (VALUES (2) UNION ALL SELECT i+1 FROM seq WHERE i<81)
         INSERT INTO messages(id,chat,user) SELECT i,'a',i%2 FROM seq;",
    )
    .unwrap();
    let mut page =
        |before| query(&mut db, &json!({"op":"messages","id":"a","before":before})).unwrap();
    for (before, start, more) in [
        (82, 42, true),
        (43, 3, true),
        (42, 2, false),
        (41, 2, false),
    ] {
        let rows = page(before);
        assert_eq!(rows.as_array().unwrap().len(), (before - start) as usize);
        assert_eq!(rows[0]["id"], start);
        assert_eq!(rows[0]["hasOlder"], more);
        assert_eq!(rows.as_array().unwrap().last().unwrap()["id"], before - 1);
    }
    assert_eq!(page(2), json!([]));
}

#[test]
fn moving_a_chat_keeps_both_memberships_on_invalid_destinations() {
    let mut db = Connection::open_in_memory().unwrap();
    db.execute_batch("PRAGMA foreign_keys=ON").unwrap();
    setup(&db).unwrap();
    db.execute_batch(
        "INSERT INTO folders(id,kind) VALUES ('p','project'),('p2','project'),('g','group'),('g2','group');
         INSERT INTO chats(id,folder) VALUES ('c','p');
         INSERT INTO groups(chat,folder) VALUES ('c','g');",
    )
    .unwrap();
    let membership = json!({"op":"membership","id":"c"});
    for (folder, secondary) in [
        ("missing", "g2"),
        ("p2", "missing"),
        ("p2", "p"),
        ("g2", "g"),
    ] {
        assert!(query(
            &mut db,
            &json!({"op":"move","id":"c","folder":folder,"secondary":secondary})
        )
        .is_err());
        assert_eq!(
            query(&mut db, &membership).unwrap(),
            json!([{"folder":"p","secondary":"g"}])
        );
    }
    query(
        &mut db,
        &json!({"op":"move","id":"c","folder":"p2","secondary":"g2"}),
    )
    .unwrap();
    assert_eq!(
        query(&mut db, &membership).unwrap(),
        json!([{"folder":"p2","secondary":"g2"}])
    );
    query(&mut db, &json!({"op":"move","id":"c","folder":""})).unwrap();
    assert_eq!(
        query(&mut db, &membership).unwrap(),
        json!([{"folder":"","secondary":""}])
    );
}

#[test]
fn editing_a_running_chat_rolls_back_title_and_model_when_move_is_blocked() {
    let mut db = Connection::open_in_memory().unwrap();
    db.execute_batch("PRAGMA foreign_keys=ON").unwrap();
    setup(&db).unwrap();
    db.execute_batch(
        "INSERT INTO folders(id,kind) VALUES ('p','project'),('g','group');
         INSERT INTO projects(id,root) VALUES ('p','root');
         INSERT INTO chats(id,title,folder,profile) VALUES ('c','原会话','p','profile');
         INSERT INTO groups(chat,folder) VALUES ('c','g');
         INSERT INTO messages(id,chat,user,state) VALUES (1,'c',0,'running');
         INSERT INTO agent_runs VALUES (1,'p','root','apply','ask');",
    )
    .unwrap();
    query(
        &mut db,
        &json!({"op":"setSelection","id":"c","profile":"profile","model":"old","reasoningEffort":"high"}),
    )
    .unwrap();
    let read = json!({"op":"chat","id":"c"});
    let original = query(&mut db, &read).unwrap();
    let edit = json!({"op":"editChat","id":"c","name":"修改","model":"new","profile":"profile","folder":""});
    assert!(query(&mut db, &edit)
        .unwrap_err()
        .contains("项目任务正在运行"));
    assert_eq!(query(&mut db, &read).unwrap(), original);

    db.execute("UPDATE messages SET state='done' WHERE id=1", [])
        .unwrap();
    query(&mut db, &edit).unwrap();
    let updated = query(&mut db, &read).unwrap();
    assert_eq!(updated[0]["title"], "修改");
    assert_eq!(updated[0]["fixedModel"], "new");
    assert_eq!(updated[0]["folder"], "");
    assert!(updated[0]["secondary"].is_null());
}

#[test]
fn editing_only_the_title_preserves_selection_and_skips_folder_writes() {
    let mut db = Connection::open_in_memory().unwrap();
    setup(&db).unwrap();
    db.execute_batch(
        "INSERT INTO chats(id,title,folder,profile) VALUES ('c','旧标题','','profile');
         CREATE TRIGGER reject_move BEFORE UPDATE OF folder ON chats
         BEGIN SELECT RAISE(ABORT,'unexpected move'); END;",
    )
    .unwrap();
    query(
        &mut db,
        &json!({"op":"setSelection","id":"c","profile":"profile","model":"old","reasoningEffort":"high"}),
    )
    .unwrap();
    query(&mut db, &json!({"op":"editChat","id":"c","name":"新标题"})).unwrap();
    let read = json!({"op":"chat","id":"c"});
    let renamed = query(&mut db, &read).unwrap();
    assert_eq!(renamed[0]["title"], "新标题");
    assert_eq!(renamed[0]["fixedModel"], "old");
    assert_eq!(renamed[0]["reasoningEffort"], "high");
    for model in ["", "new"] {
        assert!(query(
            &mut db,
            &json!({"op":"editChat","id":"c","name":"不应保存","profile":"stale","model":model})
        )
        .is_err());
        assert_eq!(query(&mut db, &read).unwrap(), renamed);
    }
    query(
        &mut db,
        &json!({"op":"editChat","id":"c","profile":"profile","model":""}),
    )
    .unwrap();
    assert!(query(&mut db, &read).unwrap()[0]["fixedModel"].is_null());
}

#[test]
fn approval_accepts_only_known_modes_and_retains_legacy_file_access() {
    let mut db = Connection::open_in_memory().unwrap();
    setup(&db).unwrap();
    assert_eq!(pref(&db, "approval").unwrap(), V::Null);
    for value in ["ask", "assist", "fullAccess", "full"] {
        save_pref(&db, "approval", &json!(value)).unwrap();
        assert_eq!(pref(&db, "approval").unwrap(), value);
    }
    for value in [
        V::Null,
        json!(true),
        json!("fullaccess"),
        json!({"mode":"fullAccess"}),
    ] {
        assert!(query(
            &mut db,
            &json!({"op":"savePref","id":"approval","value":value})
        )
        .is_err());
        assert_eq!(pref(&db, "approval").unwrap(), "full");
    }
    db.execute(
        "UPDATE prefs SET value=? WHERE name='approval'",
        [json!("unknown").to_string()],
    )
    .unwrap();
    assert_eq!(pref(&db, "approval").unwrap(), V::Null);
}

fn ids(v: &V, limit: usize) -> Result<String> {
    let val = if v.is_string() {
        serde_json::from_str(text(&json!({"v":v}), "v")).map_err(err)?
    } else if v.is_null() {
        json!([])
    } else {
        v.clone()
    };
    if val
        .as_array()
        .is_none_or(|ar| ar.len() > limit || ar.iter().any(|x| !x.is_string()))
    {
        return Err("请检查引用资料数量".into());
    }
    Ok(val.to_string())
}

#[cfg(test)]
mod artifact_folder_tests {
    use super::*;

    fn fixture() -> Connection {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch("PRAGMA foreign_keys=ON").unwrap();
        setup(&db).unwrap();
        db.execute_batch("INSERT INTO chats(id,title) VALUES('c','对话');
          INSERT INTO messages(id,chat,user,body,created,model,state,workflow) VALUES
          (1,'c',0,'文档一',1,'local','done',1),(2,'c',0,'文档二',2,'local','done',NULL),(3,'c',0,'未分类',3,'local','done',1);
          INSERT INTO extras(mid,category,trashed) VALUES(1,'Legacy',0),(2,'legacy',1);
          INSERT INTO snippets(id,mid,ordinal,filename,body,category,favorite,trashed) VALUES
          (1,1,0,'one.py','print(1)','Legacy',0,0),(2,2,0,'two.py','print(2)','legacy',0,1),(3,3,0,'three.py','print(3)',NULL,0,0);
          INSERT INTO edits VALUES(1,1,'原文',1),(1,2,'新正文',2);
          INSERT INTO snippet_versions VALUES(1,1,'旧代码',1),(1,2,'新代码',2);")
            .unwrap();
        db
    }

    #[test]
    fn artifact_folders_survive_upgrade_and_becoming_empty() {
        let mut db = fixture();
        db.execute_batch("DROP TABLE artifact_folders").unwrap();
        setup(&db).unwrap();
        query(
            &mut db,
            &json!({"op":"artifactFolder","action":"create","name":"空文件夹"}),
        )
        .unwrap();
        assert!(query(
            &mut db,
            &json!({"op":"artifactFolder","action":"create","name":"LEGACY"})
        )
        .is_err());
        for name in [" ", "bad\nname", &"长".repeat(101)] {
            assert!(query(
                &mut db,
                &json!({"op":"artifactFolder","action":"create","name":name})
            )
            .is_err());
        }
        query(
            &mut db,
            &json!({"op":"organize","ids":[1,2,-2,-3],"category":"新文件夹"}),
        )
        .unwrap();
        assert_eq!(
            query(&mut db, &json!({"op":"categories"}))
                .unwrap()
                .as_array()
                .unwrap()
                .len(),
            3
        );
        db.execute_batch("DELETE FROM chats").unwrap();
        setup(&db).unwrap();
        assert_eq!(
            query(&mut db, &json!({"op":"categories"}))
                .unwrap()
                .as_array()
                .unwrap()
                .len(),
            3
        );
    }

    #[test]
    fn artifact_folders_rename_and_delete_all_kinds_without_removing_content() {
        let mut db = fixture();
        assert_eq!(
            query(&mut db, &json!({"op":"artifacts","unfiled":true}))
                .unwrap()
                .as_array()
                .unwrap()
                .len(),
            2
        );
        query(
            &mut db,
            &json!({"op":"artifactFolder","action":"rename","previous":"Legacy","name":"归档"}),
        )
        .unwrap();
        for trash in [false, true] {
            assert_eq!(
                query(
                    &mut db,
                    &json!({"op":"artifacts","category":"归档","trash":trash})
                )
                .unwrap()
                .as_array()
                .unwrap()
                .len(),
                2
            );
        }
        query(
            &mut db,
            &json!({"op":"artifactFolder","action":"delete","previous":"归档"}),
        )
        .unwrap();
        assert!(query(&mut db, &json!({"op":"categories"}))
            .unwrap()
            .as_array()
            .unwrap()
            .is_empty());
        assert_eq!(
            query(&mut db, &json!({"op":"artifacts","unfiled":true}))
                .unwrap()
                .as_array()
                .unwrap()
                .len(),
            4
        );
        assert_eq!(
            query(
                &mut db,
                &json!({"op":"artifacts","unfiled":true,"trash":true})
            )
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
            2
        );
        assert_eq!(
            query(&mut db, &json!({"op":"versions","mid":1})).unwrap()[0]["body"],
            "新正文"
        );
        assert_eq!(
            query(&mut db, &json!({"op":"versions","mid":-2})).unwrap()[0]["body"],
            "新代码"
        );
        assert!(query(
            &mut db,
            &json!({"op":"artifactFolder","action":"delete","previous":"归档"})
        )
        .is_err());
    }

    #[test]
    fn artifact_folder_category_only_results_remain_visible_when_moved_out() {
        let mut db = fixture();
        db.execute_batch("INSERT INTO messages(id,chat,user,body,created,model,state) VALUES(4,'c',0,'保留的成果',4,'local','done');
          INSERT INTO extras(mid,category) VALUES(4,'Legacy');").unwrap();
        query(&mut db, &json!({"op":"organize","ids":[4],"category":""})).unwrap();
        let visible = query(&mut db, &json!({"op":"artifacts","unfiled":true})).unwrap();
        assert!(visible.as_array().unwrap().iter().any(|v| v["id"] == 4));
        assert_eq!(
            list(&db, "SELECT title FROM extras WHERE mid=4", []).unwrap()[0]["title"],
            ""
        );
        query(&mut db, &json!({"op":"organize","ids":[4],"trashed":true})).unwrap();
        let trash = query(
            &mut db,
            &json!({"op":"artifacts","unfiled":true,"trash":true}),
        )
        .unwrap();
        assert!(trash.as_array().unwrap().iter().any(|v| v["id"] == 4));
    }

    #[test]
    fn artifact_folder_rename_is_atomic_and_rejects_collisions() {
        let mut db = fixture();
        query(
            &mut db,
            &json!({"op":"artifactFolder","action":"create","name":"Other"}),
        )
        .unwrap();
        assert!(query(
            &mut db,
            &json!({"op":"artifactFolder","action":"rename","previous":"Legacy","name":"other"})
        )
        .is_err());
        db.execute_batch(
            "CREATE TRIGGER reject_folder BEFORE UPDATE OF category ON snippets
          WHEN NEW.category='Blocked' BEGIN SELECT RAISE(ABORT,'test rollback'); END;",
        )
        .unwrap();
        assert!(query(
            &mut db,
            &json!({"op":"artifactFolder","action":"rename","previous":"Legacy","name":"Blocked"})
        )
        .is_err());
        assert_eq!(
            list(&db, "SELECT category FROM extras WHERE mid=1", []).unwrap()[0]["category"],
            "Legacy"
        );
        assert_eq!(
            list(
                &db,
                "SELECT name FROM artifact_folders WHERE name='Legacy'",
                []
            )
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
            1
        );
        assert_eq!(
            list(
                &db,
                "SELECT name FROM artifact_folders WHERE name='Blocked'",
                []
            )
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
            0
        );
    }
}

#[cfg(test)]
mod usage_tests {
    use super::*;

    #[test]
    fn ledger_distinguishes_missing_partial_zero_and_member_usage() {
        let mut db = Connection::open_in_memory().unwrap();
        setup(&db).unwrap();
        db.execute_batch("INSERT INTO ledger(id,created,profile,provider,model,tool,input,output,cached,cost) VALUES
          ('missing',1000,'p','local','m','chat',NULL,NULL,NULL,NULL),
          ('partial',1000,'p','local','m','chat',80,NULL,20,NULL),
          ('zero',1000,'p','local','m','chat',0,0,0,0),
          ('full',1000,'p','local','m','chat',12,8,3,0.5),
          ('member',1000,'p','local','m','member',4,1,0,NULL),
          ('unknown',1000,'p','local','unknown','chat',NULL,NULL,NULL,NULL),
          ('outside',2000,'p','local','m','chat',99,99,0,99)").unwrap();
        let rows = query(&mut db, &json!({"op":"ledger","from":1000,"to":2000})).unwrap();
        let rows = rows.as_array().unwrap();
        assert_eq!(rows.len(), 3);
        let api = rows
            .iter()
            .find(|r| r["model"] == "m" && r["tool"] == "chat")
            .unwrap();
        assert_eq!(api["calls"], 4);
        assert_eq!(api["reported"], 2);
        assert_eq!(api["partial"], 1);
        assert_eq!(api["partialTokens"], 80);
        assert_eq!(api["tokens"], 20);
        assert_eq!(api["input"], 12);
        assert_eq!(api["output"], 8);
        assert_eq!(api["cached"], 3);
        assert_eq!(api["priced"], 2);
        assert_eq!(api["cost"], 0.5);
        let member = rows.iter().find(|r| r["tool"] == "member").unwrap();
        assert_eq!(member["tokens"], 5);
        assert_eq!(member["priced"], 0);
        let unknown = rows.iter().find(|r| r["model"] == "unknown").unwrap();
        assert_eq!(unknown["reported"], 0);
        assert!(unknown["tokens"].is_null());
        assert!(unknown["cost"].is_null());
    }
}

#[cfg(test)]
mod chat_timeline_tests {
    use super::*;

    #[test]
    fn chat_pages_are_stable_when_updated_times_match() {
        let mut db = Connection::open_in_memory().unwrap();
        setup(&db).unwrap();
        db.execute_batch(
            "WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM seq WHERE i<102)
             INSERT INTO chats(id,title,updated,pinned,folder)
             SELECT printf('chat-%03d',i),'分页测试',
                    CASE i WHEN 1 THEN 1 WHEN 2 THEN 3 ELSE 2 END,i=1,'' FROM seq;",
        )
        .unwrap();
        let expected: Vec<String> = [1, 2]
            .into_iter()
            .chain((3..=102).rev())
            .map(|i| format!("chat-{i:03}"))
            .collect();
        for mut args in [
            json!({"op":"chats"}),
            json!({"op":"chats","personal":true}),
            json!({"op":"chats","q":"分页测试"}),
        ] {
            let mut actual = Vec::new();
            for (offset, size) in [(0, 50), (50, 50), (100, 2), (150, 0)] {
                args["offset"] = json!(offset);
                let page = query(&mut db, &args).unwrap();
                let rows = page.as_array().unwrap();
                assert_eq!(rows.len(), size, "{args}");
                actual.extend(
                    rows.iter()
                        .map(|row| row["id"].as_str().unwrap().to_owned()),
                );
            }
            assert_eq!(actual, expected, "{args}");
            args["offset"] = json!(0);
            args["limit"] = json!(100);
            let first_two = query(&mut db, &args).unwrap();
            assert_eq!(first_two.as_array().unwrap().len(), 100);
            assert_eq!(first_two[99]["id"], expected[99]);
        }
    }

    #[test]
    fn folder_pages_merge_primary_and_secondary_memberships_before_paging() {
        let mut db = Connection::open_in_memory().unwrap();
        setup(&db).unwrap();
        db.execute_batch(
            "INSERT INTO folders(id,kind) VALUES('g','group'),('p','project');
             WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM seq WHERE i<150)
             INSERT INTO chats(id,title,updated,pinned,folder)
             SELECT printf('chat-%03d',i),'同名',i/5,i%17=0,CASE WHEN i<=110 THEN 'g' ELSE 'p' END FROM seq;
             INSERT INTO groups(chat,folder) SELECT id,'g' FROM chats WHERE id>='chat-100' AND id<'chat-140';",
        ).unwrap();
        // A legacy row can be in the same group via both relations.
        for offset in [0, 50, 100, 150] {
            let rows = query(&mut db, &json!({"op":"chats","id":"g","offset":offset})).unwrap();
            let expected = list(&db,
                "SELECT id FROM chats WHERE id<'chat-140' ORDER BY pinned DESC,updated DESC,id DESC LIMIT 50 OFFSET ?",
                [offset]).unwrap();
            let ids = |rows: V| {
                rows.as_array()
                    .unwrap()
                    .iter()
                    .map(|r| r["id"].clone())
                    .collect::<Vec<_>>()
            };
            assert_eq!(ids(rows), ids(expected));
        }
    }

    #[test]
    fn matches_and_context_stay_in_visible_chat_and_page_both_ways() {
        let mut db = Connection::open_in_memory().unwrap();
        setup(&db).unwrap();
        db.execute_batch(
            "INSERT INTO chats(id) VALUES ('a'),('b');
             WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM seq WHERE i<230)
             INSERT INTO messages(id,chat,body) SELECT i,CASE i%2 WHEN 0 THEN 'a' ELSE 'b' END,
               '序号' || i || ' Ab%_中文' FROM seq;
             INSERT INTO analysis_files VALUES (100,1,102);",
        )
        .unwrap();
        let mut fetch = |args: V| {
            let mut args = args;
            args["id"] = json!("a");
            query(&mut db, &args).unwrap()
        };
        let matches = fetch(json!({"op":"chatMatches","q":"ab%_中"}));
        assert_eq!(matches.as_array().unwrap().len(), 50);
        assert_eq!(matches[0]["prefix"], "序号230 ");
        assert_eq!(matches[0]["hit"], "Ab%_中");
        assert_eq!(matches[0]["suffix"], "文");
        assert_eq!(fetch(json!({"op":"chatMatches","q":"序号102 "})), json!([]));
        assert_eq!(fetch(json!({"op":"chatMatches","q":"%x"})), json!([]));
        assert_eq!(
            fetch(json!({"op":"chatMatches","q":"文","offset":100}))
                .as_array()
                .unwrap()
                .len(),
            14
        );
        let window = fetch(json!({"op":"messages","around":100}));
        assert_eq!(window[0]["hasOlder"], true);
        assert_eq!(window[20]["id"], 100);
        assert_eq!(window[21]["id"], 104);
        assert_eq!(window[39]["id"], 140);
        let earlier = fetch(json!({"op":"messages","before":window[0]["id"]}));
        assert_eq!(earlier[0]["hasOlder"], false);
        assert_eq!(earlier[28]["id"], 58);
        let next = fetch(json!({"op":"messages","after":140}));
        assert_eq!(next[0]["id"], 142);
        assert_eq!(next[0]["hasOlder"], true);
        assert_eq!(next[39]["id"], 220);
        let end = fetch(json!({"op":"messages","after":220}));
        assert_eq!(end.as_array().unwrap().len(), 5);
        assert_eq!(end[0]["hasOlder"], true);
        assert_eq!(end[4]["id"], 230);
        let first = fetch(json!({"op":"messages","after":1}));
        assert_eq!(first[0]["id"], 2);
        assert_eq!(first[0]["hasOlder"], false);
        assert_eq!(query(&mut db, &json!({"op":"chats","q":"序号102"})).unwrap(), json!([]));
        let visible = query(&mut db, &json!({"op":"chats","q":"序号104"})).unwrap();
        assert_eq!(visible[0]["id"], "a");
    }

    #[test]
    fn startup_detaches_missing_run_messages_before_ids_are_reused() {
        let mut db = Connection::open_in_memory().unwrap();
        db.execute_batch("PRAGMA foreign_keys=ON;").unwrap();
        setup(&db).unwrap();
        db.execute_batch(
            "INSERT INTO runs(id,job,started,mid,error) VALUES
             (1,'j',100,1,NULL),(2,'j',200,2,'原有错误');
             INSERT INTO run_info(run,state,elapsed) VALUES(2,'stopped',17);",
        )
        .unwrap();
        setup(&db).unwrap();
        setup(&db).unwrap();
        db.execute_batch(
            "INSERT INTO chats(id) VALUES('new');
             INSERT INTO messages(id,chat,user,state) VALUES(1,'new',0,'done');",
        )
        .unwrap();
        let rows = query(&mut db, &json!({"op":"runs","id":"j"})).unwrap();
        assert_eq!(rows[0]["state"], "stopped");
        assert_eq!(rows[0]["elapsed"], 17);
        assert_eq!(rows[0]["detail"], "原有错误");
        assert_eq!(rows[1]["state"], "failed");
        assert_eq!(rows[1]["detail"], "原会话已删除");
        assert!(rows[1]["mid"].is_null());
        assert!(rows[1]["chat"].is_null());
        assert_eq!(
            list(&db, "SELECT mid,state FROM task_center_entries WHERE run=1", []).unwrap(),
            json!([{"mid":null,"state":"failed"}])
        );
        query(&mut db, &json!({"op":"removeRun","id":"j","run":1,"started":100,"mid":null})).unwrap();
        assert_eq!(list(&db, "SELECT id FROM messages", []).unwrap(), json!([{"id":1}]));
    }
}
