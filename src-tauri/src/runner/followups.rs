//! Local per-chat drafts. Only the runner can advance a queue, and only after
//! the predecessor's result is durable. The WebView need not be open on it.
use super::{attachments, start_inner, validate_input, Workspace};
use crate::store::{connect, err, list, pref, text, Result};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde_json::{json, Value as V};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, Manager};

mod editor;
pub(crate) mod steering;

const CHANGED: &str = "会话、连接或项目设置已变化";
const EXPIRED: &str = "这一轮已结束或正在停止，输入已保留";
const LIMIT: i64 = 8;

fn scope(db: &Connection, chat: &str, input: &V) -> Result<Vec<u8>> {
    // Fingerprint the recipient and relevant settings without duplicating
    // account information, connection options or project instructions.
    let binding: String = db
        .query_row(
            "SELECT json_array(c.profile, p.protocol, p.url, p.model, o.options, s.options,
            c.folder, f.kind, f.instructions, project.root, project.docs)
         FROM chats c JOIN profiles p ON p.id=c.profile
         LEFT JOIN chat_options o ON o.chat=c.id LEFT JOIN profile_options s ON s.profile=p.id
         LEFT JOIN folders f ON f.id=c.folder LEFT JOIN projects project ON project.id=f.id
         WHERE c.id=?1 AND c.profile=?2 AND coalesce(c.folder,'')=?3",
            params![chat, text(input, "profile"), text(input, "folder")],
            |row| row.get(0),
        )
        .optional()
        .map_err(err)?
        .ok_or(CHANGED)?;
    let account = pref(db, "billing")?[text(input, "profile")].clone();
    let settings = json!([binding, account, pref(db, "approval")?, pref(db, "tools")?]);
    Ok(Sha256::digest(settings.to_string()).to_vec())
}

// Use the same ordinary-turn contract on entry and on reload. No previously
// approved operations, scheduling fields or explicit tool invocations travel
// through the outbox, even when passed in an unexpected IPC payload.
fn request(a: &V) -> Result<V> {
    let auto = a["autoProject"] == true;
    let plain = a["codeAgent"] == false;
    if auto == plain
        || !text(a, "tool").is_empty()
        || !a["workflow"].is_null()
        || a["agent"] == true
        || a["run"].is_i64()
        || a["revision"].is_i64()
        || a["transient"].as_array().is_some_and(|f| !f.is_empty())
    {
        return Err("指定工具或工作流需要在本轮结束后单独确认发送".into());
    }
    let body = text(a, "body").trim_end();
    let files = attachments(a, "files")?;
    let images = attachments(a, "images")?;
    validate_input(body, &files, &images)?;
    if !super::valid_stored_attachments(&files, &images) {
        return Err("待发消息的附件无效，请重新选择".into());
    }
    let mut input = json!({
        "id":text(a,"id"), "profile":text(a,"profile"), "folder":text(a,"folder"),
        "body": body, "autoProject": auto
    });
    input["files"] = V::Array(files);
    input["images"] = V::Array(images);
    if auto {
        for name in [
            "agentProject",
            "agentRoot",
            "agentApproval",
            "webPrompt",
            "startPaths",
        ] {
            input[name] = a[name].clone();
        }
    } else {
        input["codeAgent"] = false.into();
    }
    Ok(input)
}

fn decode(raw: &str) -> Result<V> {
    request(&serde_json::from_str(raw).map_err(err)?)
}

fn hold(db: &Connection, chat: &str, mid: i64, reason: &str) -> Result<()> {
    db.execute(
        "UPDATE chat_outbox SET reason=?3 WHERE chat=?1 AND after_mid=?2 AND reason=''",
        params![chat, mid, reason],
    )
    .map_err(err)?;
    Ok(())
}

// Called with the active map locked. A manual stop must also hold a queue
// when the last token has arrived or the last reply has just been committed.
pub(crate) fn stop(db: &Connection, chat: &str, mid: i64) -> Result<()> {
    hold(db, chat, mid, "已手动停止")
}

