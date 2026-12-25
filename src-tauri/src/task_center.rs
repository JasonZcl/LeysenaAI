use crate::store::{err, pref, save_pref, text, Result};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde_json::{json, Value as V};

const DAY_MS: i64 = 86_400_000;
const POLICY: &str = "taskCleanupPolicy";
const LAST: &str = "taskCleanupLast";
const LAST_AUTO: &str = "taskCleanupLastAuto";

// Both preview and cleanup use the same predicate. Unknown states, unfinished
// tasks, invalid timestamps and pinned tasks are never eligible.
const ELIGIBLE: &str = "FROM task_center_entries
 WHERE pinned=0 AND finished_at IS NOT NULL
 AND finished_at<=CASE state
   WHEN 'done' THEN ?1 WHEN 'stopped' THEN ?2 WHEN 'failed' THEN ?3 END";

fn defaults() -> V {
    json!({"enabled":true,"done":7,"stopped":3,"failed":15})
}

fn validate(value: &V) -> Result<V> {
    let enabled = value["enabled"].as_bool().ok_or("请选择是否自动清理")?;
    let days = |key: &str| -> Result<i64> {
        value[key]
            .as_i64()
            .filter(|v| (1..=3650).contains(v))
            .ok_or_else(|| "保留时间必须是 1 至 3650 天的整数".to_owned())
    };
    Ok(json!({
        "enabled":enabled,
        "done":days("done")?,
        "stopped":days("stopped")?,
        "failed":days("failed")?
    }))
}

fn policy(db: &Connection) -> Result<V> {
    // A missing preference uses defaults; damaged preferences must never
    // silently turn automatic cleanup back on.
    let raw: Option<String> = db
        .query_row("SELECT value FROM prefs WHERE name=?", [POLICY], |r| r.get(0))
        .optional()
        .map_err(err)?;
    match raw {
        None => Ok(defaults()),
        Some(raw) => validate(&serde_json::from_str::<V>(&raw).map_err(|_| {
            "任务清理设置损坏，请重新保存清理规则".to_owned()
        })?),
    }
}

fn cutoffs(value: &V, at: i64) -> Result<[i64; 3]> {
    let cutoff = |key: &str| -> Result<i64> {
        let days = value[key].as_i64().ok_or("任务清理设置无效")?;
        Ok(at.saturating_sub(days.saturating_mul(DAY_MS)))
    };
    Ok([cutoff("done")?, cutoff("stopped")?, cutoff("failed")?])
}

fn summary(db: &Connection, value: &V, at: i64) -> Result<V> {
    let sql = format!("SELECT count(*) {ELIGIBLE}");
    let eligible: i64 = db
        .query_row(&sql, cutoffs(value, at)?, |r| r.get(0))
        .map_err(err)?;
    Ok(json!({
        "policy":value,
        "eligible":eligible,
        "last":pref(db,LAST)?,
        "lastAuto":pref(db,LAST_AUTO)?
    }))
}

// Called inside an immediate transaction. This only adds visibility marks;
// it never deletes messages, scheduled runs, files or artifact metadata.
fn sweep(db: &Connection, value: &V, at: i64, automatic: bool) -> Result<usize> {
    let sql = format!(
        "INSERT INTO task_center_marks(mid,run,mark)
         SELECT mark_mid,run,'hidden' {ELIGIBLE}"
    );
    let count = db.execute(&sql, cutoffs(value, at)?).map_err(err)?;
    save_pref(db, LAST, &json!({"at":at,"count":count,"automatic":automatic}))?;
    if automatic {
        save_pref(db, LAST_AUTO, &json!(at))?;
    }
    Ok(count)
}

fn due(db: &Connection, at: i64) -> Result<bool> {
    let last = pref(db, LAST_AUTO)?.as_i64();
    Ok(last.is_none_or(|last| at < last || at.saturating_sub(last) >= DAY_MS))
}

// Check once on startup and from the existing background scheduler. Persisting
// the last successful pass prevents restarts from postponing or duplicating it.
pub(crate) fn automatic(db: &mut Connection, at: i64) -> Result<usize> {
    if !due(db, at)? || policy(db)?["enabled"] != true {
        return Ok(0);
    }
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(err)?;
    // Recheck after acquiring the writer lock in case settings or pins changed.
    let value = policy(&tx)?;
    let count = if value["enabled"] == true && due(&tx, at)? {
        sweep(&tx, &value, at, true)?
    } else {
        0
    };
    tx.commit().map_err(err)?;
    Ok(count)
}

