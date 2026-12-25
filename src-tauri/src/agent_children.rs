use crate::store::{err, now, Result};
use rusqlite::{params, Connection};

pub fn start(db: &Connection, mid: i64, name: &str, task: &str) -> Result<i64> {
    let name = name.trim();
    let task = task.trim();
    if name.is_empty()
        || name.chars().count() > 32
        || name.contains('\n')
        || name.contains('\r')
        || task.is_empty()
    {
        return Err("子智能体需要任务说明，以及 1 至 32 个字符的单行名称".into());
    }
    db.execute(
        "INSERT INTO agent_children(mid,name,task,state,started) VALUES(?,?,?,'running',?)",
        params![mid, name, task, now()],
    )
    .map_err(err)?;
    Ok(db.last_insert_rowid())
}

pub fn enqueue(db: &Connection, mid: i64, name: &str, task: &str) -> Result<i64> {
    // Commit the child and its queue marker together so readers cannot observe
    // a running child before the dispatcher has actually activated it.
    in_savepoint(db, || {
        let id = start(db, mid, name, task)?;
        db.execute("INSERT INTO agent_child_queue(child) VALUES(?)", [id])
            .map_err(err)?;
        Ok(id)
    })
}

pub fn activate(db: &Connection, id: i64) -> Result<()> {
    in_savepoint(db, || {
        let changed = db
            .execute(
                "UPDATE agent_children SET started=?
             WHERE id=? AND state='running'
               AND EXISTS(SELECT 1 FROM agent_child_queue WHERE child=agent_children.id)
               AND EXISTS(SELECT 1 FROM messages WHERE id=agent_children.mid AND state='running')",
                params![now(), id],
            )
            .map_err(err)?;
        if changed != 1 {
            return Err("子智能体已启动或已结束，不能再次激活".into());
        }
        db.execute("DELETE FROM agent_child_queue WHERE child=?", [id])
            .map_err(err)?;
        Ok(())
    })
}

// The public API accepts &Connection and is also used inside a batch's outer
// transaction. Savepoints preserve both standalone and nested atomicity.
fn in_savepoint<T>(db: &Connection, action: impl FnOnce() -> Result<T>) -> Result<T> {
    struct Guard<'a>(&'a Connection, bool);
    impl Drop for Guard<'_> {
        fn drop(&mut self) {
            if self.1 {
                let _ = self.0.execute_batch(
                    "ROLLBACK TO leysena_agent_child_write; RELEASE leysena_agent_child_write;",
                );
            }
        }
    }
    db.execute_batch("SAVEPOINT leysena_agent_child_write;")
        .map_err(err)?;
    let mut guard = Guard(db, true);
    let value = action()?;
    db.execute_batch("RELEASE leysena_agent_child_write;")
        .map_err(err)?;
    guard.1 = false;
    Ok(value)
}

pub fn progress(db: &Connection, id: i64, steps: i64, title: &str) -> Result<()> {
    valid_steps(steps)?;
    // Ignore late events after cancellation and out-of-order progress updates.
    db.execute(
        "UPDATE agent_children SET steps=?,current_step=?
         WHERE id=? AND state='running' AND steps<=?
           AND NOT EXISTS(SELECT 1 FROM agent_child_queue WHERE child=agent_children.id)",
        params![steps, title, id, steps],
    )
    .map_err(err)?;
    Ok(())
}

pub fn finish(db: &Connection, id: i64, state: &str, steps: i64, result: &str) -> Result<()> {
    valid_state(state)?;
    valid_steps(steps)?;
    // Only the first terminal event wins. A cancelled child cannot be revived
    // by a delayed provider reply or overwrite an already completed result.
    db.execute(
        "UPDATE agent_children SET state=?,steps=max(steps,?),result=?,finished=max(started,?)
         WHERE id=? AND state='running'",
        params![state, steps, result, now(), id],
    )
    .map_err(err)?;
    Ok(())
}

pub fn settle(db: &Connection, mid: i64, state: &str) -> Result<()> {
    valid_state(state)?;
    db.execute(
        "UPDATE agent_children SET state=?,finished=max(started,?) WHERE mid=? AND state='running'",
        params![state, now(), mid],
    )
    .map_err(err)?;
    Ok(())
}

