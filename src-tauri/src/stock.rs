//! Local, read-only quote task compatible with the original scheduled prompts.
use crate::store::{err, Result};
use chrono::{Datelike, FixedOffset, NaiveDateTime, Timelike, Utc};
use rusqlite::{params, Connection, OptionalExtension};
use std::{collections::HashMap, time::Duration};
const ROOT: &str = "https://qt.gtimg.cn/q=";
// Only called at migration/import boundaries, never to route a live request.
fn legacy_prompt(prompt: &str) -> bool {
    prompt.to_ascii_lowercase().contains(ROOT)
        && ["交易日", "行情", "播报"]
            .iter()
            .all(|w| prompt.contains(w))
        && symbols(prompt).is_ok()
}

pub fn migrate_legacy(tx: &rusqlite::Transaction<'_>) -> Result<()> {
    let exists: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='legacy_quote_jobs')",
        [], |row| row.get(0),
    ).map_err(err)?;
    if exists {
        return Ok(());
    }
    // The workspace transaction commits the marker and classification together.
    // Future ordinary jobs must never be classified by their prompt text.
    tx.execute_batch("CREATE TABLE legacy_quote_jobs(
      job TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
      prompt TEXT NOT NULL
    );
    CREATE TRIGGER clear_legacy_quote_type AFTER UPDATE OF prompt ON jobs
    WHEN OLD.prompt IS NOT NEW.prompt
    BEGIN DELETE FROM legacy_quote_jobs WHERE job=NEW.id; END;")
        .map_err(err)?;
    let mut statement = tx
        .prepare("SELECT id,prompt FROM jobs WHERE id IS NOT NULL AND prompt IS NOT NULL")
        .map_err(err)?;
    let rows = statement
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(err)?;
    for row in rows {
        let (job, prompt) = row.map_err(err)?;
        register_legacy(tx, &job, &prompt)?;
    }
    Ok(())
}

// A legacy workspace import is an explicit compatibility boundary. Ordinary
// plan creation and edits must never call this function.
pub fn register_legacy(db: &Connection, job: &str, prompt: &str) -> Result<bool> {
    if !legacy_prompt(prompt) {
        return Ok(false);
    }
    db.execute(
        "INSERT OR IGNORE INTO legacy_quote_jobs(job,prompt) VALUES(?,?)",
        params![job, prompt],
    )
    .map_err(err)?;
    is_job(db, job)
}

pub fn is_job(db: &Connection, job: &str) -> Result<bool> {
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM legacy_quote_jobs q JOIN jobs j ON j.id=q.job AND j.prompt=q.prompt WHERE q.job=?)",
        [job], |row| row.get(0),
    ).map_err(err)
}