fn pin(db: &Connection, a: &V) -> Result<()> {
    let id = a["id"].as_i64().ok_or("请选择任务")?;
    let created = a["created"].as_i64().ok_or("任务时间无效")?;
    let run = if a["run"].is_null() {
        None
    } else {
        Some(a["run"].as_i64().ok_or("定时任务编号无效")?)
    };
    let pinned = a["pinned"].as_bool().ok_or("置顶设置无效")?;
    // Match the visible task's identity, including its creation time, rather
    // than writing a supplied rowid directly. SQLite can reuse deleted ids.
    let (mid, run): (Option<i64>, Option<i64>) = db
        .query_row(
            "SELECT mark_mid,run FROM task_center_entries
             WHERE id=?1 AND created=?2 AND run IS ?3",
            params![id, created, run],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(err)?
        .ok_or("任务已变化或已清理，请刷新后重试")?;
    if pinned {
        db.execute(
            "INSERT INTO task_center_marks(mid,run,mark) VALUES(?1,?2,'pinned')
             ON CONFLICT DO NOTHING",
            params![mid, run],
        )
        .map_err(err)?;
    } else {
        db.execute(
            "DELETE FROM task_center_marks WHERE mark='pinned' AND (mid=?1 OR run=?2)",
            params![mid, run],
        )
        .map_err(err)?;
    }
    Ok(())
}

pub(crate) fn handle(db: &mut Connection, a: &V) -> Result<V> {
    let op = text(a, "op");
    let behavior = if op == "taskCleanup" {
        TransactionBehavior::Deferred
    } else {
        TransactionBehavior::Immediate
    };
    let tx = db.transaction_with_behavior(behavior).map_err(err)?;
    let at = crate::store::now();
    let result = match op {
        "taskCleanup" => summary(&tx, &policy(&tx)?, at)?,
        "saveTaskCleanup" => {
            let value = validate(&a["policy"])?;
            save_pref(&tx, POLICY, &value)?;
            summary(&tx, &value, at)?
        }
        "cleanTasks" => {
            let value = policy(&tx)?;
            if a["policy"] != value {
                return Err("清理规则已变化，请重新查看并确认".into());
            }
            sweep(&tx, &value, at, false)?;
            summary(&tx, &value, at)?
        }
        "pinTask" => {
            pin(&tx, a)?;
            V::Null
        }
        _ => return Err("未知的任务管理操作".into()),
    };
    tx.commit().map_err(err)?;
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::{query, setup};

    const AT: i64 = 1_800_000_000_000;

    fn database() -> Connection {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch("PRAGMA foreign_keys=ON").unwrap();
        setup(&db).unwrap();
        db.execute("INSERT INTO chats(id,title) VALUES('c','测试会话')", []).unwrap();
        db
    }

    fn message(db: &Connection, id: i64, state: &str, created: i64, elapsed: i64) {
        db.execute(
            "INSERT INTO messages(id,chat,user,body,created,state,elapsed,model)
             VALUES(?1,'c',0,'保留正文',?2,?3,?4,'test')",
            params![id, created, state, elapsed],
        ).unwrap();
    }

    #[test]
    fn retention_respects_terminal_states_boundaries_and_elapsed_time() {
        let mut db = database();
        for (id, state, days) in [(1,"done",7),(3,"stopped",3),(5,"failed",15)] {
            message(&db,id,state,AT-days*DAY_MS,0);
            message(&db,id+1,state,AT-days*DAY_MS+1,0);
        }
        for (i, state) in ["running","paused","waiting","queued","pending","partial","skipped","unknown"].iter().enumerate() {
            message(&db, 10+i as i64, state, AT-100*DAY_MS, 0);
        }
        message(&db,20,"done",AT-7*DAY_MS,1);
        message(&db,21,"done",0,0);
        assert_eq!(summary(&db,&defaults(),AT).unwrap()["eligible"],3);
        assert_eq!(automatic(&mut db,AT).unwrap(),3);
        let hidden: Vec<i64> = db.prepare("SELECT mid FROM task_center_marks ORDER BY mid").unwrap()
            .query_map([],|r|r.get(0)).unwrap().collect::<std::result::Result<_,_>>().unwrap();
        assert_eq!(hidden,vec![1,3,5]);
        assert_eq!(db.query_row("SELECT count(*) FROM messages",[],|r|r.get::<_,i64>(0)).unwrap(),16);
        assert_eq!(automatic(&mut db,AT+DAY_MS-1).unwrap(),0);
        assert_eq!(pref(&db,LAST_AUTO).unwrap(),AT);
        assert_eq!(automatic(&mut db,AT+DAY_MS).unwrap(),4);
    }

    #[test]
    fn pins_protect_tasks_and_cleanup_does_not_delete_artifacts() {
        let mut db = database();
        let created = AT-30*DAY_MS;
        message(&db,1,"done",created,0);
        message(&db,2,"done",AT,0);
        db.execute_batch("UPDATE messages SET favorite=1 WHERE id=1;
            INSERT INTO extras(mid,title,downloads) VALUES(1,'测试成果','[{\"name\":\"成果.txt\"}]');
            INSERT INTO archive(mid,name,data) VALUES(1,'成果.txt',X'0102');").unwrap();
        let mut request = json!({"op":"pinTask","id":1,"created":created,"pinned":true});
        handle(&mut db,&request).unwrap();
        let rows = query(&mut db,&json!({"op":"tasks"})).unwrap();
        assert_eq!(rows[0]["id"],1);
        assert_eq!(rows[0]["pinned"],1);
        assert_eq!(automatic(&mut db,AT).unwrap(),0);
        request["pinned"] = false.into();
        handle(&mut db,&request).unwrap();
        assert_eq!(automatic(&mut db,AT+DAY_MS).unwrap(),1);
        assert!(handle(&mut db,&request).is_err());
        let rows = query(&mut db,&json!({"op":"tasks"})).unwrap();
        assert_eq!(rows.as_array().unwrap().len(),1);
        assert_eq!(rows[0]["id"],2);
        assert_eq!(db.query_row("SELECT count(*) FROM messages m JOIN extras x ON x.mid=m.id JOIN archive a ON a.mid=m.id WHERE m.id=1 AND m.favorite=1 AND m.body='保留正文' AND length(a.data)=2",[],|r|r.get::<_,i64>(0)).unwrap(),1);
    }

    #[test]
    fn scheduled_tasks_keep_stable_marks_and_preserve_run_history() {
        let mut db = database();
        let created = AT-30*DAY_MS;
        message(&db,1,"done",created,0);
        db.execute("INSERT INTO runs(id,job,title,started,mid) VALUES(1,'j','完成',?1,1)",[created]).unwrap();
        db.execute("INSERT INTO runs(id,job,title,started,error) VALUES(2,'j','失败',?1,'失败原因')",[created]).unwrap();
        db.execute("INSERT INTO runs(id,job,title,started) VALUES(3,'j','等待',?1)",[created]).unwrap();
        handle(&mut db,&json!({"op":"pinTask","id":1,"run":1,"created":created,"pinned":true})).unwrap();
        assert_eq!(automatic(&mut db,AT).unwrap(),1);
        db.execute("DELETE FROM messages WHERE id=1",[]).unwrap();
        let rows = query(&mut db,&json!({"op":"tasks"})).unwrap();
        assert_eq!(rows.as_array().unwrap().len(),2);
        assert_eq!(rows[0]["run"],1);
        assert_eq!(rows[0]["pinned"],1);
        assert_eq!(rows[1]["state"],"running");
        assert_eq!(query(&mut db,&json!({"op":"runs"})).unwrap().as_array().unwrap().len(),3);
    }

    #[test]
    fn custom_policy_is_validated_and_manual_cleanup_works_when_auto_is_off() {
        let mut db = database();
        let value = json!({"enabled":false,"done":2,"stopped":5,"failed":30});
        let created = crate::store::now()-3*DAY_MS;
        message(&db,1,"done",created,0);
        message(&db,2,"failed",created,0);
        let result = handle(&mut db,&json!({"op":"saveTaskCleanup","policy":value})).unwrap();
        assert_eq!(result["eligible"],1);
        for invalid in [json!(0),json!(-1),json!(3651),json!(1.5),json!("3"),V::Null] {
            let mut bad = value.clone();
            bad["done"] = invalid;
            assert!(handle(&mut db,&json!({"op":"saveTaskCleanup","policy":bad})).is_err());
        }
        assert_eq!(policy(&db).unwrap(),value);
        assert_eq!(automatic(&mut db,crate::store::now()).unwrap(),0);
        assert!(handle(&mut db,&json!({"op":"cleanTasks","policy":defaults()})).is_err());
        let result = handle(&mut db,&json!({"op":"cleanTasks","policy":value})).unwrap();
        assert_eq!(result["last"]["count"],1);
        assert_eq!(result["last"]["automatic"],false);
        assert_eq!(result["eligible"],0);
        assert_eq!(result["lastAuto"],V::Null);
        let again = handle(&mut db,&json!({"op":"cleanTasks","policy":value})).unwrap();
        assert_eq!(again["last"]["count"],0);
    }
}
