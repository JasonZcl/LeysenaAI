//! Edit a queued prompt without removing it, replacing the composer draft,
//! or sending its attachment contents over IPC. A per-open token prevents
//! a delayed save or cancel from overwriting a newer edit.
use super::{decode, request, CHANGED};
use crate::store::{err, id, text, Result};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde_json::{json, Value as V};

const STALE: &str = "待发消息已变化，请重新打开编辑";

pub(super) fn open(db: &mut Connection, chat: &str, item: i64) -> Result<V> {
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(err)?;
    // Once the previous reply has committed, the runner may already have
    // read the payload. Do not start an edit during that hand-off.
    let raw: String = tx.query_row(
        "SELECT payload FROM ordered_outbox q WHERE q.chat=? AND q.id=? AND (
            q.reason<>'' OR (q.interrupt=0 AND q.target<>'current' AND EXISTS(
                SELECT 1 FROM messages m WHERE m.id=q.after_mid AND m.chat=q.chat AND m.state='running'
            )))",
        params![chat, item], |r| r.get(0),
    ).optional().map_err(err)?.ok_or(STALE)?;
    let input = decode(&raw)?;
    if input["id"] != chat {
        return Err(CHANGED.into());
    }
    let token = id();
    // A reopened editor takes over a lost IPC response or WebView reload.
    // Older held drafts may not have an outbox_order record yet.
    tx.execute(
        "INSERT INTO outbox_order(item,position,target,editing) VALUES(?1,?1,'next',?2)
         ON CONFLICT(item) DO UPDATE SET editing=excluded.editing",
        params![item, token],
    )
    .map_err(err)?;
    tx.commit().map_err(err)?;
    let mut attachments = vec![];
    for key in ["files", "images"] {
        for attachment in input[key].as_array().unwrap() {
            let name = text(attachment, "name");
            attachments.push(if name.trim().is_empty() {
                "图片"
            } else {
                name
            });
        }
    }
    Ok(json!({"token":token,"body":input["body"],"attachments":attachments}))
}

pub(super) fn close(db: &mut Connection, chat: &str, item: i64, a: &V) -> Result<V> {
    let token = text(a, "token");
    if token.is_empty() {
        return Err(STALE.into());
    }
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(err)?;
    if tx
        .execute(
            "UPDATE outbox_order SET editing='' WHERE item=? AND editing=?
          AND EXISTS(SELECT 1 FROM chat_outbox WHERE id=item AND chat=?)",
            params![item, token, chat],
        )
        .map_err(err)?
        != 1
    {
        return Err(STALE.into());
    }
    if !a["body"].is_null() {
        let body = a["body"].as_str().ok_or("待发消息正文无效")?;
        let raw: String = tx
            .query_row("SELECT payload FROM chat_outbox WHERE id=?", [item], |r| {
                r.get(0)
            })
            .map_err(err)?;
        let mut input: V = serde_json::from_str(&raw).map_err(err)?;
        if input["id"] != chat {
            return Err(CHANGED.into());
        }
        input["body"] = body.into();
        if input["autoProject"] == true {
            // The browser route separately validates URL spacing against body.
            input["webPrompt"] = a["webPrompt"].clone();
        }
        let checked = request(&input)?;
        let preview = text(&checked, "body").chars().take(180).collect::<String>();
        tx.execute(
            "UPDATE chat_outbox SET payload=?,preview=? WHERE id=?",
            params![checked.to_string(), preview, item],
        )
        .map_err(err)?;
    }
    tx.commit().map_err(err)?;
    Ok(V::Null)
}

#[cfg(test)]
mod tests {
    use super::super::{enqueue, move_queued, prioritize, tests::fixture, Ticket};
    use super::*;

