//! A sequence belongs to one visible reply, after routing frames are filtered.
//! The webview can catch up without asking the provider to repeat a request.
use crate::store::{connect, err, Result};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::{
    future::Future,
    path::Path,
    sync::{Arc, Mutex, MutexGuard},
    time::{Duration, Instant},
};

struct Published {
    sequence: u64,
    body: String,
    last_activity: Instant,
}

impl Default for Published {
    fn default() -> Self {
        Self {
            sequence: 0,
            body: String::new(),
            last_activity: Instant::now(),
        }
    }
}

#[derive(Clone, Default)]
pub struct LiveReply(Arc<Mutex<Published>>);

impl LiveReply {
    fn published(&self) -> MutexGuard<'_, Published> {
        self.0.lock().unwrap_or_else(|error| error.into_inner())
    }

    pub(super) fn append(&self, chunk: &str) -> u64 {
        let mut reply = self.published();
        reply.body.push_str(chunk);
        reply.sequence += 1;
        reply.last_activity = Instant::now();
        reply.sequence
    }

    // A heartbeat never needs to serialize or count the accumulated text.
    pub fn activity(&self) -> (u64, u64) {
        let reply = self.published();
        (
            reply.sequence,
            reply.last_activity.elapsed().as_millis() as u64,
        )
    }

    pub fn resumed(&self) {
        self.published().last_activity = Instant::now();
    }

    pub fn snapshot(&self) -> Value {
        let reply = self.published();
        json!({"sequence":reply.sequence, "body":reply.body})
    }

    // The timer also runs while a connection is quiet or paused. At most one
    // write is in flight. A busy database must not block streaming or stop.
    pub(super) async fn save_during<T>(
        &self,
        path: &Path,
        chat: &str,
        mid: i64,
        created: i64,
        request: impl Future<Output = T>,
    ) -> T {
        let saving = async {
            let mut offset = 0;
            loop {
                tokio::time::sleep(Duration::from_secs(2)).await;
                let chunk = self.published().body[offset..].to_owned();
                if chunk.is_empty() {
                    continue;
                }
                let path = path.to_owned();
                let id = chat.to_owned();
                let size = chunk.len();
                let saved = tokio::task::spawn_blocking(move || {
                    let db = connect(&path)?;
                    db.busy_timeout(Duration::from_millis(100)).map_err(err)?;
                    checkpoint(&db, &id, mid, created, offset, &chunk)
                })
                .await;
                // A failed write leaves the bytes pending for the next tick.
                if matches!(saved, Ok(Ok(true))) {
                    offset += size;
                }
            }
        };
        tokio::select! {
            biased;
            result = request => result,
            _ = saving => unreachable!(),
        }
    }
}

