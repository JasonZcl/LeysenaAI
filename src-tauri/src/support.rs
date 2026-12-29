//! Build reports by allow-list. Do not serialize connection records, logs,
//! error messages, prompts, device names, absolute paths, tokens or URLs.
use crate::store::{err, text, Result};
use rusqlite::Connection;
use serde_json::{json, Value as V};

pub fn report(db: &Connection) -> Result<V> {
    let count = |sql: &str| {
        db.query_row(sql, [], |row| row.get::<_, i64>(0))
            .map_err(err)
    };
    let mut protocols = serde_json::Map::new();
    let mut stmt = db
        .prepare(
            "SELECT CASE WHEN protocol IN ('chat','responses','gemini','claude','acp')
                     THEN protocol ELSE 'other' END p, COUNT(*)
           FROM profiles GROUP BY p ORDER BY p",
        )
        .map_err(err)?;
    let mut rows = stmt.query([]).map_err(err)?;
    while let Some(row) = rows.next().map_err(err)? {
        protocols.insert(
            row.get(0).map_err(err)?,
            json!(row.get::<_, i64>(1).map_err(err)?),
        );
    }
    let integrity = db
        .query_row("PRAGMA quick_check(1)", [], |row| row.get::<_, String>(0))
        .is_ok_and(|s| s == "ok");
    Ok(json!({
        "schema":"LeysenaAI.support.v1","version":env!("CARGO_PKG_VERSION"),
        "os":std::env::consts::OS,"architecture":std::env::consts::ARCH,
        "databaseCheck":integrity,"connectionsByProtocol":protocols,
        "activeSchedules":count("SELECT count(*) FROM jobs WHERE enabled=1")?,
        "interruptedDrafts":count("SELECT count(*) FROM chat_outbox WHERE reason<>''")?,
        "failedAmongLast50Replies":count("SELECT count(*) FROM (SELECT state FROM messages WHERE user=0 ORDER BY id DESC LIMIT 50) WHERE state='failed'")?
    }))
}

pub fn client_status(a: &V) -> Result<V> {
    let kind = text(a, "login");
    let program = if kind == "chatgpt" {
        "codex"
    } else {
        crate::acp::command(kind)?.0
    };
    // Resolve only the same known clients used for login. Do not launch them.
    #[cfg(not(feature = "smoke"))]
    let available = {
        let command = crate::account::installed(program);
        let executable = std::path::Path::new(command.as_std().get_program());
        if executable.is_absolute() {
            executable.is_file()
        } else {
            std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default())
                .filter(|dir| dir.is_absolute())
                .any(|dir| dir.join(executable).is_file())
        }
    };
    #[cfg(feature = "smoke")]
    let available = true;
    Ok(json!({"client":program,"installed":available}))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn support_fields_are_aggregate_only() {
        let db = Connection::open_in_memory().unwrap();
        crate::store::setup(&db).unwrap();
        db.execute_batch("INSERT INTO profiles VALUES('private-id','private-user','private-gateway','https://private-url','private-model',1);
        INSERT INTO chats(id,title) VALUES('private-chat','private-title');
        INSERT INTO messages(chat,user,body,state,notice) VALUES('private-chat',0,'private-text','failed','private-error');
        INSERT INTO prefs VALUES('proxy','private-proxy');").unwrap();
        let v = report(&db).unwrap();
        assert_eq!(v["connectionsByProtocol"]["other"], 1);
        assert_eq!(v["failedAmongLast50Replies"], 1);
        assert_eq!(v["databaseCheck"], true);
        assert!(!v.to_string().contains("private"));
        assert!(client_status(&json!({"login":"unknown"})).is_err());
    }
}
