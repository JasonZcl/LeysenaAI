//! A project correction belongs to the current turn, never a new tool decision.
//! The outbox is the durable source of truth. The watch only wakes the parent
//! model or an approval wait, and is deliberately independent of Stop and Pause.
use super::{decode, insert, request, validate_target, Workspace, CHANGED, EXPIRED};
use crate::runner::{valid_stored_attachments, validate_input};
use crate::store::{connect, err, text, Result};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde_json::{json, Value as V};
use tauri::{AppHandle, Emitter};
use tokio::sync::watch;

#[derive(Clone, Copy, PartialEq)]
enum State {
    Ready,
    Pending,
    Closed,
}

#[derive(Clone)]
pub(crate) struct Channel(watch::Sender<State>);

impl Default for Channel {
    fn default() -> Self {
        Self(watch::channel(State::Ready).0)
    }
}

impl Channel {
    pub(crate) fn waiting(&self) -> bool {
        *self.0.borrow() == State::Pending
    }

    pub(crate) async fn notified(&self) {
        let mut rx = self.0.subscribe();
        let _ = rx.wait_for(|state| *state == State::Pending).await;
    }

    // Admission, consumption and sealing all use the same active-map lock.
    // A late correction either invalidates finish or stays in the composer.
    pub(super) fn submit(&self, db: &mut Connection, a: &V, mid: i64) -> Result<()> {
        if *self.0.borrow() == State::Closed {
            return Err(EXPIRED.into());
        }
        let chat = text(a, "id");
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(err)?;
        let item = if let Some(item) = a["item"].as_i64() {
            let (raw, original): (String, Vec<u8>) = tx
                .query_row(
                    "SELECT payload,scope FROM ordered_outbox WHERE id=? AND chat=? AND after_mid=?
                 AND target='either' AND reason='' AND interrupt=0 AND editing=''",
                    params![item, chat, mid],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()
                .map_err(err)?
                .ok_or("这条消息已变化，无法加入本轮")?;
            let input = decode(&raw)?;
            if !eligible(&input) || validate_target(&tx, chat, &input, mid)? != original {
                return Err(CHANGED.into());
            }
            item
        } else {
            let input = request(a)?;
            if !eligible(&input) {
                return Err("请将指定文件或普通对话排到下一轮".into());
            }
            let scope = validate_target(&tx, chat, &input, mid)?;
            insert(&tx, &input, mid, false, &scope, "either")?;
            tx.last_insert_rowid()
        };
        // Acceptance order matters even when taking an older queued item.
        tx.execute(
            "UPDATE outbox_order SET target='current',position=(
                SELECT coalesce(max(position),0)+1 FROM ordered_outbox
                WHERE chat=? AND target='current' AND reason=''
            ) WHERE item=?",
            params![chat, item],
        )
        .map_err(err)?;
        // Check the whole turn before the UI releases its draft. An invalid
        // supplement cannot interrupt an in-flight model request or approval.
        merged_input(&tx, mid)?;
        tx.commit().map_err(err)?;
        self.0.send_replace(State::Pending);
        Ok(())
    }

    pub(crate) fn apply(
        &self,
        app: &AppHandle,
        ws: &Workspace,
        mid: i64,
        task: &mut V,
    ) -> Result<bool> {
        if !self.waiting() {
            return Ok(false);
        }
        let active = ws.active.lock().map_err(err)?;
        let mut db = connect(&ws.path)?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(err)?;
        let input = merged_input(&tx, mid)?;
        if active
            .get(&input.chat)
            .is_none_or(|run| run.mid != mid || run.stop.is_cancelled())
        {
            return Err(EXPIRED.into());
        }
        input.save(&tx, mid)?;
        tx.commit().map_err(err)?;
        self.0.send_replace(State::Ready);
        drop(active);
        let chat = input.chat.clone();
        input.apply(task);
        let _ = app.emit_to("main", "outbox-changed", &chat);
        let _ = app.emit_to("main", "changed", json!({"id":chat,"mid":mid}));
        Ok(true)
    }