fn checkpoint(
    db: &Connection,
    chat: &str,
    mid: i64,
    created: i64,
    offset: usize,
    chunk: &str,
) -> Result<bool> {
    // Cancellation can race a blocking SQLite operation. The identity check,
    // state check and append must be one statement, including on row ID reuse.
    db.execute(
        "INSERT INTO reply_checkpoints(mid,start_byte,chunk)
         SELECT m.id,?4,?5 FROM messages m JOIN extras e ON e.mid=m.id
         WHERE m.id=?1 AND m.chat=?2 AND m.created=?3 AND m.state='running'
           AND m.user=0 AND e.tool IN ('','project-pending') AND m.workflow IS NULL
           AND NOT EXISTS (SELECT 1 FROM message_scope WHERE mid=m.id)",
        params![mid, chat, created, offset as i64, chunk],
    )
    .map(|changed| changed == 1)
    .map_err(err)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::{list, query, setup};

    #[test]
    fn idle_time_restarts_on_text_and_resume_without_changing_sequence() {
        let live = LiveReply::default();
        live.published().last_activity -= Duration::from_secs(60);
        assert!(live.activity().1 >= 60_000);
        assert_eq!(live.append("段落"), 1);
        assert!(live.activity().1 < 30_000);
        live.published().last_activity -= Duration::from_secs(60);
        live.resumed();
        let (sequence, idle) = live.activity();
        assert_eq!(sequence, 1);
        assert!(idle < 30_000);
        assert_eq!(live.snapshot()["body"], "段落");
    }

    fn seed(db: &Connection) {
        setup(db).unwrap();
        db.execute_batch(
            "INSERT INTO chats(id,profile) VALUES('c','p');
             INSERT INTO messages(id,chat,user,created,state,body) VALUES
              (1,'c',1,100,'done','问题'), (2,'c',0,100,'running','');
             INSERT INTO extras(mid,profile,tool) VALUES(2,'p','');
             INSERT INTO chat_only(mid) VALUES(2);",
        )
        .unwrap();
    }

    fn pending(db: &Connection) -> i64 {
        db.query_row("SELECT count(*) FROM reply_checkpoints", [], |row| {
            row.get(0)
        })
        .unwrap()
    }

    #[test]
    fn reopening_restores_partial_unicode_text_once_and_allows_manual_retry() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("workspace.sqlite3");
        let db = connect(&path).unwrap();
        seed(&db);
        let first = "第一段 🌐\n";
        assert!(checkpoint(&db, "c", 2, 100, 0, first).unwrap());
        assert!(checkpoint(&db, "c", 2, 100, first.len(), "下一行").unwrap());
        drop(db);
        let mut db = connect(&path).unwrap();
        for _ in 0..2 {
            setup(&db).unwrap();
            let rows = query(&mut db, &json!({"op":"messages","id":"c"})).unwrap();
            assert_eq!(rows[1]["body"], "第一段 🌐\n下一行");
            assert_eq!(rows[1]["state"], "stopped");
            assert_eq!(rows[1]["canRetry"], 1);
            assert!(rows[1]["notice"]
                .as_str()
                .unwrap()
                .contains("已保留部分回复"));
            assert_eq!(pending(&db), 0);
            super::super::check_chat_retry(&db, 2, "c", "p").unwrap();
            assert_eq!(
                super::super::retry_request(&db, 2).unwrap()["codeAgent"],
                false
            );
        }
    }

    #[test]
    fn completion_and_cancellation_discard_stale_checkpoints_atomically() {
        for state in ["done", "stopped", "failed"] {
            let db = Connection::open_in_memory().unwrap();
            seed(&db);
            assert!(checkpoint(&db, "c", 2, 100, 0, "过期").unwrap());
            db.execute(
                "UPDATE messages SET body='最终正文',state=? WHERE id=2",
                [state],
            )
            .unwrap();
            assert_eq!(pending(&db), 0);
            assert!(!checkpoint(&db, "c", 2, 100, 0, "迟到的文字").unwrap());
            setup(&db).unwrap();
            let rows = list(&db, "SELECT body,state FROM messages WHERE id=2", []).unwrap();
            assert_eq!(rows[0], json!({"body":"最终正文","state":state}));
        }
    }

    #[test]
    fn only_the_original_unscoped_chat_can_checkpoint_text() {
        let db = Connection::open_in_memory().unwrap();
        seed(&db);
        assert!(!checkpoint(&db, "different", 2, 100, 0, "旧消息").unwrap());
        assert!(!checkpoint(&db, "c", 2, 101, 0, "重用的编号").unwrap());
        db.execute("UPDATE extras SET tool='agent'", []).unwrap();
        assert!(!checkpoint(&db, "c", 2, 100, 0, "操作").unwrap());
        db.execute_batch(
            "UPDATE extras SET tool=''; INSERT INTO message_scope(mid,kind) VALUES(2,'private')",
        )
        .unwrap();
        assert!(!checkpoint(&db, "c", 2, 100, 0, "私有资料").unwrap());
        assert_eq!(pending(&db), 0);
    }
}