pub(crate) fn held(db: &Connection) -> Result<V> {
    list(
        db,
        "SELECT c.id,c.folder,g.folder AS secondary
         FROM (SELECT DISTINCT chat FROM chat_outbox WHERE reason<>'') q
         JOIN chats c ON c.id=q.chat LEFT JOIN groups g ON g.chat=c.id",
        [],
    )
}

fn validate_target(tx: &Connection, chat: &str, input: &V, mid: i64) -> Result<Vec<u8>> {
    if input["id"] != chat {
        return Err(CHANGED.into());
    }
    let live: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM messages m JOIN extras x ON x.mid=m.id
            WHERE m.id=?1 AND m.chat=?2 AND m.user=0 AND m.state='running'
            AND x.profile=?3 AND x.tool IN ('','agent','project-pending')
            AND m.workflow IS NULL
            AND NOT EXISTS(SELECT 1 FROM message_scope WHERE mid=m.id AND kind IN ('run','revision'))
            AND m.id=(SELECT max(id) FROM visible_chat_messages WHERE chat=?2))",
        params![mid,chat,text(input,"profile")],|r|r.get(0)
    ).map_err(err)?;
    if !live {
        return Err("本轮已结束或无法排队，输入已保留，请在结束后发送".into());
    }
    if input["autoProject"] == true {
        crate::auto_project::Pending::begin(tx, text(input, "folder"), input)?;
    }
    scope(tx, chat, input)
}

