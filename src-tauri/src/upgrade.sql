-- Additive upgrade: keep old row layouts for the 0.2/0.3 importer.
CREATE TABLE IF NOT EXISTS message_scope(
 mid INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
 kind TEXT NOT NULL, legacy_run TEXT, source INTEGER REFERENCES messages(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS legacy_run ON message_scope(legacy_run);
CREATE TABLE IF NOT EXISTS run_info(
 run INTEGER PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
 legacy_id TEXT UNIQUE, state TEXT, elapsed INTEGER
);
-- Startup holds the workspace lock. An attempt with no reply, failure or
-- recorded outcome was interrupted before a message could be attached.
UPDATE runs SET error='上次运行在生成回复前中断'
 WHERE mid IS NULL AND error IS NULL
 AND NOT EXISTS(SELECT 1 FROM run_info WHERE run=runs.id);
CREATE TABLE IF NOT EXISTS job_context(
 job TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
 project TEXT NOT NULL DEFAULT '', locked INTEGER NOT NULL DEFAULT 0, options TEXT
);
CREATE TABLE IF NOT EXISTS profile_options(
 profile TEXT PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE, options TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS chat_options(
 chat TEXT PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE, options TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS snippet_versions(
 snippet INTEGER REFERENCES snippets(id) ON DELETE CASCADE,revision INTEGER,body TEXT,created INTEGER,PRIMARY KEY(snippet,revision)
);
CREATE TRIGGER IF NOT EXISTS detach_run BEFORE DELETE ON messages
BEGIN
 INSERT OR IGNORE INTO run_info(run,state,elapsed) SELECT id,OLD.state,OLD.elapsed FROM runs WHERE mid=OLD.id;
 UPDATE runs SET mid=NULL, error=coalesce(nullif(error,''),'原会话已删除') WHERE mid=OLD.id;
END;
-- Earlier versions created a separate execution chat for each plan.
INSERT OR IGNORE INTO message_scope(mid,kind)
 SELECT m.id,'run' FROM runs r JOIN messages m ON m.id=r.mid WHERE m.user=0 AND r.error IS NULL;
INSERT OR IGNORE INTO message_scope(mid,kind)
 SELECT u.id,'run' FROM runs r JOIN messages m ON m.id=r.mid JOIN messages u ON u.id=m.id-1 AND u.chat=m.chat AND u.user=1
 WHERE r.error IS NULL AND EXISTS (SELECT 1 FROM chats c WHERE c.id=m.chat AND c.title=substr(u.body,1,28))
 AND NOT EXISTS(SELECT 1 FROM message_scope s WHERE s.mid=m.id AND s.legacy_run IS NOT NULL)
 AND coalesce(m.notice,'') NOT LIKE '定时投递 · %';
-- Pre-upgrade rows have no tags. Recognize generated markers without mutating user content.
INSERT OR IGNORE INTO message_scope(mid,kind)
 SELECT id,'delivery' FROM messages WHERE user=0 AND notice LIKE '定时投递 · %';
INSERT OR IGNORE INTO message_scope(mid,kind)
 SELECT id,'private' FROM messages WHERE user=1 AND (
 (body LIKE '修改要求：%' AND json_extract(CASE WHEN json_valid(files) THEN files ELSE '[]' END,'$[0].name')='待修改正文')
 OR EXISTS (SELECT 1 FROM extras x JOIN messages reply ON reply.id=x.mid WHERE x.mid=messages.id+1 AND reply.chat=messages.chat AND x.tool IN ('code','web')));
INSERT OR IGNORE INTO message_scope(mid,kind)
 SELECT m.id,'private' FROM messages m JOIN message_scope s ON s.mid=m.id-1
 JOIN messages u ON u.id=s.mid AND m.chat=u.chat WHERE m.user=0 AND u.user=1 AND s.kind='private';
INSERT OR IGNORE INTO job_context(job,locked)
 SELECT id,1 FROM jobs WHERE NOT EXISTS (SELECT 1 FROM bindings WHERE job=jobs.id);
UPDATE jobs SET enabled=0 WHERE id IN (SELECT job FROM job_context WHERE locked=1);

CREATE TABLE IF NOT EXISTS archive_queue(
 mid INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS analysis_files(
 source INTEGER REFERENCES messages(id) ON DELETE CASCADE,
 ordinal INTEGER, mid INTEGER UNIQUE REFERENCES messages(id) ON DELETE CASCADE,
 PRIMARY KEY(source,ordinal)
);
CREATE TABLE IF NOT EXISTS file_versions(
 mid INTEGER REFERENCES messages(id) ON DELETE CASCADE, revision INTEGER,
 data BLOB NOT NULL, created INTEGER, PRIMARY KEY(mid,revision)
);
CREATE INDEX IF NOT EXISTS active_scopes ON message_scope(kind,mid);

CREATE TABLE IF NOT EXISTS code_context(
 mid INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
 project TEXT NOT NULL, mode TEXT NOT NULL, paths TEXT NOT NULL
);
-- A removed connection must not silently reattach to another imported endpoint.
CREATE TRIGGER IF NOT EXISTS detach_profile BEFORE DELETE ON profiles
BEGIN
 DELETE FROM chat_options WHERE chat IN(SELECT id FROM chats WHERE profile=OLD.id);
 UPDATE chats SET profile=NULL WHERE profile=OLD.id;
END;
CREATE TRIGGER IF NOT EXISTS clear_last_chat BEFORE DELETE ON chats
BEGIN
 UPDATE jobs SET last_chat=NULL WHERE last_chat=OLD.id;
END;

-- Public correlation id only. The write capability stays in process memory.
CREATE TABLE IF NOT EXISTS code_reviews(
 mid INTEGER PRIMARY KEY REFERENCES code_context(mid) ON DELETE CASCADE,
 receipt TEXT NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS run_documents(
 run INTEGER PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE, names TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS run_order ON runs(job,started DESC,id DESC);

CREATE TABLE IF NOT EXISTS agent_runs(
 mid INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
 project TEXT NOT NULL,root TEXT NOT NULL,mode TEXT NOT NULL,approval TEXT NOT NULL
);
-- Legacy selected-file turns only stored the project id. Rebinding must
-- invalidate their continuation context, without removing chat messages.
CREATE TRIGGER IF NOT EXISTS detach_selected_files AFTER UPDATE OF root ON projects
WHEN OLD.root IS NOT NEW.root
BEGIN
 UPDATE code_context SET project='' WHERE project=OLD.id
 AND NOT EXISTS(SELECT 1 FROM agent_runs a WHERE a.mid=code_context.mid);
END;
CREATE TABLE IF NOT EXISTS agent_steps(
 id INTEGER PRIMARY KEY AUTOINCREMENT,mid INTEGER NOT NULL REFERENCES agent_runs(mid) ON DELETE CASCADE,
 seq INTEGER NOT NULL,title TEXT NOT NULL,tool TEXT NOT NULL,state TEXT NOT NULL,
 input TEXT NOT NULL,output TEXT NOT NULL DEFAULT 'null',changes TEXT NOT NULL DEFAULT '[]',UNIQUE(mid,seq)
);
CREATE TABLE IF NOT EXISTS agent_tasks(
 mid INTEGER PRIMARY KEY REFERENCES agent_runs(mid) ON DELETE CASCADE,task TEXT NOT NULL
);
-- An explicit switch to ordinary chat terminates automatic project follow-ups.
CREATE TABLE IF NOT EXISTS chat_only(
 mid INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE
);
UPDATE agent_steps SET state='interrupted' WHERE state IN ('waiting','approved','running');
CREATE TRIGGER IF NOT EXISTS protect_agent_root BEFORE UPDATE OF root ON projects
WHEN OLD.root IS NOT NEW.root AND EXISTS(
 SELECT 1 FROM agent_runs r JOIN messages m ON m.id=r.mid WHERE r.project=OLD.id AND m.state='running'
)
BEGIN SELECT RAISE(ABORT,'项目任务正在运行，请先停止后再更换或解绑目录'); END;
CREATE TRIGGER IF NOT EXISTS protect_agent_chat_move BEFORE UPDATE OF folder ON chats
WHEN OLD.folder IS NOT NEW.folder AND EXISTS(
 SELECT 1 FROM agent_runs r JOIN messages m ON m.id=r.mid WHERE m.chat=OLD.id AND m.state='running'
)
BEGIN SELECT RAISE(ABORT,'项目任务正在运行，请先停止后再移动会话'); END;
CREATE TRIGGER IF NOT EXISTS protect_agent_project_delete BEFORE DELETE ON folders
WHEN EXISTS(SELECT 1 FROM agent_runs r JOIN messages m ON m.id=r.mid WHERE r.project=OLD.id AND m.state='running')
BEGIN SELECT RAISE(ABORT,'项目任务正在运行，请先停止后再删除项目'); END;