    pub(crate) fn seal(&self, ws: &Workspace) -> Result<bool> {
        let _active = ws.active.lock().map_err(err)?;
        if self.waiting() {
            return Ok(false);
        }
        self.0.send_replace(State::Closed);
        Ok(true)
    }
}

pub(super) fn eligible(input: &V) -> bool {
    input["autoProject"] == true
        && !text(input, "agentRoot").is_empty()
        && (input["startPaths"].is_null()
            || input["startPaths"].as_array().is_some_and(Vec::is_empty))
}

// This check runs inside the same IMMEDIATE transaction as the durable
// tool-start marker. A watch notification alone would leave a commit race.
pub(crate) fn pending(db: &Connection, mid: i64) -> Result<bool> {
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM outbox_order o JOIN chat_outbox q ON q.id=o.item
         WHERE q.after_mid=? AND o.target='current' AND q.reason='')",
        [mid],
        |r| r.get(0),
    )
    .map_err(err)
}

struct Input {
    chat: String,
    suffix: String,
    files: Vec<V>,
    // None keeps the existing pictures in SQLite and in the model context.
    // Avoid loading megabytes of base64 twice for a text-only correction.
    images: Option<Vec<V>>,
}

impl Input {
    fn save(&self, tx: &Connection, mid: i64) -> Result<()> {
        // Keep the existing private question/answer pair, its id, and its
        // separate original agent_tasks goal. Search, recall and scoped
        // continuation all see exactly the text admitted to the parent.
        let images = self
            .images
            .as_ref()
            .map(serde_json::to_string)
            .transpose()
            .map_err(err)?;
        let writes = tx.execute(
            "UPDATE messages SET body=body||?,files=?,images=coalesce(?,images) WHERE id=?-1 AND chat=? AND user=1",
            params![self.suffix,serde_json::to_string(&self.files).map_err(err)?,
                images,mid,self.chat],
        ).map_err(err)?;
        let removed = tx
            .execute(
                "DELETE FROM chat_outbox WHERE after_mid=? AND chat=? AND reason=''
             AND id IN (SELECT item FROM outbox_order WHERE target='current')",
                params![mid, self.chat],
            )
            .map_err(err)?;
        if writes != 1 || removed == 0 {
            return Err(EXPIRED.into());
        }
        Ok(())
    }

    fn apply(self, task: &mut V) {
        // Pin the corrections to the goal across context trimming, preserving
        // any initial continuation prefix and all completed tool/result pairs.
        task["body"] = format!("{}{}", text(task, "body"), self.suffix).into();
        task["files"] = V::Array(self.files);
        if let Some(images) = self.images {
            task["images"] = V::Array(images);
        }
    }
}