pub fn is_run(db: &Connection, run: i64, body: &str) -> Result<bool> {
    let prompt: Option<String> = db.query_row(
        "SELECT q.prompt FROM runs r JOIN legacy_quote_jobs q ON q.job=r.job JOIN jobs j ON j.id=q.job AND j.prompt=q.prompt WHERE r.id=? AND r.mid IS NULL",
        [run], |row| row.get(0),
    ).optional().map_err(err)?;
    Ok(prompt.is_some_and(|prompt| prompt.trim() == body.trim()))
}
fn symbols(prompt: &str) -> Result<Vec<String>> {
    let lowercase = prompt.to_ascii_lowercase();
    let (_, tail) = lowercase.split_once(ROOT).ok_or("缺少行情地址")?;
    let codes = tail
        .split(|c: char| !c.is_ascii_alphanumeric() && !",/?&._%-".contains(c))
        .next()
        .unwrap_or("");
    let mut out = vec![];
    for ticker in codes.split(',') {
        if ticker.len() != 8
            || !(ticker.starts_with("sh") || ticker.starts_with("sz"))
            || !ticker[2..].bytes().all(|b| b.is_ascii_digit())
        {
            return Err("仅支持地址中的沪深股票代码".into());
        }
        if !out.iter().any(|s| s == ticker) {
            out.push(ticker.to_owned())
        }
        if out.len() > 128 {
            return Err("每轮最多 128 个代码".into());
        }
    }
    Ok(out)
}
fn phase(t: NaiveDateTime) -> Result<&'static str> {
    // Same dated local calendar as the desktop project at 488c705.
    if t.year() != 2026 {
        return Err(format!("没有已核对的 {} 年交易日历，已跳过", t.year()));
    }
    if t.weekday().number_from_monday() > 5
        || matches!(
            (t.month(), t.day()),
            (1, 1..=3)
                | (2, 15..=23)
                | (4, 4..=6)
                | (5, 1..=5)
                | (6, 19..=21)
                | (9, 25..=27)
                | (10, 1..=7)
        )
    {
        return Err("休市日，跳过播报".into());
    }
    match t.num_seconds_from_midnight() {
        33300..33900 => Ok("集合竞价参考价"),
        33900..34200 => Ok("开盘前"),
        34200..41400 | 46800..53820 => Ok("连续交易"),
        41400..=43200 => Ok("午间休市，上午最后有效行情"),
        53820..=54000 => Ok("收盘集合竞价参考值"),
        _ => Err("不在播报时段".into()),
    }
}
fn table(raw: &str, codes: &[String], start: NaiveDateTime, now: NaiveDateTime) -> Result<String> {
    let mut quotes: HashMap<&str, (NaiveDateTime, String)> = HashMap::new();
    for row in raw.split(';') {
        let Some((id, rest)) = row
            .trim()
            .strip_prefix("v_")
            .and_then(|x| x.split_once("=\""))
        else {
            continue;
        };
        if !codes.iter().any(|s| s == id) {
            continue;
        }
        let fields = rest.trim_end_matches('"').split('~').collect::<Vec<_>>();
        if fields.len() < 33 || fields[2] != &id[2..] {
            continue;
        }
        let (Ok(price), Ok(before), Ok(change), Ok(stamp)) = (
            fields[3].parse::<f64>(),
            fields[4].parse::<f64>(),
            fields[32].parse::<f64>(),
            NaiveDateTime::parse_from_str(fields[30], "%Y%m%d%H%M%S"),
        ) else {
            continue;
        };
        if !price.is_finite()
            || !before.is_finite()
            || !change.is_finite()
            || price <= 0.
            || before <= 0.
            || stamp.date() != start.date()
            || stamp > now
            || quotes.get(id).is_some_and(|q| q.0 >= stamp)
        {
            continue;
        }
        let name = fields[1]
            .chars()
            .filter(|c| c.is_alphanumeric() || *c == '*')
            .collect::<String>();
        quotes.insert(
            id,
            (
                stamp,
                format!(
                    "| {name} ({id}) | {price:.2} | {change:+.2}% | {} |",
                    stamp.time()
                ),
            ),
        );
    }
    if quotes.is_empty() {
        return Err("没有通过时间和价格校验的当日报价".into());
    }
    let mut body=format!("# 股票行情\n\n北京时间 {} · {}\n\n| 股票 | 最新价（元） | 当日涨跌幅 | 报价时间 |\n| --- | ---: | ---: | --- |\n",start.format("%F %T"),phase(start)?);
    for id in codes {
        if let Some((_, line)) = quotes.get(id.as_str()) {
            body.push_str(line)
        } else {
            body.push_str(&format!("| {id} | 暂未获取 | — | — |"))
        }
        body.push('\n')
    }
    body.push_str(&format!("\n[腾讯批量行情]({ROOT}{})", codes.join(",")));
    Ok(body)
}
pub async fn run(client: &reqwest::Client, prompt: &str) -> Result<String> {
    let clock = || {
        Utc::now()
            .with_timezone(&FixedOffset::east_opt(28800).unwrap())
            .naive_local()
    };
    let start = clock();
    phase(start)?;
    let codes = symbols(prompt)?;
    let resp = client
        .get(format!("{ROOT}{}", codes.join(",")))
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .map_err(|_| "行情连接失败")?;
    let bytes = crate::network::bounded(resp, 2 * 1024 * 1024).await?;
    let (text, _, _) = encoding_rs::GB18030.decode(&bytes);
    table(&text, &codes, start, clock())
}
#[cfg(test)]
mod tests {
    use super::*;