// Recheck the original destination before interrupting any live work. The
// selected message stays in place, retaining its scope, attachments and ID.
fn prioritize(db: &mut Connection, chat: &str, mid: i64, item: i64) -> Result<()> {
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(err)?;
    let (raw, original): (String, Vec<u8>) = tx
        .query_row(
            "SELECT payload,scope FROM ordered_outbox
         WHERE id=? AND chat=? AND after_mid=? AND interrupt=0 AND reason='' AND target<>'current' AND editing=''",
            params![item, chat, mid],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(err)?
        .ok_or("待发消息已变化，请重新查看")?;
    let input = decode(&raw)?;
    if validate_target(&tx, chat, &input, mid)? != original {
        return Err(CHANGED.into());
    }
    tx.execute(
        "UPDATE chat_outbox SET interrupt=(id=?3),
         reason=CASE WHEN id=?3 THEN '' ELSE '已改为优先发送其他要求' END
         WHERE chat=?1 AND after_mid=?2 AND reason=''",
        params![chat, mid, item],
    )
    .map_err(err)?;
    tx.commit().map_err(err)
}

fn enqueue(db: &mut Connection, a: &V, mid: i64, interrupt: bool) -> Result<()> {
    let chat = text(a, "id");
    let input = request(a)?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(err)?;
    let fingerprint = validate_target(&tx, chat, &input, mid)?;
    if interrupt {
        hold(&tx, chat, mid, "已改为优先发送新要求")?;
    }
    let target = if !interrupt && steering::eligible(&input) {
        "either"
    } else {
        "next"
    };
    insert(&tx, &input, mid, interrupt, &fingerprint, target)?;
    tx.commit().map_err(err)
}

fn insert(
    tx: &Connection,
    input: &V,
    mid: i64,
    interrupt: bool,
    fingerprint: &[u8],
    target: &str,
) -> Result<()> {
    let chat = text(input, "id");
    let count: i64 = tx
        .query_row(
            "SELECT count(*) FROM chat_outbox WHERE chat=?",
            [chat],
            |r| r.get(0),
        )
        .map_err(err)?;
    if count >= LIMIT {
        return Err(format!(
            "每个会话最多保留 {LIMIT} 条待发消息，请先取回或移除一条"
        ));
    }
    // Read small summaries without decoding the image payload on every
    // focus, navigation or queue change.
    let preview = text(input, "body").chars().take(180).collect::<String>();
    let count = ["files", "images"]
        .iter()
        .map(|k| input[*k].as_array().map_or(0, Vec::len))
        .sum::<usize>();
    tx.execute(
        "INSERT INTO chat_outbox(chat,after_mid,interrupt,scope,preview,attachments,payload) VALUES(?,?,?,?,?,?,?)",
        params![chat, mid, interrupt, fingerprint, preview, count as i64, input.to_string()],
    )
    .map_err(err)?;
    tx.execute(
        "INSERT INTO outbox_order(item,position,target) VALUES(?1,?1,?2)",
        params![tx.last_insert_rowid(), target],
    )
    .map_err(err)?;
    Ok(())
}

// Compare the exact adjacent pair shown by the UI. A late click after a
// withdrawal, a second move or a turn hand-off cannot move a different item.
fn move_queued(db: &mut Connection, chat: &str, mid: i64, left: i64, right: i64) -> Result<()> {
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(err)?;
    let order = list(
        &tx,
        "SELECT q.id,q.position,q.editing FROM ordered_outbox q JOIN messages m ON m.id=q.after_mid AND m.chat=q.chat
         WHERE q.chat=? AND q.after_mid=? AND m.state='running' AND q.reason='' AND q.interrupt=0
           AND q.target<>'current' ORDER BY q.position,q.id",
        params![chat, mid],
    )?;
    let pair = order
        .as_array()
        .unwrap()
        .windows(2)
        .find(|pair| {
            pair[0]["id"] == left
                && pair[1]["id"] == right
                && pair.iter().all(|row| row["editing"] == "")
        })
        .ok_or("待发顺序已变化，请重新查看")?;
    for (item, position) in [(left, &pair[1]["position"]), (right, &pair[0]["position"])] {
        if tx
            .execute(
                "UPDATE outbox_order SET position=? WHERE item=?",
                params![position.as_i64(), item],
            )
            .map_err(err)?
            != 1
        {
            return Err("待发消息已变化，请重新查看".into());
        }
    }
    tx.commit().map_err(err)
}

pub(crate) fn command(app: &AppHandle, db: &mut Connection, a: &V) -> Result<V> {
    let chat = text(a, "id");
    let item = a["item"].as_i64().unwrap_or(0);
    let result = match text(a, "op") {
        "openQueuedText" => return editor::open(db, chat, item),
        "closeQueuedText" => editor::close(db, chat, item, a)?,
        "outbox" => {
            return list(
                db,
                "SELECT id, after_mid AS afterMid, interrupt, reason, preview AS body, attachments, target
             FROM ordered_outbox WHERE chat=? ORDER BY (reason<>''),(target='current') DESC,position,id",
                [chat],
            )
        }
        "queueMessage" | "prioritizeQueued" | "moveQueued" | "steer" => {
            let ws = app.state::<Workspace>();
            let mut active = ws.active.lock().map_err(err)?;
            let run = active
                .get_mut(chat)
                .filter(|run| Some(run.mid) == a["mid"].as_i64() && !run.stop.is_cancelled())
                .ok_or(EXPIRED)?;
            match text(a, "op") {
                "moveQueued" => move_queued(db, chat, run.mid, item, a["next"].as_i64().ok_or("缺少相邻消息")?)?,
                "steer" => {
                    run.steering.submit(db, a, run.mid)?;
                    run.queued = true;
                }
                op => {
                    let promote = op == "prioritizeQueued";
                    let interrupt = promote || a["interrupt"] == true;
                    if promote {
                        prioritize(db, chat, run.mid, item)?;
                    } else {
                        enqueue(db, a, run.mid, interrupt)?;
                    }
                    run.queued = true;
                    // Never cancel on failed validation or failed persistence.
                    if interrupt {
                        run.stop.cancel();
                    }
                }
            }
            V::Null
        }
        "editQueued" => {
            // Hold the item before showing it. Navigation, a new draft or a
            // lost IPC reply must not discard the only copy of the user's work.
            let raw: String = db
                .query_row(
                    "UPDATE chat_outbox SET reason='已暂停自动发送'
                     WHERE chat=? AND id=? AND NOT EXISTS(
                         SELECT 1 FROM outbox_order WHERE item=?2 AND (editing<>'' OR
                         (target='current' AND chat_outbox.reason=''))
                     ) RETURNING payload",
                    params![chat, item],
                    |r| r.get(0),
                )
                .optional()
                .map_err(err)?
                .ok_or("这条消息已经发送或移除")?;
            decode(&raw)?
        }
        "removeQueued" => {
            if db
                .execute(
                    "DELETE FROM chat_outbox WHERE chat=? AND id=? AND NOT EXISTS(
                         SELECT 1 FROM outbox_order WHERE item=?2 AND (editing<>'' OR
                         (target='current' AND chat_outbox.reason=''))
                     )",
                    params![chat, item],
                )
                .map_err(err)?
                == 0
            {
                return Err("这条消息已经发送或移除".into());
            }
            V::Null
        }
        _ => return Err("不支持的排队请求".into()),
    };
    let _ = app.emit_to("main", "outbox-changed", chat);
    Ok(result)
}

