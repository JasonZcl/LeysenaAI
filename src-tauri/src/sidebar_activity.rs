use crate::store::{list, Result};
use rusqlite::Connection;
use serde_json::{json, Value};

// CROSS JOIN keeps the short live list outermost so SQLite probes message IDs
// directly instead of scanning every assistant message via the by_role index.
// Do not include chat titles, tool arguments or approval details in this snapshot.
pub fn snapshot(db: &Connection, runs: &[(String, i64, bool)]) -> Result<Value> {
    if runs.is_empty() {
        return Ok(json!([]));
    }
    list(
        db,
        "SELECT c.id, m.id AS mid, c.folder, g.folder AS secondary, json_extract(a.value,'$[2]') AS stopping,
            coalesce((SELECT state='waiting' FROM agent_steps WHERE mid=m.id
                      ORDER BY seq DESC LIMIT 1),0) AS waiting
         FROM json_each(?1) a
         CROSS JOIN messages m ON m.id=json_extract(a.value,'$[1]') AND m.chat=json_extract(a.value,'$[0]')
         JOIN chats c ON c.id=m.chat LEFT JOIN groups g ON g.chat=c.id
         WHERE m.user=0 AND m.state='running'",
        [json!(runs).to_string()],
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sidebar_activity_only_reports_live_turns_and_current_approval_state() {
        let db = Connection::open_in_memory().unwrap();
        crate::store::setup(&db).unwrap();
        db.execute_batch(
            "INSERT INTO folders(id,kind) VALUES('p','project'),('g','group');
             INSERT INTO chats(id,title,folder) VALUES('a','private title','p'),('b','private','');
             INSERT INTO groups(chat,folder) VALUES('a','g');
             INSERT INTO messages(id,chat,user,body,state) VALUES
               (1,'a',0,'private','running'),(2,'b',0,'private','running');
             INSERT INTO agent_runs VALUES(1,'p','private','apply','ask');
             INSERT INTO agent_steps(mid,seq,title,tool,state,input)
               VALUES(1,1,'private','command','waiting','private');",
        )
        .unwrap();
        let runs = [("a".into(), 1, false)];
        assert_eq!(snapshot(&db, &[]).unwrap(), json!([]));
        assert_eq!(
            snapshot(&db, &runs).unwrap(),
            json!([{"id":"a","mid":1,"folder":"p","secondary":"g","waiting":1,"stopping":0}])
        );
        db.execute_batch(
            "UPDATE agent_steps SET state='approved';
             UPDATE messages SET state='done' WHERE id=2;",
        )
        .unwrap();
        assert_eq!(snapshot(&db, &runs).unwrap()[0]["waiting"], 0);
        let stopping = [("a".into(), 1, true), ("b".into(), 2, false)];
        assert_eq!(snapshot(&db, &stopping).unwrap()[0]["stopping"], 1);
        assert_eq!(
            snapshot(&db, &stopping).unwrap().as_array().unwrap().len(),
            1
        );
        assert_eq!(snapshot(&db, &[("b".into(), 1, false)]).unwrap(), json!([]));
    }
}