    #[test]
    fn edits_only_text_in_place_and_preserves_identity_order_and_scope() {
        let (mut db, mut a) = fixture();
        enqueue(&mut db, &a, 2, false).unwrap();
        let first = db.last_insert_rowid();
        a["body"] = "原要求".into();
        a["files"] = json!([{"name":"note.txt","text":"secret"}]);
        a["images"] = json!([{"mediaType":"image/png","data":"payload"}]);
        enqueue(&mut db, &a, 2, false).unwrap();
        let item = db.last_insert_rowid();
        move_queued(&mut db, "c", 2, first, item).unwrap();
        assert!(open(&mut db, "other", item).is_err());
        let old = open(&mut db, "c", item).unwrap();
        assert_eq!(old["attachments"], json!(["note.txt", "图片"]));
        assert!(!old.to_string().contains("secret") && !old.to_string().contains("payload"));
        assert!(prioritize(&mut db, "c", 2, item).is_err());
        assert!(move_queued(&mut db, "c", 2, item, first).is_err());
        let edit = open(&mut db, "c", item).unwrap();
        assert!(close(&mut db, "c", item, &old).is_err());
        assert!(close(&mut db, "other", item, &edit).is_err());
        let save = json!({"token":edit["token"],"body":"    新要求  ","webPrompt":"新要求",
            "profile":"other","agentApproval":"full","files":[],"images":[]});
        close(&mut db, "c", item, &save).unwrap();
        assert!(close(&mut db, "c", item, &save).is_err());
        db.execute("UPDATE messages SET state='done' WHERE id=2", [])
            .unwrap();
        assert!(open(&mut db, "c", item).is_err());
        let next = Ticket::next(&db, "c", 2).unwrap().unwrap();
        next.check(&db, "c", "m").unwrap();
        assert_eq!(next.id, item);
        let input = next.input("c").unwrap();
        assert_eq!(input["body"], "    新要求");
        assert_eq!(input["webPrompt"], "新要求");
        for key in ["files", "images", "profile", "agentApproval"] {
            assert_eq!(input[key], a[key]);
        }
    }

    #[test]
    fn invalid_save_keeps_editor_open_and_cancel_releases_original_prompt() {
        let (mut db, a) = fixture();
        enqueue(&mut db, &a, 2, false).unwrap();
        let item = db.last_insert_rowid();
        let edit = open(&mut db, "c", item).unwrap();
        for body in [json!(false), json!(" "), json!("a".repeat(128001))] {
            assert!(close(
                &mut db,
                "c",
                item,
                &json!({"token":edit["token"],"body":body})
            )
            .is_err());
        }
        close(&mut db, "c", item, &json!({"token":edit["token"]})).unwrap();
        db.execute("UPDATE messages SET state='done' WHERE id=2", [])
            .unwrap();
        let next = Ticket::next(&db, "c", 2).unwrap().unwrap();
        next.check(&db, "c", "m").unwrap();
        assert_eq!(next.input("c").unwrap()["body"], "next");
    }

    #[test]
    fn finishing_during_edit_holds_entire_chain_and_never_reactivates_legacy_drafts() {
        let (mut db, a) = fixture();
        for _ in 0..2 {
            enqueue(&mut db, &a, 2, false).unwrap();
        }
        let item = db.last_insert_rowid();
        let edit = open(&mut db, "c", item).unwrap();
        db.execute("UPDATE messages SET state='done' WHERE id=2", [])
            .unwrap();
        close(
            &mut db,
            "c",
            item,
            &json!({"token":edit["token"],"body":"updated"}),
        )
        .unwrap();
        assert!(Ticket::next(&db, "c", 2).unwrap().is_none());
        db.execute("DELETE FROM outbox_order", []).unwrap();
        let reopened = open(&mut db, "c", item).unwrap();
        assert_eq!(reopened["body"], "updated");
        crate::store::setup(&db).unwrap();
        assert!(close(&mut db, "c", item, &reopened).is_err());
        assert!(Ticket::next(&db, "c", 2).unwrap().is_none());
        assert_eq!(open(&mut db, "c", item).unwrap()["body"], "updated");
    }
}