pub(super) struct Ticket {
    id: i64,
    after: i64,
    interrupt: bool,
    scope: Vec<u8>,
    // Decode once, outside the active map lock and the write transaction.
    // Keep a malformed item identifiable so the chain can be put on hold.
    input: Result<V>,
}

impl Ticket {
    fn next(db: &Connection, chat: &str, after: i64) -> Result<Option<Self>> {
        db.query_row(
            "SELECT id,interrupt,scope,payload FROM ordered_outbox
            WHERE chat=? AND after_mid=? AND reason='' AND target<>'current' ORDER BY position,id LIMIT 1",
            params![chat, after],
            |r| {
                Ok(Self {
                    id: r.get(0)?,
                    after,
                    interrupt: r.get(1)?,
                    scope: r.get(2)?,
                    input: decode(&r.get::<_, String>(3)?),
                })
            },
        )
        .optional()
        .map_err(err)
    }

    fn input(&self, chat: &str) -> Result<&V> {
        let input = self.input.as_ref().map_err(Clone::clone)?;
        if input["id"] != chat || chat.is_empty() {
            return Err(CHANGED.into());
        }
        Ok(input)
    }

    pub(super) fn check(&self, db: &Connection, chat: &str, model: &str) -> Result<()> {
        let current: bool = db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM chat_outbox q JOIN visible_chat_messages m
                 ON m.chat=q.chat AND m.id=q.after_mid AND m.user=0
             WHERE q.id=?1 AND q.chat=?2 AND q.after_mid=?3 AND q.reason=''
               AND m.model=?4 AND (m.state='done' OR (q.interrupt=1 AND m.state='stopped'))
               AND NOT EXISTS(SELECT 1 FROM outbox_order WHERE item=q.id AND editing<>'')
               AND q.id=(SELECT id FROM ordered_outbox WHERE chat=?2 AND after_mid=?3 AND reason=''
                         ORDER BY (target='current') DESC,position,id LIMIT 1)
               AND m.id=(SELECT max(id) FROM visible_chat_messages WHERE chat=?2))",
                params![self.id, chat, self.after, model],
                |r| r.get(0),
            )
            .map_err(err)?;
        if !current || self.scope != scope(db, chat, self.input(chat)?)? {
            return Err(CHANGED.into());
        }
        Ok(())
    }

    // Regular history deliberately excludes incomplete turns. Only an explicit
    // interruption can introduce its preceding plain-text goal as a reference.
    // Agent/browser history has its own narrower scope rules in scoped_history.
    pub(super) fn add_interrupted_goal(
        &self,
        db: &Connection,
        chat: &str,
        context: &mut Vec<V>,
    ) -> Result<()> {
        if !self.interrupt {
            return Ok(());
        }
        let goal: Option<String> = db
            .query_row(
                "SELECT u.body FROM messages m JOIN messages u ON u.chat=m.chat AND u.id=m.id-1
             JOIN extras x ON x.mid=m.id JOIN chats c ON c.id=m.chat AND c.profile=x.profile
             WHERE m.id=? AND m.chat=? AND m.state='stopped' AND m.workflow IS NULL
               AND x.tool IN ('','project-pending') AND u.user=1 AND u.state='done'
               AND length(u.body) BETWEEN 1 AND 8000
               AND NOT EXISTS(SELECT 1 FROM message_scope WHERE mid IN (m.id,u.id))
               AND NOT EXISTS(SELECT 1 FROM agent_runs WHERE mid=m.id)",
                params![self.after, chat],
                |r| r.get(0),
            )
            .optional()
            .map_err(err)?;
        if let Some(body) = goal {
            let last = context.len().checked_sub(1).ok_or("缺少新的要求")?;
            context.splice(last..last,[
                json!({"user":true,"files":[],"body":format!("【已中断的原要求，仅供理解指代】\n{body}")}),
                json!({"user":false,"files":[],"body":"上一轮已中断。以用户最新要求为准，旧要求不代表新的操作授权。"}),
            ]);
        }
        Ok(())
    }

    pub(super) fn consume(&self, db: &Connection, chat: &str, mid: i64) -> Result<bool> {
        // This and creation of the new turn share one IMMEDIATE transaction.
        let removed = db
            .execute(
                "DELETE FROM chat_outbox WHERE id=? AND chat=? AND after_mid=? AND reason=''",
                params![self.id, chat, self.after],
            )
            .map_err(err)?;
        if removed != 1 {
            return Err(CHANGED.into());
        }
        let more = db
            .execute(
                "UPDATE chat_outbox SET after_mid=? WHERE chat=? AND after_mid=? AND reason=''",
                params![mid, chat, self.after],
            )
            .map_err(err)?;
        Ok(more > 0)
    }
}