fn merged_input(db: &Connection, mid: i64) -> Result<Input> {
    let (chat, body, files, acp): (String, String, String, bool) = db
        .query_row(
            "SELECT m.chat,u.body,u.files,p.protocol='acp'
         FROM agent_runs r JOIN messages m ON m.id=r.mid AND m.user=0
         JOIN messages u ON u.id=m.id-1 AND u.chat=m.chat AND u.user=1 AND u.state='done'
         JOIN message_scope s ON s.mid=m.id AND s.kind='private'
         JOIN message_scope t ON t.mid=u.id AND t.kind='private'
         JOIN chats c ON c.id=m.chat AND c.folder=r.project
         JOIN projects project ON project.id=c.folder AND project.root=r.root AND r.root<>''
         JOIN extras x ON x.mid=m.id AND x.profile=c.profile AND x.tool='agent'
         JOIN profiles p ON p.id=c.profile
         WHERE m.id=? AND m.state='running' AND r.mode IN ('apply','inspect','preview')",
            [mid],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()
        .map_err(err)?
        .ok_or("仅运行中的项目检查、预览或修改可以补充要求")?;
    let mut result = Input {
        chat,
        suffix: String::new(),
        files: serde_json::from_str(&files).map_err(err)?,
        images: None,
    };
    let mut stmt = db.prepare(
        "SELECT payload,scope FROM ordered_outbox WHERE chat=? AND after_mid=? AND target='current'
         AND reason='' AND interrupt=0 ORDER BY position,id",
    ).map_err(err)?;
    let mut rows = stmt.query(params![result.chat, mid]).map_err(err)?;
    while let Some(row) = rows.next().map_err(err)? {
        let mut input = decode(row.get_ref(0).map_err(err)?.as_str().map_err(err)?)?;
        if !eligible(&input)
            || validate_target(db, &result.chat, &input, mid)?
                != row.get::<_, Vec<u8>>(1).map_err(err)?
        {
            return Err(CHANGED.into());
        }
        let prompt = text(&input, "body");
        result.suffix.push_str("\n\n【本轮补充】\n");
        result.suffix.push_str(if prompt.is_empty() {
            "请参考新增附件。"
        } else {
            prompt
        });
        result.files.append(input["files"].as_array_mut().unwrap());
        let added = input["images"].as_array_mut().unwrap();
        if !added.is_empty() {
            if acp {
                return Err("当前官方客户端连接只支持文字资料".into());
            }
            if result.images.is_none() {
                let raw: String = db
                    .query_row("SELECT images FROM messages WHERE id=?-1", [mid], |r| {
                        r.get(0)
                    })
                    .map_err(err)?;
                result.images = Some(serde_json::from_str(&raw).map_err(err)?);
            }
            result.images.as_mut().unwrap().append(added);
        }
        if result.files.len() > 4 || result.images.as_ref().is_some_and(|v| v.len() > 4) {
            return Err("本轮合计最多 4 份文字资料和 4 张图片，可以排到下一轮发送".into());
        }
    }
    if result.suffix.is_empty() {
        return Err(EXPIRED.into());
    }
    let images = result.images.as_deref().unwrap_or_default();
    if !valid_stored_attachments(&result.files, images) {
        return Err("本轮附件已失效，请核对后重新发送".into());
    }
    validate_input(&(body + &result.suffix), &result.files, images)?;
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::super::{enqueue, move_queued, prioritize, stop, tests::fixture, Ticket};
    use super::*;

    fn project() -> (Connection, V, Channel) {
        let (db, a) = fixture();
        db.execute_batch(
            "INSERT INTO message_scope(mid,kind) VALUES(1,'private'),(2,'private');
             INSERT INTO agent_runs VALUES(2,'f','root','apply','ask');
             INSERT INTO agent_tasks VALUES(2,'original');
             UPDATE extras SET tool='agent' WHERE mid=2;",
        )
        .unwrap();
        (db, a, Channel::default())
    }

    fn prompt(db: &Connection) -> String {
        db.query_row("SELECT body FROM messages WHERE id=1", [], |r| r.get(0))
            .unwrap()
    }

    #[test]
    fn only_an_active_private_matching_project_can_receive_a_correction() {
        for sql in [
            "UPDATE agent_runs SET mode='web'",
            "UPDATE agent_runs SET mode='browser'",
            "UPDATE agent_runs SET root='other'",
            "UPDATE agent_runs SET project='other'",
            "UPDATE extras SET tool='project-pending'",
            "UPDATE extras SET profile='other'",
            "DELETE FROM message_scope WHERE mid=1",
            "UPDATE message_scope SET kind='run' WHERE mid=2",
            "UPDATE messages SET state='done' WHERE id=2",
            "UPDATE messages SET workflow=4 WHERE id=2",
            "INSERT INTO messages(id,chat,user,state) VALUES(3,'c',0,'done')",
        ] {
            let (mut db, a, channel) = project();
            db.execute_batch(sql).unwrap();
            assert!(channel.submit(&mut db, &a, 2).is_err(), "{sql}");
            assert!(!channel.waiting());
            assert!(!pending(&db, 2).unwrap());
        }
        for mode in ["inspect", "preview", "apply"] {
            let (mut db, a, channel) = project();
            db.execute("UPDATE agent_runs SET mode=?", [mode]).unwrap();
            channel.submit(&mut db, &a, 2).unwrap();
            assert!(channel.waiting());
            assert!(pending(&db, 2).unwrap());
            assert_eq!(
                db.query_row("SELECT mode FROM agent_runs", [], |r| r.get::<_, String>(0))
                    .unwrap(),
                mode
            );
        }
    }

    #[test]
    fn invalid_corrections_never_wake_the_parent_or_change_a_pending_approval() {
        let (mut db, a, channel) = project();
        db.execute_batch("INSERT INTO agent_steps(mid,seq,title,tool,state,input) VALUES(2,1,'edit','write_file','waiting','{}')").unwrap();
        for (key, value) in [
            ("id", json!("other")),
            ("profile", json!("other")),
            ("agentApproval", json!("fullAccess")),
            ("agentProject", json!("other")),
            ("agentRoot", json!("another")),
            ("startPaths", json!(["a.ts"])),
            ("tool", json!("code")),
            ("workflow", json!(7)),
            ("body", json!(" ")),
            ("item", json!(345)),
            ("images", json!([{"mediaType":"image/png","data":""}])),
        ] {
            let mut candidate = a.clone();
            candidate[key] = value;
            assert!(channel.submit(&mut db, &candidate, 2).is_err(), "{key}");
        }
        let plain = json!({"id":"c","folder":"f","profile":"p","body":"secret","codeAgent":false});
        assert!(channel.submit(&mut db, &plain, 2).is_err());
        enqueue(&mut db, &plain, 2, false).unwrap();
        let item = json!({"id":"c","item":db.last_insert_rowid()});
        assert!(channel.submit(&mut db, &item, 2).is_err());
        channel.0.send_replace(State::Closed);
        assert!(channel.submit(&mut db, &a, 2).is_err());
        assert!(!channel.waiting());
        assert!(!pending(&db, 2).unwrap());
        assert_eq!(prompt(&db), "original");
        assert_eq!(
            db.query_row("SELECT state FROM agent_steps", [], |r| r
                .get::<_, String>(0))
                .unwrap(),
            "waiting"
        );
    }

    #[test]
    fn direct_and_promoted_corrections_follow_acceptance_order_and_preserve_other_drafts() {
        let (mut db, mut a, channel) = project();
        let mut items = Vec::new();
        for word in ["B", "C", "later"] {
            a["body"] = word.into();
            enqueue(&mut db, &a, 2, false).unwrap();
            items.push(db.last_insert_rowid());
        }
        a["body"] = "A".into();
        channel.submit(&mut db, &a, 2).unwrap();
        for item in &items[..2] {
            let promote = json!({"id":"c","item":item,"body":"ignored"});
            channel.submit(&mut db, &promote, 2).unwrap();
            assert!(channel.submit(&mut db, &promote, 2).is_err());
        }
        a["body"] = "D".into();
        channel.submit(&mut db, &a, 2).unwrap();
        assert!(prioritize(&mut db, "c", 2, items[0]).is_err());
        assert!(move_queued(&mut db, "c", 2, items[0], items[1]).is_err());
        let input = merged_input(&db, 2).unwrap();
        assert_eq!(
            input.suffix,
            ["A", "B", "C", "D"]
                .map(|body| format!("\n\n【本轮补充】\n{body}"))
                .join("")
        );
        // An interrupted transaction restores the original and the whole inbox.
        let tx = db.transaction().unwrap();
        input.save(&tx, 2).unwrap();
        tx.rollback().unwrap();
        assert_eq!(prompt(&db), "original");
        assert!(pending(&db, 2).unwrap());
        let tx = db.transaction().unwrap();
        input.save(&tx, 2).unwrap();
        tx.commit().unwrap();
        let mut task = json!({"user":true,"body":"prefix\noriginal"});
        input.apply(&mut task);
        assert_eq!(task["body"], format!("prefix\n{}", prompt(&db)));
        assert_eq!(
            db.query_row("SELECT task FROM agent_tasks", [], |r| r
                .get::<_, String>(0))
                .unwrap(),
            "original"
        );
        assert!(!pending(&db, 2).unwrap());
        assert!(merged_input(&db, 2).is_err());
        assert_eq!(Ticket::next(&db, "c", 2).unwrap().unwrap().id, items[2]);
    }

    #[test]
    fn text_only_update_leaves_existing_pictures_in_place() {
        let (mut db, a, channel) = project();
        let pictures = json!([{"mediaType":"image/png","data":"previous"}]);
        db.execute(
            "UPDATE messages SET images=? WHERE id=1",
            [pictures.to_string()],
        )
        .unwrap();
        channel.submit(&mut db, &a, 2).unwrap();
        let input = merged_input(&db, 2).unwrap();
        assert!(input.images.is_none());
        let tx = db.transaction().unwrap();
        input.save(&tx, 2).unwrap();
        tx.commit().unwrap();
        let mut task = json!({"body":"original","images":pictures});
        input.apply(&mut task);
        assert_eq!(task["images"], pictures);
        let stored: String = db
            .query_row("SELECT images FROM messages WHERE id=1", [], |r| r.get(0))
            .unwrap();
        assert_eq!(stored, pictures.to_string());
    }

    #[test]
    fn the_combined_attachment_and_text_budget_is_checked_before_acceptance() {
        let (mut db, mut a, channel) = project();
        let file = json!({"name":"note.txt","text":"local"});
        let image = json!({"mediaType":"image/png","data":"pixels"});
        db.execute(
            "UPDATE messages SET files=?,images=? WHERE id=1",
            params![json!([file]).to_string(), json!([image]).to_string()],
        )
        .unwrap();
        a["files"] = json!([file, file, file]);
        a["images"] = json!([image, image, image]);
        db.execute("UPDATE profiles SET protocol='acp'", [])
            .unwrap();
        assert!(channel.submit(&mut db, &a, 2).is_err());
        assert!(!channel.waiting());
        db.execute("UPDATE profiles SET protocol='chat'", [])
            .unwrap();
        channel.submit(&mut db, &a, 2).unwrap();
        assert!(channel.submit(&mut db, &a, 2).is_err());
        a["images"] = json!([]);
        a["files"] = json!([]);
        a["body"] = "一".repeat(128000).into();
        assert!(channel.submit(&mut db, &a, 2).is_err());
        let input = merged_input(&db, 2).unwrap();
        assert_eq!(input.files.len(), 4);
        assert_eq!(input.images.as_ref().unwrap().len(), 4);
        assert_eq!(input.suffix.matches("next").count(), 1);
    }

    #[test]
    fn scope_change_stop_and_restart_never_turn_pending_corrections_into_new_requests() {
        for restart in [false, true] {
            let (mut db, a, channel) = project();
            channel.submit(&mut db, &a, 2).unwrap();
            assert!(Ticket::next(&db, "c", 2).unwrap().is_none());
            db.execute("UPDATE chat_options SET options='{}'", [])
                .unwrap();
            assert!(merged_input(&db, 2).is_err());
            if restart {
                crate::store::setup(&db).unwrap();
            } else {
                stop(&db, "c", 2).unwrap();
            }
            assert!(!pending(&db, 2).unwrap());
            assert_eq!(prompt(&db), "original");
            assert!(Ticket::next(&db, "c", 2).unwrap().is_none());
            assert_eq!(
                db.query_row(
                    "SELECT preview FROM chat_outbox WHERE reason<>''",
                    [],
                    |r| r.get::<_, String>(0)
                )
                .unwrap(),
                "next"
            );
        }
    }

    #[tokio::test]
    async fn a_preexisting_correction_wakes_late_listeners_even_with_no_receiver_at_submit_time() {
        let (mut db, a, channel) = project();
        let parent = channel.clone();
        channel.submit(&mut db, &a, 2).unwrap();
        tokio::time::timeout(std::time::Duration::from_secs(1), parent.notified())
            .await
            .unwrap();
        assert!(channel.waiting());
    }
}
