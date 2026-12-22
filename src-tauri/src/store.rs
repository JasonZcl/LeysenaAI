use rusqlite::{params, Connection, OptionalExtension, Params};
use serde_json::{json, Value as V};
use std::{path::Path, time::Duration};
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
    db.execute_batch("
 PRAGMA journal_mode=WAL;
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
 CREATE TABLE IF NOT EXISTS runs(id INTEGER PRIMARY KEY,job TEXT,title TEXT,started INTEGER,mid INTEGER,error TEXT);
 CREATE INDEX IF NOT EXISTS by_run_message ON runs(mid);
 CREATE INDEX IF NOT EXISTS by_run_job ON runs(job,mid);
 CREATE TRIGGER IF NOT EXISTS protect_running_job BEFORE DELETE ON jobs
 WHEN EXISTS (SELECT 1 FROM runs r JOIN messages m ON m.id=r.mid WHERE r.job=OLD.id AND m.state='running')
 BEGIN SELECT RAISE(ABORT,'所选计划正在运行，请完成或停止后再删除'); END;
 CREATE TABLE IF NOT EXISTS extras(mid INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,tool TEXT DEFAULT '',title TEXT DEFAULT '',category TEXT DEFAULT '',trashed INTEGER DEFAULT 0,media TEXT DEFAULT '[]',downloads TEXT DEFAULT '[]',profile TEXT DEFAULT '');
 CREATE TABLE IF NOT EXISTS ledger(id TEXT PRIMARY KEY,mid INTEGER,created INTEGER,profile TEXT,provider TEXT,model TEXT,tool TEXT,input INTEGER,cached INTEGER,output INTEGER,cost REAL);
 CREATE INDEX IF NOT EXISTS ledger_time ON ledger(created);
 CREATE TABLE IF NOT EXISTS snippets(id INTEGER PRIMARY KEY AUTOINCREMENT,mid INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,ordinal INTEGER,filename TEXT,body TEXT,title TEXT,category TEXT,favorite INTEGER,trashed INTEGER,UNIQUE(mid,ordinal));
 CREATE TABLE IF NOT EXISTS cloud(profile TEXT,container TEXT,file TEXT,data BLOB,PRIMARY KEY(profile,container,file));
 CREATE TABLE IF NOT EXISTS archive(mid INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,name TEXT,data BLOB);
 UPDATE messages SET state='stopped',notice='上次运行被中断' WHERE state='running';
 ").map_err(err)?;
    crate::snippets::upgrade(db)
}
pub fn list(db: &Connection, sql: &str, p: impl Params) -> Result<V> {
    let mut stmt = db.prepare(sql).map_err(err)?;
    let keys = stmt
        .column_names()
        .iter()
        .map(|s| s.to_string())
        .collect::<Vec<_>>();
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
pub fn query(db: &mut Connection, a: &V) -> Result<V> {
    let op = text(a, "op");
    let key = text(a, "id");
    let term = text(a, "q").trim();
    let offset = a["offset"].as_i64().unwrap_or(0).max(0);
    let mid = a["mid"].as_i64().unwrap_or(-1);
    let changed;
    match op {
  "pref"=>return pref(db,key),
  "savePref"=>{
     if !matches!(key,"tools"|"prices"|"budgets"|"currency"|"billing"|"approval"|"services")||a["value"].to_string().len()>128000{return Err("设置无效".into())}
     save_pref(db,key,&a["value"])?;return Ok(V::Null)
  }
  "choices"=>return list(db,"SELECT id,title FROM chats WHERE instr(lower(title),lower(?)) ORDER BY updated DESC LIMIT 300",[term]),
  "docChoices"=>return list(db,"SELECT id,name FROM library ORDER BY name",[]),
  "runs"=>return list(db,"SELECT r.*,m.chat,m.elapsed,coalesce(m.state,'failed') AS state,coalesce(r.error,m.notice) AS detail FROM runs r LEFT JOIN messages m ON m.id=r.mid WHERE ?1='' OR job=?1 ORDER BY r.id DESC LIMIT 200",[key]),
  "ledger"=>return list(db,"SELECT date(created/1000,'unixepoch','localtime') day,profile,provider,model,tool,count(*) calls,sum(input) input,sum(cached) cached,sum(output) output,sum(cost) cost,count(cost) priced FROM ledger WHERE created>=? AND created<? GROUP BY day,profile,provider,model,tool ORDER BY day",[a["from"].as_i64().unwrap_or(0),a["to"].as_i64().unwrap_or(i64::MAX)]),
  "media"=>return list(db,"SELECT media,downloads,profile FROM extras WHERE mid=?",[mid]),
  "categories"=>return list(db,"SELECT category FROM extras WHERE category<>'' UNION SELECT category FROM snippets WHERE category<>'' ORDER BY category",[]),
  "organize"=>{
    let tx=db.transaction().map_err(err)?;
    for v in a["ids"].as_array().ok_or("请选择成果")? {
      let m=v.as_i64().ok_or("无效记录")?;
      if m< -1{
      tx.execute("UPDATE snippets SET title=coalesce(?1,title),category=coalesce(?2,category),trashed=coalesce(?3,trashed) WHERE id=-?4-1",params![a["title"].as_str(),a["category"].as_str(),a["trashed"].as_bool(),m]).map_err(err)?;
      continue;
      }
      tx.execute("INSERT OR IGNORE INTO extras(mid) SELECT id FROM messages WHERE id=? AND user=0",[m]).map_err(err)?;
      tx.execute("UPDATE extras SET title=coalesce(?1,title),category=coalesce(?2,category),trashed=coalesce(?3,trashed) WHERE mid=?4",params![a["title"].as_str(),a["category"].as_str(),a["trashed"].as_bool(),m]).map_err(err)?;
    }
    tx.commit().map_err(err)?;return Ok(V::Null)
  }
  "membership"=>return list(db,"SELECT c.folder,coalesce(g.folder,'') AS secondary FROM chats c LEFT JOIN groups g ON g.chat=c.id WHERE c.id=?",[key]),
  "bindPlans"=>{
    let tx=db.transaction().map_err(err)?;
    let ids=a["ids"].as_array().filter(|v|!v.is_empty()).ok_or("请选择计划")?;
    let dest=if key.is_empty()&&a["remove"]!=true{
      let dest=id();tx.execute("INSERT INTO chats VALUES(?,'定时任务播报',?,0,'','')",params![dest,now()]).map_err(err)?;dest
    }else if chat_exists(&tx,key)?{key.to_owned()}else{return Err("目标会话不存在".into())};
    for item in ids{
      let jid=item.as_str().ok_or("无效计划")?;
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
    for item in a["ids"].as_array().ok_or("请选择计划")?{
      let k=item.as_str().ok_or("无效计划")?;
      match text(a,"mode") {
       "remove"=>tx.execute("DELETE FROM jobs WHERE id=?",[k]),
       "resume"=>tx.execute("UPDATE jobs SET enabled=1 WHERE id=? AND at>? AND EXISTS(SELECT 1 FROM profiles WHERE id=jobs.profile)",params![k,now()]),
       "pause"=>tx.execute("UPDATE jobs SET enabled=0 WHERE id=?",[k]),
       _=>return Err("未知操作".into())
      }.map_err(err)?;
    }
    tx.commit().map_err(err)?;return Ok(V::Null)
  }
  "overview"=>return Ok(json!({
   "profiles":list(db,"SELECT * FROM profiles ORDER BY rowid",[])?,
   "folders":list(db,"SELECT f.*,p.root,p.docs,p.recent FROM folders f LEFT JOIN projects p ON p.id=f.id ORDER BY f.name",[])?,
   "jobs":list(db,"SELECT j.*,p.minutes,p.delivery,p.docs,p.tool FROM jobs j LEFT JOIN plans p ON p.id=j.id ORDER BY at",[])?,
  })),
  "chats"=>{
   let cols="SELECT c.*,(SELECT folder FROM groups WHERE chat=c.id) secondary,f.name AS folderName FROM chats c LEFT JOIN folders f ON f.id=c.folder";
   let order="ORDER BY c.pinned DESC,c.updated DESC LIMIT 50 OFFSET ?";
   return if term.is_empty() && key.is_empty(){
    list(db,&format!("{cols} {order}"),[offset])
   }else{
    list(db,&format!("{cols} WHERE (?1='' OR c.folder=?1 OR EXISTS(SELECT 1 FROM groups WHERE chat=c.id AND folder=?1)) AND (?2='' OR instr(lower(c.title),lower(?2)) OR instr(lower(f.name),lower(?2)) OR EXISTS(SELECT 1 FROM messages m WHERE m.chat=c.id AND instr(lower(m.body),lower(?2)))) {order}"),params![key,term,offset])
   }
  }
  "chat"=>return list(db,"SELECT c.*,(SELECT folder FROM groups WHERE chat=c.id) secondary FROM chats c WHERE id=?",[key]),
  "messages"=>{
   let before=a["before"].as_i64().unwrap_or(i64::MAX);
   return list(db,"SELECT * FROM (SELECT id,user,body,created,model,state,notice,workflow,favorite,input,output,elapsed,
    (SELECT json_group_array(json_extract(value,'$.name')) FROM json_each(files)) AS filenames, json_array_length(images) AS pictures,(SELECT tool FROM extras WHERE mid=messages.id) tool
    FROM messages WHERE chat=? AND id<? ORDER BY id DESC LIMIT 40) ORDER BY id",params![key,before])
  }
  "attachments"=>return list(db,"SELECT files,images FROM messages WHERE id=? AND user=1",[mid]),
  "library"=>return list(db,"SELECT id,name,created,length(body) AS length,substr(body,1,90) AS preview FROM library WHERE ?1='' OR instr(lower(name),lower(?1)) OR instr(lower(body),lower(?1)) ORDER BY created DESC LIMIT 50 OFFSET ?2",params![term,offset]),
  "document"=>return list(db,"SELECT id,name,body AS text FROM library WHERE id=?",[key]),
  "versions"=>return list(db,"SELECT revision,body,created FROM edits WHERE message=? ORDER BY revision DESC",[mid]),
  "result" if mid< -1=>return list(db,"SELECT -s.id-1 AS id,m.chat,m.model,s.body,m.state,s.favorite,coalesce(nullif(s.title,''),s.filename) title,'snippet' tool,s.category,s.filename FROM snippets s JOIN messages m ON m.id=s.mid WHERE s.id=-?1-1",[mid]),
  "result"=>return list(db,"SELECT m.id,chat,model,workflow,body,state,favorite,x.title,x.tool,x.category,(SELECT name FROM archive WHERE mid=m.id) original FROM messages m LEFT JOIN extras x ON x.mid=m.id WHERE m.id=?",[mid]),
  "tasks"|"artifacts"=>{
   let extra=if op=="artifacts"{crate::snippets::LIBRARY}else{""};
   let cond=if op=="tasks"{"1"}else{"(m.favorite=1 OR (m.state='done' AND (m.workflow IS NOT NULL OR x.tool IN ('image','code','compute') OR x.title<>'' OR x.category<>'' OR EXISTS(SELECT 1 FROM archive WHERE mid=m.id) OR EXISTS(SELECT 1 FROM edits WHERE message=m.id)))) AND coalesce(x.trashed,0)=?4"};
   return list(db,&format!("SELECT m.id AS id,m.chat,m.model,m.created,m.state,m.workflow,m.favorite,m.notice,m.elapsed,m.input,m.output,coalesce(nullif(x.title,''),c.title) title,x.category,x.tool,c.folder,substr(m.body,1,130) AS preview,(SELECT job FROM runs WHERE mid=m.id LIMIT 1) job,m.id AS parent FROM messages m JOIN chats c ON c.id=m.chat LEFT JOIN extras x ON x.mid=m.id WHERE m.user=0 AND {cond}
    AND (?1='' OR instr(lower(c.title||m.model||coalesce(x.title,'')||m.body),lower(?1))) AND (?2='' OR m.state=?2)
    AND (?5='' OR (?5='favorites' AND m.favorite=1) OR (?5='docs' AND m.workflow IS NOT NULL) OR (?5='scheduled' AND job IS NOT NULL) OR (?5='special' AND (m.workflow IS NOT NULL OR x.tool<>'' OR job IS NOT NULL)) OR x.tool=?5 AND ?5<>'favorites')
    AND (?6='' OR x.category=?6) AND (?7='' OR c.folder=?7) AND m.created>=?8 AND m.created<?9 AND (?10='' OR m.model=?10) AND (?11='' OR m.chat=?11)
    {extra} ORDER BY parent DESC,id DESC LIMIT 50 OFFSET ?3"),params![term,key,offset,a["trash"]==true,text(a,"kind"),text(a,"category"),text(a,"project"),a["from"].as_i64().unwrap_or(0),a["to"].as_i64().unwrap_or(i64::MAX),text(a,"model"),text(a,"chat")])
  }
  "usage"=>return list(db,"SELECT model,count(*) AS calls,count(input) AS metered,sum(input) AS input,sum(output) AS output FROM messages WHERE user=0 AND created>=? GROUP BY model ORDER BY calls DESC",[a["since"].as_i64().unwrap_or(0)]),
  "pin"=>changed=db.execute("UPDATE chats SET pinned=1-pinned WHERE id=?",[key]).map_err(err)?,
  "rename"=>changed=db.execute("UPDATE chats SET title=? WHERE id=?",params![name(a)?,key]).map_err(err)?,
  "move"=>{
   let folder=text(a,"folder");
   let tx=db.transaction().map_err(err)?;
   tx.execute("DELETE FROM groups WHERE chat=?",[key]).map_err(err)?;
   if !text(a,"secondary").is_empty() && text(a,"secondary")!=folder {
     tx.execute("INSERT INTO groups SELECT ?1,id FROM folders WHERE id=?2 AND kind='group'",params![key,text(a,"secondary")]).map_err(err)?;
   }
   changed=tx.execute("UPDATE chats SET folder=?1 WHERE id=?2 AND (?1='' OR EXISTS(SELECT 1 FROM folders WHERE id=?1))",params![folder,key]).map_err(err)?;
   tx.commit().map_err(err)?;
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
   if at<=now()||prompt.is_empty()||!matches!(repeat,"once"|"daily"|"weekdays"|"weekly"|"interval")||prompt.chars().count()>128000{return Err("请检查执行时间、周期和任务要求".into())}
   let jid=if key.is_empty(){id()}else{key.into()};
   let minutes=a["minutes"].as_i64().unwrap_or(5);
   let delivery=text(a,"delivery");
   if !(1..=525600).contains(&minutes)||(!delivery.is_empty()&&!chat_exists(db,delivery)?) {return Err("请检查执行间隔和接收会话".into())}
   let tx=db.transaction().map_err(err)?;
   changed=tx.execute("INSERT INTO jobs(id,name,prompt,profile,workflow,repeat,at,enabled) SELECT ?,?,?,?,?,?,?,1 WHERE EXISTS(SELECT 1 FROM profiles WHERE id=?4) ON CONFLICT(id) DO UPDATE SET name=excluded.name,prompt=excluded.prompt,profile=excluded.profile,workflow=excluded.workflow,repeat=excluded.repeat,at=excluded.at,enabled=1",params![jid,name(a)?,prompt,profile,a["workflow"].as_i64(),repeat,at]).map_err(err)?;
   if changed>0{
      let routes=pref(&tx,"tools")?;
      let route=&routes["search"];
      let service=if text(a,"tool")=="search"&&!text(route,"id").is_empty(){text(route,"id")}else{profile};
      let n=tx.execute("INSERT OR REPLACE INTO bindings SELECT ?1,p.model,s.id,coalesce(nullif(?2,''),s.model) FROM profiles p JOIN profiles s ON s.id=?3 WHERE p.id=?4",params![jid,text(route,"model"),service,profile]).map_err(err)?;
      if n==0{return Err("请重新选择定时任务的工具连接".into())}
      tx.execute("INSERT OR REPLACE INTO plans VALUES(?,?,?,?,?)",params![jid,minutes,delivery,ids(&a["docs"],4)?,text(a,"tool")]).map_err(err)?;
   }
   tx.commit().map_err(err)?;
  }
  "toggleJob"=>changed=db.execute("UPDATE jobs SET enabled=1-enabled WHERE id=? AND (enabled=1 OR (at>? AND EXISTS(SELECT 1 FROM profiles WHERE id=jobs.profile)))",params![key,now()]).map_err(err)?,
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
    Ok(raw
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or(V::Null))
}
pub fn save_pref(db: &Connection, key: &str, value: &V) -> Result<()> {
    db.execute(
        "INSERT OR REPLACE INTO prefs VALUES(?,?)",
        params![key, value.to_string()],
    )
    .map_err(err)?;
    Ok(())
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