fn dispatch(app: &AppHandle, chat: &str, after: i64, saved: bool) -> Result<()> {
    let mut db = connect(&app.state::<Workspace>().path)?;
    if !saved {
        return hold(&db, chat, after, "上一轮保存异常");
    }
    let state: String = db
        .query_row(
            "SELECT state FROM messages WHERE chat=? AND id=?",
            params![chat, after],
            |r| r.get(0),
        )
        .optional()
        .map_err(err)?
        .unwrap_or_default();
    // A correction must never fall through to a fresh, tool-selecting turn.
    if steering::pending(&db, after)? {
        return hold(&db, chat, after, "本轮结束前未能加入补充要求");
    }
    while let Some(ticket) = Ticket::next(&db, chat, after)? {
        match state.as_str() {
            "done" => (),
            "stopped" if ticket.interrupt => (),
            "stopped" => return hold(&db, chat, after, "上一轮已停止"),
            _ => return hold(&db, chat, after, "上一轮未完成"),
        }
        let start = ticket
            .input(chat)
            .and_then(|a| start_inner(app, &mut db, a, Some(&ticket)));
        match start {
            Ok(_) => return Ok(()),
            Err(error) => {
                // If the user withdrew the head during hand-off, try the next
                // eligible item. Otherwise keep the entire chain for review.
                let still_waiting: bool = db.query_row(
                    "SELECT EXISTS(SELECT 1 FROM chat_outbox WHERE id=? AND chat=? AND after_mid=? AND reason='')",
                    params![ticket.id,chat,after], |row|row.get(0)
                ).map_err(err)?;
                if still_waiting {
                    let reason = if error == CHANGED {
                        CHANGED
                    } else {
                        "未能启动下一轮"
                    };
                    hold(&db, chat, after, reason)?;
                    return Err(error);
                }
            }
        }
    }
    Ok(())
}

pub(super) fn advance(app: &AppHandle, chat: &str, after: i64, saved: bool) {
    if let Err(error) = dispatch(app, chat, after, saved) {
        let _ = app.emit_to(
            "main",
            "workspace-error",
            format!("排队消息未发送，请取回检查：{error}"),
        );
    }
    let _ = app.emit_to("main", "outbox-changed", chat);
}

#[cfg(test)]
mod tests {
    use super::*;

