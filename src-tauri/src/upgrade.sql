-- Additive upgrade: keep old row layouts for the 0.2/0.3 importer.
CREATE TABLE IF NOT EXISTS message_scope(
 mid INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
 kind TEXT NOT NULL, legacy_run TEXT, source INTEGER REFERENCES messages(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS legacy_run ON message_scope(legacy_run);
CREATE INDEX IF NOT EXISTS chat_folder_order
 ON chats(coalesce(folder,''),pinned DESC,updated DESC,id DESC);
CREATE INDEX IF NOT EXISTS group_members ON groups(folder,chat);
-- Save only new, already displayed text. On restart the running -> stopped
-- transition restores the last contiguous prefix, never a model control frame.
CREATE TABLE IF NOT EXISTS reply_checkpoints(
 mid INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
 start_byte INTEGER NOT NULL, chunk TEXT NOT NULL,
 PRIMARY KEY(mid,start_byte)
) WITHOUT ROWID;
CREATE TRIGGER IF NOT EXISTS settle_reply_checkpoints AFTER UPDATE OF state ON messages
WHEN OLD.state='running' AND NEW.state<>'running'
 AND EXISTS (SELECT 1 FROM reply_checkpoints WHERE mid=NEW.id)
BEGIN
 UPDATE messages SET body=(
   SELECT group_concat(chunk,'') FROM (
     SELECT chunk FROM reply_checkpoints WHERE mid=NEW.id ORDER BY start_byte
   )
 ) WHERE id=NEW.id AND NEW.state IN ('failed','stopped') AND coalesce(NEW.body,'')='';
 DELETE FROM reply_checkpoints WHERE mid=NEW.id;
END;
CREATE TABLE IF NOT EXISTS run_info(
 run INTEGER PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
 legacy_id TEXT UNIQUE, state TEXT, elapsed INTEGER
);
-- Older databases can predate detach_run. Clear dangling message ids before
-- SQLite can reuse them, retaining existing errors and recorded outcomes.
UPDATE runs SET mid=NULL, error=coalesce(nullif(error,''),'原会话已删除')
 WHERE mid IS NOT NULL AND NOT EXISTS(SELECT 1 FROM messages WHERE id=runs.mid);
-- Startup holds the workspace lock. An attempt with no reply, failure or
-- recorded outcome was interrupted before a message could be attached.
UPDATE runs SET error='上次运行在生成回复前中断'
 WHERE mid IS NULL AND error IS NULL
 AND NOT EXISTS(SELECT 1 FROM run_info WHERE run=runs.id);
CREATE TABLE IF NOT EXISTS job_context(
 job TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
 project TEXT NOT NULL DEFAULT '', locked INTEGER NOT NULL DEFAULT 0, options TEXT
);
CREATE TRIGGER IF NOT EXISTS reset_job_options AFTER UPDATE OF profile ON jobs
WHEN OLD.profile IS NOT NEW.profile
BEGIN
 UPDATE job_context SET options=NULL WHERE job=NEW.id;
END;
CREATE TABLE IF NOT EXISTS profile_options(
 profile TEXT PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE, options TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS model_capabilities(
 profile TEXT PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
 ticket TEXT NOT NULL, controls TEXT NOT NULL DEFAULT '{}'
);
-- Replacing connection settings can also replace the API credential.
CREATE TRIGGER IF NOT EXISTS invalidate_model_capabilities AFTER INSERT ON profile_options
BEGIN
 DELETE FROM model_capabilities WHERE profile=NEW.profile;
END;
CREATE TABLE IF NOT EXISTS chat_options(
 chat TEXT PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE, options TEXT NOT NULL
);
-- A queued request is a draft until the runner has atomically created its
-- message pair. It must never participate in history, search or tool routing.
CREATE TABLE IF NOT EXISTS chat_outbox(
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 chat TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
 after_mid INTEGER NOT NULL, interrupt INTEGER NOT NULL,
 scope BLOB NOT NULL, reason TEXT NOT NULL DEFAULT '',
 preview TEXT NOT NULL, attachments INTEGER NOT NULL, payload TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS chat_outbox_order ON chat_outbox(chat,after_mid,id);
CREATE INDEX IF NOT EXISTS chat_outbox_held ON chat_outbox(chat) WHERE reason<>'';
-- Reordering must not change draft identities or rewrite large attachments.
-- Drafts from older releases keep their insertion order and are held below.
CREATE TABLE IF NOT EXISTS outbox_order(
 item INTEGER PRIMARY KEY REFERENCES chat_outbox(id) ON DELETE CASCADE,
 position INTEGER NOT NULL,
 target TEXT NOT NULL CHECK(target IN ('next','either','current')),
 editing TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS outbox_current ON outbox_order(item) WHERE target='current';
CREATE VIEW IF NOT EXISTS ordered_outbox AS
 SELECT q.*,coalesce(o.position,q.id) AS position,coalesce(o.target,'next') AS target,
        coalesce(o.editing,'') AS editing
 FROM chat_outbox q LEFT JOIN outbox_order o ON o.item=q.id;
-- Settle an editor and its queue in the same commit as the previous
-- response. No stale text can go out while its replacement is being typed.
CREATE TRIGGER IF NOT EXISTS hold_edited_queue AFTER UPDATE OF state ON messages
WHEN OLD.state='running' AND NEW.state<>'running' AND EXISTS(
 SELECT 1 FROM chat_outbox q JOIN outbox_order o ON o.item=q.id
 WHERE q.chat=NEW.chat AND q.after_mid=NEW.id AND q.reason='' AND o.editing<>''
)
BEGIN
 UPDATE chat_outbox SET reason='本轮结束时仍在编辑待发消息'
 WHERE chat=NEW.chat AND after_mid=NEW.id AND reason='';
END;
-- No network or tool requests are replayed automatically across a restart.
UPDATE chat_outbox SET reason='应用已重启' WHERE reason='';
UPDATE outbox_order SET editing='' WHERE editing<>'';
-- Repair only the old six-level Responses gateway fallback. A provider's own
-- list must survive upgrades, even when it contains the same six IDs.
-- Keep malformed legacy values intact. CASE short-circuits JSON parsing even
-- when SQLite changes the order of joins or WHERE predicates.
CREATE TEMP TABLE IF NOT EXISTS legacy_ultra_fallback AS
 SELECT c.profile,m.key AS model FROM model_capabilities c
 JOIN profiles p ON p.id=c.profile,
 json_each(CASE WHEN json_valid(c.controls) THEN c.controls ELSE '{}' END) m
 WHERE p.protocol='responses' AND lower(m.key)='gpt-6.3-astra'
 AND CASE WHEN m.type='object' THEN
   json_extract(m.value,'$.declared')=0
   AND json_extract(m.value,'$.levels')='["low","medium","high","xhigh","max","ultra"]'
 ELSE 0 END;
UPDATE chat_options SET options=json_set(options,'$.reasoningEffort','max')
 FROM chats c JOIN legacy_ultra_fallback f ON f.profile=c.profile
 WHERE chat_options.chat=c.id AND CASE WHEN json_valid(options) THEN
   f.model=json_extract(options,'$.model')
   AND json_extract(options,'$.gatewayOptions')=1
   AND json_extract(options,'$.reasoningEffort')='ultra'
 ELSE 0 END;
UPDATE job_context SET options=json_set(options,'$.reasoningEffort','max')
 FROM jobs j JOIN legacy_ultra_fallback f ON f.profile=j.profile
 WHERE job_context.job=j.id AND CASE WHEN json_valid(options) THEN
   f.model=json_extract(options,'$.model')
   AND json_extract(options,'$.gatewayOptions')=1
   AND json_extract(options,'$.reasoningEffort')='ultra'
 ELSE 0 END;
DROP TABLE temp.legacy_ultra_fallback;
CREATE TABLE IF NOT EXISTS snippet_versions(
 snippet INTEGER REFERENCES snippets(id) ON DELETE CASCADE,revision INTEGER,body TEXT,created INTEGER,PRIMARY KEY(snippet,revision)
);
CREATE TRIGGER IF NOT EXISTS detach_run BEFORE DELETE ON messages
BEGIN
 INSERT OR IGNORE INTO run_info(run,state,elapsed) SELECT id,OLD.state,OLD.elapsed FROM runs WHERE mid=OLD.id;
 UPDATE runs SET mid=NULL, error=coalesce(nullif(error,''),'原会话已删除') WHERE mid=OLD.id;
END;
-- Earlier versions created a separate execution chat for each plan.
-- SQLite keeps CROSS JOIN operands in this order. Start with actual runs
-- and look up both message IDs, even before the database has statistics.
-- Starting with the user rows can scan the same long chat once per prompt.
INSERT OR IGNORE INTO message_scope(mid,kind)
 SELECT m.id,'run' FROM runs r CROSS JOIN messages m ON m.id=r.mid
 WHERE m.user=0 AND r.error IS NULL;
INSERT OR IGNORE INTO message_scope(mid,kind)
 SELECT u.id,'run' FROM runs r CROSS JOIN messages m ON m.id=r.mid
 CROSS JOIN messages u ON u.id=m.id-1 AND u.chat=m.chat AND u.user=1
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
-- Saved analysis files use message IDs for storage, but never take the
-- place of a conversation turn in search, paging, retries or follow-ups.
CREATE VIEW IF NOT EXISTS visible_chat_messages AS
 SELECT m.* FROM messages m
 WHERE NOT EXISTS(SELECT 1 FROM analysis_files WHERE mid=m.id);
-- The prompt row is already marked done while its paired reply is running.
-- Do not replay a failed prompt (or its files) on retry or in project excerpts.
-- Keep unpaired legacy rows and never pair messages across conversations.
CREATE VIEW IF NOT EXISTS completed_chat_messages AS
 SELECT m.id,m.chat,m.user,m.body,m.files FROM visible_chat_messages m
 WHERE m.state='done'
   AND NOT EXISTS (SELECT 1 FROM message_scope WHERE mid=m.id)
   AND NOT EXISTS (
     SELECT 1 FROM messages reply
     WHERE m.user=1 AND reply.id=m.id+1 AND reply.chat=m.chat
       AND reply.user=0 AND reply.state<>'done'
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

-- Task center visibility is independent of chat history, favorites and artifacts.
-- Scheduled tasks retain their marks even if their original chat is removed.
CREATE TABLE IF NOT EXISTS task_center_marks(
 mid INTEGER UNIQUE REFERENCES messages(id) ON DELETE CASCADE,
 run INTEGER UNIQUE REFERENCES runs(id) ON DELETE CASCADE,
 mark TEXT NOT NULL CHECK(mark IN ('pinned','hidden')),
 CHECK((mid IS NULL) <> (run IS NULL))
);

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
-- Child agents have their own lifecycle; project tool steps are not children.
CREATE TABLE IF NOT EXISTS agent_children(
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 mid INTEGER NOT NULL REFERENCES agent_runs(mid) ON DELETE CASCADE,
 name TEXT NOT NULL,task TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('running','done','failed','stopped','interrupted')),
 steps INTEGER NOT NULL DEFAULT 0 CHECK(steps>=0),current_step TEXT NOT NULL DEFAULT '',
 result TEXT NOT NULL DEFAULT '',started INTEGER NOT NULL,finished INTEGER,
 CHECK((state='running' AND finished IS NULL) OR (state<>'running' AND finished IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS agent_children_parent ON agent_children(mid,id DESC);
CREATE INDEX IF NOT EXISTS agent_children_active ON agent_children(mid,id) WHERE state='running';
-- A side table keeps existing child CHECK constraints and historical rows
-- intact. Only unfinished children can have a pending queue marker.
CREATE TABLE IF NOT EXISTS agent_child_queue(
 child INTEGER PRIMARY KEY REFERENCES agent_children(id) ON DELETE CASCADE
);
CREATE TRIGGER IF NOT EXISTS require_running_queued_child BEFORE INSERT ON agent_child_queue
WHEN NOT EXISTS(
 SELECT 1 FROM agent_children c JOIN messages m ON m.id=c.mid
 WHERE c.id=NEW.child AND c.state='running' AND m.state='running'
)
BEGIN SELECT RAISE(ABORT,'任务已结束，不能加入子智能体队列'); END;
CREATE TRIGGER IF NOT EXISTS clear_agent_child_queue AFTER UPDATE OF state ON agent_children
WHEN NEW.state<>'running'
BEGIN DELETE FROM agent_child_queue WHERE child=NEW.id; END;
CREATE TRIGGER IF NOT EXISTS require_running_child_parent BEFORE INSERT ON agent_children
WHEN NOT EXISTS(SELECT 1 FROM messages WHERE id=NEW.mid AND state='running')
BEGIN SELECT RAISE(ABORT,'父任务已结束，不能派发子智能体'); END;
CREATE TRIGGER IF NOT EXISTS settle_agent_children AFTER UPDATE OF state ON messages
WHEN coalesce(NEW.state,'') NOT IN ('running','paused','waiting','queued','pending')
BEGIN
 UPDATE agent_children
 SET state=CASE NEW.state WHEN 'failed' THEN 'failed' WHEN 'stopped' THEN 'stopped' ELSE 'interrupted' END,
     finished=max(started,CAST((julianday('now')-2440587.5)*86400000 AS INTEGER))
 WHERE mid=NEW.id AND state='running';
END;
-- Run this before startup restores the parent message states. A child that
-- never reported completion must not become successful with its parent.
UPDATE agent_children SET state='interrupted',
 finished=max(started,CAST((julianday('now')-2440587.5)*86400000 AS INTEGER))
 WHERE state='running';
-- An explicit switch to ordinary chat terminates automatic project follow-ups.
CREATE TABLE IF NOT EXISTS chat_only(
 mid INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE
);
-- Only a new, explicitly automatic request can opt into a tool-capable retry.
-- Older rows with an empty tool have no trustworthy record of that choice.
CREATE TABLE IF NOT EXISTS automatic_retries(
 mid INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
 project TEXT NOT NULL,root TEXT NOT NULL,approval TEXT NOT NULL,paths TEXT NOT NULL
);
-- A generated office workflow is a result, not an explicit choice to carry
-- into an edited question. Keep only its message id after activation.
CREATE TABLE IF NOT EXISTS automatic_workflows(
 mid INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE
);
-- A selected tool or a completed answer ends the pending decision. In the
-- event of an interruption, preserve its original scope for a manual retry.
CREATE TRIGGER IF NOT EXISTS clear_automatic_retry AFTER UPDATE OF tool ON extras
WHEN OLD.tool='project-pending' AND (NEW.tool<>'' OR EXISTS(
 SELECT 1 FROM messages WHERE id=NEW.mid AND (state='done' OR workflow IS NOT NULL)
))
BEGIN
 INSERT INTO automatic_workflows(mid)
 SELECT id FROM messages WHERE id=NEW.mid AND workflow IS NOT NULL AND NEW.tool='';
 DELETE FROM automatic_retries WHERE mid=NEW.mid;
END;
UPDATE extras SET tool='' WHERE tool='project-pending' AND mid IN (SELECT mid FROM automatic_retries);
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

-- Shared identity and visibility rules for listing, pinning and retention.
-- A scheduled run is keyed by its run id, even after the chat is detached.
CREATE VIEW IF NOT EXISTS task_center_entries AS
SELECT e.*,
       CASE WHEN e.run IS NULL THEN e.mid END AS mark_mid,
       coalesce(mm.mark,rm.mark,'')='pinned' AS pinned,
       CASE WHEN e.state IN ('done','stopped','failed') AND e.base_at>0
            THEN e.base_at+max(0,coalesce(e.elapsed,0)) END AS finished_at
FROM (
 SELECT m.id AS id,m.id AS mid,r.id AS run,coalesce(r.started,m.created) AS created,
        coalesce(m.created,r.started) AS base_at,
        CASE WHEN m.state IN ('running','paused','waiting','queued','pending') THEN m.state
             ELSE coalesce(i.state,m.state) END AS state,
        coalesce(i.elapsed,m.elapsed) AS elapsed
 FROM messages m JOIN chats c ON c.id=m.chat
 LEFT JOIN runs r ON r.id=(SELECT id FROM runs WHERE mid=m.id ORDER BY id DESC LIMIT 1)
 LEFT JOIN run_info i ON i.run=r.id
 WHERE m.user=0
   AND NOT EXISTS(SELECT 1 FROM message_scope WHERE mid=m.id AND kind IN ('delivery','note','revision','file','removed_run'))
   AND NOT EXISTS(SELECT 1 FROM analysis_files WHERE mid=m.id)
 UNION ALL
 SELECT -r.id-1,NULL,r.id,r.started,r.started,
        coalesce(i.state,CASE WHEN r.error IS NULL THEN 'running' ELSE 'failed' END),i.elapsed
 FROM runs r LEFT JOIN run_info i ON i.run=r.id
 WHERE r.mid IS NULL
) e
LEFT JOIN task_center_marks mm ON e.run IS NULL AND mm.mid=e.mid
LEFT JOIN task_center_marks rm ON rm.run=e.run
WHERE coalesce(mm.mark,rm.mark,'')<>'hidden';