    const LEGACY: &str = "交易日行情播报 https://qt.gtimg.cn/q=sh600000,sz000001";

    fn migrate_legacy(db: &Connection) -> Result<()> {
        let tx = db.unchecked_transaction().map_err(err)?;
        super::migrate_legacy(&tx)?;
        tx.commit().map_err(err)
    }

    fn quote_store() -> Connection {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(
            "PRAGMA foreign_keys=ON;
             CREATE TABLE jobs(id TEXT PRIMARY KEY,prompt TEXT);
             CREATE TABLE runs(id INTEGER PRIMARY KEY,job TEXT,mid INTEGER);",
        )
        .unwrap();
        db
    }

    #[test]
    fn quote_migration_marks_existing_valid_plans_only_once() {
        let db = quote_store();
        db.execute("INSERT INTO jobs VALUES('legacy',?)", [LEGACY])
            .unwrap();
        db.execute_batch(
            "INSERT INTO jobs VALUES('ordinary','说明行情功能'),('missing',NULL);
             INSERT INTO jobs VALUES('invalid','交易日行情播报 https://qt.gtimg.cn/q=not-a-symbol');",
        )
        .unwrap();
        migrate_legacy(&db).unwrap();
        assert!(is_job(&db, "legacy").unwrap());
        assert!(!is_job(&db, "ordinary").unwrap());
        assert!(!is_job(&db, "invalid").unwrap());
        assert!(!is_job(&db, "missing").unwrap());
        db.execute("INSERT INTO jobs VALUES('new',?)", [LEGACY])
            .unwrap();
        migrate_legacy(&db).unwrap();
        assert!(!is_job(&db, "new").unwrap());
        assert!(is_job(&db, "legacy").unwrap());
    }

    #[test]
    fn fresh_workspace_never_classifies_new_plan_text_as_quotes() {
        let db = quote_store();
        migrate_legacy(&db).unwrap();
        db.execute("INSERT INTO jobs VALUES('new',?)", [LEGACY])
            .unwrap();
        db.execute_batch("INSERT INTO runs VALUES(1,'new',NULL)")
            .unwrap();
        assert!(!is_job(&db, "new").unwrap());
        assert!(!is_run(&db, 1, LEGACY).unwrap());
        // Importing an actual legacy workspace is a separate, explicit boundary.
        assert!(register_legacy(&db, "new", LEGACY).unwrap());
        assert!(is_run(&db, 1, LEGACY).unwrap());
    }

    #[test]
    fn quote_run_requires_matching_persisted_plan_and_unclaimed_run() {
        let db = quote_store();
        db.execute("INSERT INTO jobs VALUES('legacy',?)", [LEGACY])
            .unwrap();
        migrate_legacy(&db).unwrap();
        db.execute("INSERT INTO jobs VALUES('ordinary',?)", [LEGACY])
            .unwrap();
        db.execute_batch(
            "INSERT INTO runs VALUES(1,'legacy',NULL),(2,'ordinary',NULL),(3,'legacy',10);",
        )
        .unwrap();
        assert!(is_run(&db, 1, &format!("\n{LEGACY}\n")).unwrap());
        assert!(!is_run(&db, 1, "请解释旧行情模板").unwrap());
        assert!(!is_run(&db, 2, LEGACY).unwrap());
        assert!(!is_run(&db, 3, LEGACY).unwrap());
        assert!(!is_run(&db, 999, LEGACY).unwrap());
    }