    pub(super) fn fixture() -> (Connection, V) {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch("PRAGMA foreign_keys=ON").unwrap();
        crate::store::setup(&db).unwrap();
        db.execute_batch("INSERT INTO profiles(id,model,url,protocol) VALUES('p','m','https://a.example','chat');
            INSERT INTO folders(id,kind) VALUES('f','project');
            INSERT INTO projects(id,root) VALUES('f','root');
            INSERT INTO chats(id,profile,folder) VALUES('c','p','f');
            INSERT INTO messages(id,chat,user,body,model,state) VALUES
              (1,'c',1,'original','','done'), (2,'c',0,'private partial','m','running');
            INSERT INTO extras(mid,profile,tool) VALUES(2,'p','project-pending');
            INSERT INTO chat_options VALUES('c','{\"model\":\"m\"}');").unwrap();
        (
            db,
            json!({"id":"c","profile":"p","body":"next","folder":"f","autoProject":true,
            "agentApproval":"ask","agentRoot":"root","agentProject":"f"}),
        )
    }

    fn next(db: &Connection, after: i64) -> Ticket {
        Ticket::next(db, "c", after).unwrap().unwrap()
    }

    #[test]
    fn reorder_is_scoped_stable_and_changes_real_dispatch_order_without_copying_attachments() {
        let (mut db, mut a) = fixture();
        let mut ids = vec![];
        for body in ["first", "second", "third"] {
            a["body"] = body.into();
            a["files"] = json!([{"name":"note.txt","text":body}]);
            enqueue(&mut db, &a, 2, false).unwrap();
            ids.push(db.last_insert_rowid());
        }
        let head = next(&db, 2);
        let [first, second, third]: [i64; 3] = ids.try_into().unwrap();
        for (chat, mid, a, b) in [
            ("other", 2, first, second),
            ("c", 6, first, second),
            ("c", 2, first, third),
            ("c", 2, first, first),
            ("c", 2, second, first),
        ] {
            assert!(move_queued(&mut db, chat, mid, a, b).is_err());
        }
        move_queued(&mut db, "c", 2, second, third).unwrap();
        move_queued(&mut db, "c", 2, first, third).unwrap();
        assert!(move_queued(&mut db, "c", 2, first, third).is_err());
        let moved = next(&db, 2);
        assert_eq!(moved.id, third);
        assert_eq!(moved.input("c").unwrap()["files"][0]["text"], "third");
        db.execute("UPDATE messages SET state='done' WHERE id=2", [])
            .unwrap();
        assert!(move_queued(&mut db, "c", 2, third, first).is_err());
        assert!(head.check(&db, "c", "m").is_err());
        moved.check(&db, "c", "m").unwrap();
        assert!(moved.consume(&db, "c", 4).unwrap());
        assert_eq!(next(&db, 4).id, first);
        assert!(next(&db, 4).consume(&db, "c", 6).unwrap());
        assert_eq!(next(&db, 6).id, second);
        assert!(!next(&db, 6).consume(&db, "c", 8).unwrap());
        assert_eq!(
            list(&db, "SELECT * FROM outbox_order", []).unwrap(),
            json!([])
        );
    }

    #[test]
    fn held_and_interrupting_drafts_cannot_be_reordered_or_reactivated() {
        let (mut db, a) = fixture();
        enqueue(&mut db, &a, 2, false).unwrap();
        let first = db.last_insert_rowid();
        enqueue(&mut db, &a, 2, false).unwrap();
        let second = db.last_insert_rowid();
        db.execute("UPDATE chat_outbox SET reason='edited' WHERE id=?", [first])
            .unwrap();
        assert!(move_queued(&mut db, "c", 2, first, second).is_err());
        enqueue(&mut db, &a, 2, true).unwrap();
        let active = db.last_insert_rowid();
        assert!(move_queued(&mut db, "c", 2, second, active).is_err());
        assert_eq!(next(&db, 2).id, active);
    }

    #[test]
    fn only_durable_success_can_advance_a_waiting_chain_and_rollbacks_restore_it() {
        let (mut db, mut a) = fixture();
        enqueue(&mut db, &a, 2, false).unwrap();
        a["body"] = "second".into();
        enqueue(&mut db, &a, 2, false).unwrap();
        let first = next(&db, 2);
        assert_eq!(first.input("c").unwrap()["body"], "next");
        for state in ["running", "stopped", "failed", "skipped"] {
            db.execute("UPDATE messages SET state=? WHERE id=2", [state])
                .unwrap();
            assert!(first.check(&db, "c", "m").is_err());
        }
        db.execute("UPDATE messages SET state='done' WHERE id=2", [])
            .unwrap();
        for commit in [false, true] {
            let tx = db.transaction().unwrap();
            first.check(&tx, "c", "m").unwrap();
            assert!(first.consume(&tx, "c", 4).unwrap());
            assert!(Ticket::next(&tx, "c", 2).unwrap().is_none());
            assert_eq!(next(&tx, 4).input("c").unwrap()["body"], "second");
            if commit {
                tx.commit().unwrap();
            }
        }
        assert!(first.check(&db, "c", "m").is_err());
        assert!(first.consume(&db, "c", 5).is_err());
        assert!(!next(&db, 4).consume(&db, "c", 6).unwrap());
    }

    #[test]
    fn changed_recipient_environment_or_history_prevents_automatic_dispatch() {
        let (mut db, a) = fixture();
        enqueue(&mut db, &a, 2, false).unwrap();
        let ticket = next(&db, 2);
        db.execute("UPDATE messages SET state='done' WHERE id=2", [])
            .unwrap();
        assert!(ticket.check(&db, "c", "other").is_err());
        assert!(ticket.input("other").is_err());
        for sql in [
            "UPDATE profiles SET url='https://b.example'",
            "UPDATE profiles SET protocol='responses'",
            "UPDATE profiles SET model='another'",
            "UPDATE chat_options SET options='{}'",
            "UPDATE chats SET profile='another'",
            "UPDATE chats SET folder=''",
            "UPDATE folders SET instructions='new'",
            "UPDATE projects SET root='other'",
            "INSERT INTO prefs VALUES('approval','\"fullAccess\"')",
            "INSERT INTO prefs VALUES('billing','{\"p\":{\"mode\":\"member\"}}')",
            "INSERT INTO messages(chat,user,state) VALUES('c',0,'done')",
            "DELETE FROM chat_outbox",
            "UPDATE chat_outbox SET reason='taken'",
        ] {
            let tx = db.transaction().unwrap();
            tx.execute_batch(sql).unwrap();
            assert!(ticket.check(&tx, "c", "m").is_err(), "{sql}");
        }
        ticket.check(&db, "c", "m").unwrap();
    }

    #[test]
    fn interrupt_preserves_older_drafts_and_only_references_an_unscoped_user_goal() {
        let (mut db, mut a) = fixture();
        enqueue(&mut db, &a, 2, false).unwrap();
        a["body"] = "correction".into();
        a["service"] = "ignored-service".into();
        a["previousRequest"] = "ignored-task".into();
        a["reviewId"] = "ignored-review".into();
        enqueue(&mut db, &a, 2, true).unwrap();
        let ticket = next(&db, 2);
        let input = ticket.input("c").unwrap();
        assert_eq!(input["body"], "correction");
        assert!(!input.to_string().contains("ignored-"));
        db.execute("UPDATE messages SET state='stopped' WHERE id=2", [])
            .unwrap();
        ticket.check(&db, "c", "m").unwrap();
        let mut context = vec![json!({"body":"correction"})];
        ticket.add_interrupted_goal(&db, "c", &mut context).unwrap();
        assert!(text(&context[0], "body").contains("original"));
        assert_eq!(context[2]["body"], "correction");
        assert!(!json!(context).to_string().contains("private partial"));
        db.execute(
            "INSERT INTO message_scope(mid,kind) VALUES(2,'private')",
            [],
        )
        .unwrap();
        let mut private = vec![json!({"body":"correction"})];
        ticket.add_interrupted_goal(&db, "c", &mut private).unwrap();
        assert_eq!(private.len(), 1);
        assert!(!ticket.consume(&db, "c", 4).unwrap());
        assert_eq!(
            db.query_row(
                "SELECT count(*) FROM chat_outbox WHERE reason<>''",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            1
        );
    }

    #[test]
    fn restart_holds_drafts_without_replay_and_chat_deletion_removes_them() {
        let (mut db, mut a) = fixture();
        a["files"] = json!([{"name":"sample.txt","text":"local-file"}]);
        a["images"] = json!([{"mediaType":"image/png","data":"pixels"}]);
        enqueue(&mut db, &a, 2, true).unwrap();
        let ticket = next(&db, 2);
        crate::store::setup(&db).unwrap();
        assert!(Ticket::next(&db, "c", 2).unwrap().is_none());
        assert!(ticket.check(&db, "c", "m").is_err());
        let payload: String = db
            .query_row(
                "SELECT payload FROM chat_outbox WHERE reason='应用已重启'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        let input: V = serde_json::from_str(&payload).unwrap();
        assert_eq!(input["images"], a["images"]);
        assert_eq!(input["files"], a["files"]);
        db.execute("DELETE FROM chats WHERE id='c'", []).unwrap();
        assert_eq!(
            db.query_row("SELECT count(*) FROM chat_outbox", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
    }

    #[test]
    fn only_a_live_matching_draft_can_replace_an_active_turn() {
        let (mut db, mut a) = fixture();
        enqueue(&mut db, &a, 2, false).unwrap();
        let first = next(&db, 2);
        a["body"] = "correction".into();
        a["files"] = json!([{"name":"readme.txt","text":"example"}]);
        enqueue(&mut db, &a, 2, false).unwrap();
        let second = db.last_insert_rowid();
        assert!(prioritize(&mut db, "c", 9, second).is_err());
        assert!(prioritize(&mut db, "other", 2, second).is_err());
        db.execute("UPDATE projects SET root='moved'", []).unwrap();
        assert!(prioritize(&mut db, "c", 2, second).is_err());
        assert_eq!(next(&db, 2).id, first.id);
        db.execute("UPDATE projects SET root='root'", []).unwrap();
        prioritize(&mut db, "c", 2, second).unwrap();
        let promoted = next(&db, 2);
        assert_eq!(promoted.id, second);
        assert!(promoted.interrupt);
        assert_eq!(promoted.input("c").unwrap()["files"], a["files"]);
        assert!(prioritize(&mut db, "c", 2, first.id).is_err());
        assert_eq!(held(&db).unwrap().as_array().unwrap().len(), 1);
    }

    #[test]
    fn a_late_stop_prevents_dispatch_without_touching_the_next_generation() {
        let (mut db, a) = fixture();
        enqueue(&mut db, &a, 2, false).unwrap();
        let first = next(&db, 2);
        assert_eq!(held(&db).unwrap(), json!([]));
        db.execute("UPDATE messages SET state='done' WHERE id=2", [])
            .unwrap();
        stop(&db, "c", 1).unwrap();
        first.check(&db, "c", "m").unwrap();
        stop(&db, "c", 2).unwrap();
        assert!(first.check(&db, "c", "m").is_err());
        assert_eq!(
            held(&db).unwrap(),
            json!([{"id":"c","folder":"f","secondary":null}])
        );
    }

    #[test]
    fn invalid_or_outdated_input_and_failed_interrupt_do_not_change_the_queue() {
        let (mut db, a) = fixture();
        for (key, value) in [
            ("workflow", json!(3)),
            ("tool", json!("code")),
            ("agent", true.into()),
            ("agentRoot", "changed".into()),
            ("agentApproval", "fullAccess".into()),
            ("agentProject", "f2".into()),
            ("codeAgent", false.into()),
            ("profile", "other".into()),
            ("images", json!([{"mediaType":"image/tiff","data":"data"}])),
            ("files", json!([1, 2, 3, 4, 5])),
            ("body", " ".into()),
        ] {
            let mut bad = a.clone();
            bad[key] = value;
            assert!(enqueue(&mut db, &bad, 2, true).is_err(), "{key}");
        }
        assert!(enqueue(&mut db, &a, 4, true).is_err());
        assert!(Ticket::next(&db, "c", 2).unwrap().is_none());
        for _ in 0..LIMIT {
            enqueue(&mut db, &a, 2, false).unwrap();
        }
        let head = next(&db, 2);
        assert!(enqueue(&mut db, &a, 2, true).is_err());
        assert_eq!(next(&db, 2).id, head.id);
    }
}