fn valid_state(state: &str) -> Result<()> {
    if matches!(state, "done" | "failed" | "stopped" | "interrupted") {
        Ok(())
    } else {
        Err("子智能体结束状态无效".into())
    }
}

fn valid_steps(steps: i64) -> Result<()> {
    if steps >= 0 {
        Ok(())
    } else {
        Err("子智能体步骤数量无效".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::list;
    use serde_json::{json, Value as V};

    fn workspace() -> Connection {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch("PRAGMA foreign_keys=ON").unwrap();
        crate::store::setup(&db).unwrap();
        db.execute_batch(
            "INSERT INTO folders VALUES('p','项目','project','');
             INSERT INTO projects(id,root) VALUES('p','root');
             INSERT INTO chats VALUES('a','会话',1,0,'p','');
             INSERT INTO messages(id,chat,user,body,state) VALUES(2,'a',0,'执行任务','running');
             INSERT INTO agent_runs VALUES(2,'p','root','apply','ask');",
        )
        .unwrap();
        db
    }

    fn child(db: &Connection, id: i64) -> V {
        list(db, "SELECT * FROM agent_children WHERE id=?", [id]).unwrap()[0].clone()
    }

    fn queued(db: &Connection, id: i64) -> bool {
        db.query_row(
            "SELECT EXISTS(SELECT 1 FROM agent_child_queue WHERE child=?)",
            [id],
            |row| row.get(0),
        )
        .unwrap()
    }

    #[test]
    fn queued_child_only_starts_once_and_records_actual_activation_time() {
        let db = workspace();
        let id = enqueue(&db, 2, "检查入口", "核对入口组件").unwrap();
        assert!(queued(&db, id));
        assert_eq!(child(&db, id)["finished"], V::Null);
        progress(&db, id, 1, "尚未执行的步骤").unwrap();
        assert_eq!(child(&db, id)["steps"], 0);
        assert_eq!(child(&db, id)["current_step"], "");
        db.execute("UPDATE agent_children SET started=1 WHERE id=?", [id])
            .unwrap();
        let activated_at = now();
        activate(&db, id).unwrap();
        assert!(!queued(&db, id));
        assert!(child(&db, id)["started"].as_i64().unwrap() >= activated_at);
        assert!(activate(&db, id).is_err());
        progress(&db, id, 1, "读取入口").unwrap();
        finish(&db, id, "done", 1, "入口正常").unwrap();
        let done = child(&db, id);
        assert!(activate(&db, id).is_err());
        assert_eq!(child(&db, id), done);
    }

    #[test]
    fn queue_and_activation_participate_in_the_callers_batch_transaction() {
        let mut db = workspace();
        let tx = db.transaction().unwrap();
        let first = enqueue(&tx, 2, "任务一", "批量派发").unwrap();
        let second = enqueue(&tx, 2, "任务二", "批量派发").unwrap();
        activate(&tx, first).unwrap();
        assert!(!queued(&tx, first));
        assert!(queued(&tx, second));
        tx.rollback().unwrap();
        assert_eq!(
            list(&db, "SELECT id FROM agent_children", []).unwrap(),
            json!([])
        );
        assert_eq!(
            list(&db, "SELECT child FROM agent_child_queue", []).unwrap(),
            json!([])
        );
        let tx = db.transaction().unwrap();
        let committed = enqueue(&tx, 2, "任务三", "提交批次").unwrap();
        tx.commit().unwrap();
        assert!(queued(&db, committed));
    }

    #[test]
    fn queue_insert_failure_rolls_back_only_its_own_child() {
        let mut db = workspace();
        db.execute_batch(
            "CREATE TRIGGER reject_test_queue BEFORE INSERT ON agent_child_queue
             WHEN (SELECT name FROM agent_children WHERE id=NEW.child)='拒绝'
             BEGIN SELECT RAISE(ABORT,'测试排队失败'); END;",
        )
        .unwrap();
        let tx = db.transaction().unwrap();
        let kept = enqueue(&tx, 2, "保留", "之前排队的任务").unwrap();
        assert!(enqueue(&tx, 2, "拒绝", "不能遗留半条任务").is_err());
        assert_eq!(
            list(&tx, "SELECT id FROM agent_children", []).unwrap(),
            json!([{"id":kept}])
        );
        assert!(queued(&tx, kept));
        tx.commit().unwrap();
    }

    #[test]
    fn finishing_a_queued_child_removes_marker_and_cannot_be_revived() {
        let db = workspace();
        let id = enqueue(&db, 2, "检查入口", "等待运行").unwrap();
        finish(&db, id, "stopped", 0, "用户已停止").unwrap();
        assert!(!queued(&db, id));
        let stopped = child(&db, id);
        assert_eq!(stopped["state"], "stopped");
        assert!(stopped["finished"].is_i64());
        assert!(activate(&db, id).is_err());
        finish(&db, id, "done", 1, "迟到结果").unwrap();
        assert!(db
            .execute("INSERT INTO agent_child_queue VALUES(?)", [id])
            .is_err());
        assert_eq!(child(&db, id), stopped);
    }

    #[test]
    fn lifecycle_preserves_progress_and_final_result() {
        let db = workspace();
        let before = now();
        let id = start(&db, 2, "检查入口", "核对入口组件").unwrap();
        let running = child(&db, id);
        assert_eq!(running["state"], "running");
        assert_eq!(running["steps"], 0);
        assert!(running["started"].as_i64().unwrap() >= before);
        assert_eq!(running["finished"], V::Null);
        progress(&db, id, 2, "核对导入路径").unwrap();
        progress(&db, id, 1, "延迟的旧步骤").unwrap();
        assert_eq!(child(&db, id)["current_step"], "核对导入路径");
        finish(&db, id, "done", 3, "入口文件正常").unwrap();
        let done = child(&db, id);
        assert_eq!(done["state"], "done");
        assert_eq!(done["steps"], 3);
        assert_eq!(done["result"], "入口文件正常");
        assert!(done["finished"].as_i64().unwrap() >= before);
        progress(&db, id, 9, "过期步骤").unwrap();
        finish(&db, id, "failed", 9, "过期结果").unwrap();
        assert_eq!(child(&db, id), done);
    }

    #[test]
    fn settling_only_changes_unfinished_children_of_the_parent() {
        let db = workspace();
        let done = start(&db, 2, "已完成", "任务一").unwrap();
        let pending = start(&db, 2, "待结束", "任务二").unwrap();
        let waiting = enqueue(&db, 2, "排队中", "任务三").unwrap();
        finish(&db, done, "done", 1, "完成结果").unwrap();
        let original = child(&db, done);
        settle(&db, 999, "failed").unwrap();
        assert_eq!(child(&db, pending)["state"], "running");
        settle(&db, 2, "stopped").unwrap();
        assert_eq!(child(&db, waiting)["state"], "stopped");
        assert!(!queued(&db, waiting));
        assert!(activate(&db, waiting).is_err());
        assert_eq!(child(&db, done), original);
        let stopped = child(&db, pending);
        assert_eq!(stopped["state"], "stopped");
        assert!(stopped["finished"].is_i64());
        finish(&db, pending, "done", 8, "迟到的回复").unwrap();
        assert_eq!(child(&db, pending), stopped);
    }

    #[test]
    fn parent_terminal_states_settle_children_without_fabricating_success() {
        for (parent, expected) in [
            ("done", "interrupted"),
            ("failed", "failed"),
            ("stopped", "stopped"),
            ("interrupted", "interrupted"),
        ] {
            let db = workspace();
            let id = start(&db, 2, "检查", "检查任务").unwrap();
            let waiting = enqueue(&db, 2, "排队检查", "待开始任务").unwrap();
            let completed = start(&db, 2, "已完成", "独立结果").unwrap();
            finish(&db, completed, "done", 1, "已完成结果").unwrap();
            let original = child(&db, completed);
            db.execute("UPDATE messages SET state=? WHERE id=2", [parent])
                .unwrap();
            assert_eq!(child(&db, id)["state"], expected);
            assert_eq!(child(&db, waiting)["state"], expected);
            assert!(!queued(&db, waiting));
            assert!(activate(&db, waiting).is_err());
            assert!(child(&db, id)["finished"].is_i64());
            assert_eq!(child(&db, completed), original);
            assert!(start(&db, 2, "新任务", "不得继续派发").is_err());
        }
    }

    #[test]
    fn restart_interrupts_unfinished_children_before_restoring_parent_state() {
        let db = workspace();
        let pending = start(&db, 2, "未完成", "恢复任务").unwrap();
        let waiting = enqueue(&db, 2, "排队任务", "尚未开始").unwrap();
        let done = start(&db, 2, "已完成", "保留结果").unwrap();
        finish(&db, done, "done", 2, "原结果").unwrap();
        let original = child(&db, done);
        crate::store::setup(&db).unwrap();
        assert_eq!(child(&db, pending)["state"], "interrupted");
        assert_eq!(child(&db, waiting)["state"], "interrupted");
        assert!(!queued(&db, waiting));
        assert!(activate(&db, waiting).is_err());
        assert!(child(&db, pending)["finished"].is_i64());
        assert_eq!(child(&db, done), original);
        assert_eq!(
            db.query_row("SELECT state FROM messages WHERE id=2", [], |r| r
                .get::<_, String>(0))
                .unwrap(),
            "stopped"
        );
        let recovered = child(&db, pending);
        crate::store::setup(&db).unwrap();
        assert_eq!(child(&db, pending), recovered);
    }

    #[test]
    fn upgrade_from_pre_queue_schema_preserves_history_and_enables_queue() {
        let db = workspace();
        let historical = start(&db, 2, "已完成任务", "旧版本任务").unwrap();
        finish(&db, historical, "done", 5, "需要保留的历史结果").unwrap();
        let original = child(&db, historical);
        let interrupted = start(&db, 2, "旧运行任务", "旧版本未完成任务").unwrap();
        // The legacy table and its original CHECK constraints remain exactly
        // as installed before queue support. No table-copy migration is used.
        db.execute_batch(
            "DROP TRIGGER require_running_queued_child;
             DROP TRIGGER clear_agent_child_queue;
             DROP TABLE agent_child_queue;",
        )
        .unwrap();
        crate::store::setup(&db).unwrap();
        assert_eq!(child(&db, historical), original);
        assert_eq!(child(&db, interrupted)["state"], "interrupted");
        db.execute("UPDATE messages SET state='running' WHERE id=2", [])
            .unwrap();
        let next = enqueue(&db, 2, "新排队任务", "升级后可以排队").unwrap();
        assert!(next > interrupted);
        assert!(queued(&db, next));
        activate(&db, next).unwrap();
        assert!(!queued(&db, next));
        assert_eq!(child(&db, historical), original);
    }

    #[test]
    fn removing_parent_message_or_chat_cascades_children() {
        for remove in [
            "DELETE FROM messages WHERE id=2",
            "DELETE FROM chats WHERE id='a'",
            "DELETE FROM agent_runs WHERE mid=2",
        ] {
            let db = workspace();
            start(&db, 2, "检查", "检查任务").unwrap();
            enqueue(&db, 2, "排队检查", "待执行任务").unwrap();
            db.execute(remove, []).unwrap();
            assert_eq!(
                list(&db, "SELECT id FROM agent_children", []).unwrap(),
                json!([])
            );
            assert_eq!(
                list(&db, "SELECT child FROM agent_child_queue", []).unwrap(),
                json!([])
            );
        }
    }

    #[test]
    fn invalid_inputs_cannot_create_or_revive_children() {
        let db = workspace();
        assert!(start(&db, 999, "检查", "无父任务").is_err());
        assert!(start(&db, 2, " ", "说明").is_err());
        assert!(start(&db, 2, &"长".repeat(33), "说明").is_err());
        assert!(start(&db, 2, "分行\n名称", "说明").is_err());
        assert!(start(&db, 2, "检查", " ").is_err());
        assert!(enqueue(&db, 999, "检查", "无父任务").is_err());
        assert!(enqueue(&db, 2, "", "无名称").is_err());
        assert_eq!(
            list(&db, "SELECT child FROM agent_child_queue", []).unwrap(),
            json!([])
        );
        assert_eq!(
            list(&db, "SELECT id FROM agent_children", []).unwrap(),
            json!([])
        );
        let id = start(&db, 2, "检查", "说明").unwrap();
        assert!(progress(&db, id, -1, "无效").is_err());
        assert!(finish(&db, id, "running", 0, "").is_err());
        assert!(finish(&db, id, "done", -1, "").is_err());
        assert!(settle(&db, 2, "unknown").is_err());
        assert_eq!(child(&db, id)["state"], "running");
    }
}