    #[test]
    fn editing_quote_prompt_revokes_type_even_if_text_is_restored() {
        let db = quote_store();
        db.execute("INSERT INTO jobs VALUES('legacy',?)", [LEGACY])
            .unwrap();
        migrate_legacy(&db).unwrap();
        db.execute("UPDATE jobs SET prompt=? WHERE id='legacy'", [LEGACY])
            .unwrap();
        assert!(is_job(&db, "legacy").unwrap());
        db.execute_batch("UPDATE jobs SET prompt='只讨论此模板' WHERE id='legacy'")
            .unwrap();
        assert!(!is_job(&db, "legacy").unwrap());
        db.execute("UPDATE jobs SET prompt=? WHERE id='legacy'", [LEGACY])
            .unwrap();
        migrate_legacy(&db).unwrap();
        assert!(!is_job(&db, "legacy").unwrap());
    }

    #[test]
    fn legacy_import_rejects_invalid_quotes_and_deletion_clears_type() {
        let db = quote_store();
        migrate_legacy(&db).unwrap();
        let invalid = "交易日行情播报 https://qt.gtimg.cn/q=sh600000,bad";
        db.execute("INSERT INTO jobs VALUES('invalid',?)", [invalid])
            .unwrap();
        assert!(!register_legacy(&db, "invalid", invalid).unwrap());
        db.execute("INSERT INTO jobs VALUES('legacy',?)", [LEGACY])
            .unwrap();
        assert!(register_legacy(&db, "legacy", LEGACY).unwrap());
        db.execute_batch("DELETE FROM jobs WHERE id='legacy'").unwrap();
        db.execute("INSERT INTO jobs VALUES('legacy',?)", [LEGACY])
            .unwrap();
        assert!(!is_job(&db, "legacy").unwrap());
    }

    #[test]
    fn overview_exposes_only_explicit_quote_job_markers() {
        let mut db = Connection::open_in_memory().unwrap();
        crate::store::setup(&db).unwrap();
        db.execute("INSERT INTO jobs(id,prompt) VALUES('legacy',?),('ordinary',?)", params![LEGACY, LEGACY])
            .unwrap();
        assert!(register_legacy(&db, "legacy", LEGACY).unwrap());
        let overview = crate::store::query(&mut db, &serde_json::json!({"op":"overview"})).unwrap();
        let jobs = overview["jobs"].as_array().unwrap();
        assert_eq!(jobs.iter().find(|job| job["id"] == "legacy").unwrap()["quoteJob"], 1);
        assert_eq!(jobs.iter().find(|job| job["id"] == "ordinary").unwrap()["quoteJob"], 0);
        db.execute_batch("UPDATE jobs SET prompt='改为普通模型任务' WHERE id='legacy'").unwrap();
        let overview = crate::store::query(&mut db, &serde_json::json!({"op":"overview"})).unwrap();
        assert!(overview["jobs"].as_array().unwrap().iter().all(|job| job["quoteJob"] == 0));
    }

    #[test]
    fn legacy_calendar_and_quotes() {
        let t = NaiveDateTime::parse_from_str("20261222103010", "%Y%m%d%H%M%S").unwrap();
        let codes = symbols("https://qt.gtimg.cn/q=sh600000,sz000001,sh600000 播报").unwrap();
        assert_eq!(codes.len(), 2);
        assert!(symbols("https://qt.gtimg.cn/q=sh600000&bad").is_err());
        let mut data = vec![""; 33];
        data[1] = "样例";
        data[2] = "600000";
        data[3] = "10";
        data[4] = "9";
        data[32] = "11.11";
        data[30] = "20261222103000";
        let val = table(&format!("v_sh600000=\"{}\";", data.join("~")), &codes, t, t).unwrap();
        assert!(val.contains("样例"));
        assert!(val.contains("暂未获取"));
        assert!(phase(t.with_year(2027).unwrap()).is_err());
    }
}
