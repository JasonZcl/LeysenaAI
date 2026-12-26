use crate::{
    store::{err, list, Result},
    workspace_tools::Change,
};
use rusqlite::Connection;
use serde_json::{json, Value as V};

// Keep the full attachment bodies and image data out of the summary IPC.
// The ordinal identifies the item in the original message's attachment array.
pub(super) fn attachments(db: &Connection, chat: &str) -> Result<V> {
    list(
        db,
        "WITH inputs AS NOT MATERIALIZED (
            SELECT id,files,images FROM messages m
            WHERE m.chat=?1 AND m.user=1
              AND NOT EXISTS(SELECT 1 FROM analysis_files WHERE mid=m.id)
        )
        SELECT m.id AS mid,'file' AS kind,f.key AS ordinal,
               json_extract(f.value,'$.name') AS name
        FROM inputs m JOIN json_each(CASE WHEN json_valid(m.files) THEN m.files ELSE '[]' END) f
        WHERE m.files<>'[]' AND CASE WHEN f.type='object' AND typeof(f.key)='integer' THEN
            json_type(f.value,'$.name')='text'
            AND trim(json_extract(f.value,'$.name'),?2)<>''
            AND json_type(f.value,'$.text')='text'
        ELSE 0 END
        UNION ALL
        SELECT m.id AS mid,'image' AS kind,i.key AS ordinal,
               CASE WHEN json_type(i.value,'$.name')='text'
                    AND trim(json_extract(i.value,'$.name'),?2)<>''
                    THEN json_extract(i.value,'$.name') ELSE '未命名图片' END AS name
        FROM inputs m JOIN json_each(CASE WHEN json_valid(m.images) THEN m.images ELSE '[]' END) i
        WHERE m.images<>'[]' AND CASE WHEN i.type='object' AND typeof(i.key)='integer' THEN
            json_extract(i.value,'$.mediaType') IN ('image/png','image/jpeg')
            AND json_type(i.value,'$.data')='text'
            AND length(CAST(json_extract(i.value,'$.data') AS BLOB)) BETWEEN 1 AND 4194304
            AND trim(json_extract(i.value,'$.data'),?2)<>''
        ELSE 0 END
        ORDER BY mid DESC,kind,ordinal",
        // Match the whitespace characters removed by String.trim() in the preview.
        [
            chat,
            " \t\n\r\u{b}\u{c}\u{a0}\u{1680}\u{2000}\u{2001}\u{2002}\u{2003}\u{2004}\u{2005}\u{2006}\u{2007}\u{2008}\u{2009}\u{200a}\u{2028}\u{2029}\u{202f}\u{205f}\u{3000}\u{feff}",
        ],
    )
}

// Only consider runs still associated with this chat's current project and
// binding. A moved chat or a rebound directory must not inherit old receipts.
const BOUND_RUNS: &str = "WITH bound AS (
    SELECT m.id AS mid,m.state FROM messages m
    JOIN chats c ON c.id=m.chat
    JOIN agent_runs a ON a.mid=m.id AND a.project=c.folder
    JOIN projects p ON p.id=a.project AND p.root=a.root AND p.root<>''
    WHERE m.chat=?1
)";

// The summary and the on-demand preview must use exactly the same receipts.
// A plan, a terminal command or a rolled-back write is never an applied edit.
const APPLIED_EDITS: &str = "
    FROM agent_steps s
    JOIN json_each(CASE WHEN json_valid(s.changes) THEN s.changes ELSE '[]' END) f
    WHERE s.mid IN (SELECT mid FROM bound)
      AND s.state='done' AND s.tool IN ('write_file','replace_text','delete_file','move_file')
      AND CASE WHEN json_valid(s.output) THEN json_type(s.output,'$.applied') END='true'
      AND f.type='object' AND json_type(f.value,'$.path')='text'
      AND json_type(f.value,'$.before') IN ('text','null')
      AND json_type(f.value,'$.after') IN ('text','null')
      AND json_extract(f.value,'$.before') IS NOT json_extract(f.value,'$.after')";

pub(super) fn activity(db: &Connection, chat: &str) -> Result<V> {
    // Project runs are not child agents. Keep their identities and observed
    // step counts separate from any provider-reported delegation events.
    let runs = list(
        db,
        &format!(
            "{BOUND_RUNS}
            SELECT b.mid,b.state,substr(coalesce(t.task,''),1,160) AS title,
                   count(s.id) AS steps,
                   count(CASE WHEN s.state NOT IN ('running','waiting','approved') THEN 1 END) AS finished,
                   last.title AS currentStep,last.state AS stepState
            FROM (SELECT * FROM bound ORDER BY mid DESC LIMIT 30) b
            LEFT JOIN agent_tasks t ON t.mid=b.mid
            LEFT JOIN agent_steps s ON s.mid=b.mid
            LEFT JOIN agent_steps last ON last.id=(
                SELECT id FROM agent_steps WHERE mid=b.mid ORDER BY seq DESC LIMIT 1
            )
            GROUP BY b.mid ORDER BY b.mid DESC"
        ),
        [chat],
    )?;
    // Restrict by the indexed parent ids before sorting. Large queues in other
    // chats must not cause a global child-table scan during summary refreshes.
    let children = list(
        db,
        &format!(
            "{BOUND_RUNS}
            SELECT c.id,c.mid,c.name,c.task,
                   CASE WHEN q.child IS NOT NULL AND c.state='running' THEN 'queued' ELSE c.state END AS state,
                   c.steps,c.current_step AS currentStep,
                   c.result,c.started,c.finished
            FROM agent_children c LEFT JOIN agent_child_queue q ON q.child=c.id
            WHERE c.mid IN (SELECT mid FROM bound) ORDER BY c.id DESC"
        ),
        [chat],
    )?;
    let paths = list(
        db,
        &format!(
            "{BOUND_RUNS}, refs AS (
                SELECT m.id AS mid,f.value AS path FROM messages m
                JOIN chats c ON c.id=m.chat
                JOIN code_context x ON x.mid=m.id AND x.project=c.folder
                JOIN json_each(CASE WHEN json_valid(x.paths) THEN x.paths ELSE '[]' END) f
                WHERE m.chat=?1 AND f.type='text'
                  AND (NOT EXISTS(SELECT 1 FROM agent_runs WHERE mid=m.id)
                       OR EXISTS(SELECT 1 FROM bound WHERE mid=m.id))
                UNION ALL
                SELECT s.mid,json_extract(s.input,'$.path') FROM bound b
                JOIN agent_steps s ON s.mid=b.mid
                WHERE s.tool='read_file' AND s.state='done' AND json_valid(s.input)
            )
            SELECT path,max(mid) AS mid FROM refs
            WHERE typeof(path)='text' AND path<>'' GROUP BY path ORDER BY mid DESC,path"
        ),
        [chat],
    )?;
    // Keep snapshot bodies out of background summary refreshes.
    let changes = list(
        db,
        &format!(
            "{BOUND_RUNS}
            SELECT json_extract(f.value,'$.path') AS path,max(s.mid) AS mid
            {APPLIED_EDITS}
            GROUP BY json_extract(f.value,'$.path') ORDER BY mid DESC,1"
        ),
        [chat],
    )?;
    Ok(json!({"runs":runs,"paths":paths,"changes":changes,"children":children}))
}

pub(super) fn file_diff(db: &Connection, chat: &str, path: &str) -> Result<V> {
    const MAX_BYTES: usize = 2 * 1024 * 1024;
    const MAX_PATCHES: usize = 64;
    // Only compare saved snapshots. A path from the UI is a lookup key,
    // never a filesystem path to open. The (mid, seq) index preserves order.
    let mut query = db
        .prepare(&format!(
            "{BOUND_RUNS}
             SELECT json_extract(f.value,'$.before'), json_extract(f.value,'$.after')
             {APPLIED_EDITS}
               AND json_extract(f.value,'$.path')=?2
             ORDER BY s.mid,s.seq"
        ))
        .map_err(err)?;
    let mut rows = query.query([chat, path]).map_err(err)?;
    let mut patches = Vec::<Change>::new();
    let mut bytes = 0;
    while let Some(row) = rows.next().map_err(err)? {
        let before: Option<String> = row.get(0).map_err(err)?;
        let after: Option<String> = row.get(1).map_err(err)?;
        bytes += after.as_deref().unwrap_or_default().len();
        if let Some(last) = patches.last_mut().filter(|last| last.after == before) {
            bytes -= before.as_deref().unwrap_or_default().len();
            last.after = after;
        } else {
            // A gap may contain edits from another chat, a command or an
            // external editor. Never attribute those changes to this chat.
            bytes += path.len() + before.as_deref().unwrap_or_default().len();
            patches.push(Change {
                path: path.into(),
                before,
                after,
            });
        }
        if bytes > MAX_BYTES || patches.len() > MAX_PATCHES {
            return Err("文件改动较多，请在各轮执行记录中分别查看差异".into());
        }
    }
    if patches.is_empty() {
        return Err("当前会话中没有该文件的有效改动，请刷新后重试".into());
    }
    patches.retain(|patch| patch.before != patch.after);
    match patches.as_slice() {
        [] => Err("本次会话对该文件的改动已相互抵消".into()),
        [patch] => Ok(json!(patch)),
        _ => Ok(json!({"path":path,"patches":patches})),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn workspace() -> Connection {
        let db = Connection::open_in_memory().unwrap();
        crate::store::setup(&db).unwrap();
        db.execute_batch(
            "INSERT INTO folders VALUES('p','测试项目','project','');
             INSERT INTO projects(id,root) VALUES('p','bound-root');
             INSERT INTO chats VALUES('a','会话 A',1,0,'p','');
             INSERT INTO chats VALUES('b','会话 B',2,0,'p','');
             INSERT INTO messages(id,chat,user,body,state) VALUES
                (1,'a',1,'检查项目','done'),
                (2,'a',0,'执行任务','running'),
                (3,'b',1,'其他会话','done'),
                (4,'b',0,'其他任务','done');
             INSERT INTO agent_runs VALUES
                (2,'p','bound-root','apply','ask'),
                (4,'p','bound-root','apply','ask');
             INSERT INTO agent_tasks VALUES(2,'检查并修改项目'),(4,'其他会话的任务');",
        )
        .unwrap();
        db
    }

    #[test]
    fn attachments_preserve_indices_without_returning_bodies_or_other_chats() {
        let db = workspace();
        db.execute_batch(
            r#"UPDATE messages SET
                files='[{"name":"说明.txt","text":"private-body"},{"name":"报告.pdf","text":"private-report"}]',
                images='[{"name":"截图.png","mediaType":"image/png","data":"private-image"}]'
                WHERE id=1;
               UPDATE messages SET files='[{"name":"其他会话.txt","text":"other"}]' WHERE id=3;
               UPDATE messages SET files='[{"name":"非用户附件.txt"}]' WHERE id=2;
               WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<45)
               INSERT INTO messages(chat,user,body,state) SELECT 'a',1,'普通消息','done' FROM n;"#,
        )
        .unwrap();
        let items = attachments(&db, "a").unwrap();
        assert_eq!(items.as_array().unwrap().len(), 3);
        assert_eq!(
            items[0],
            json!({"mid":1,"kind":"file","ordinal":0,"name":"说明.txt"})
        );
        assert_eq!(
            items[1],
            json!({"mid":1,"kind":"file","ordinal":1,"name":"报告.pdf"})
        );
        assert_eq!(
            items[2],
            json!({"mid":1,"kind":"image","ordinal":0,"name":"截图.png"})
        );
        assert!(!items.to_string().contains("private-"));
        assert_eq!(attachments(&db, "b").unwrap()[0]["name"], "其他会话.txt");
        assert_eq!(attachments(&db, "missing").unwrap(), json!([]));
    }

    #[test]
    fn attachments_skip_damaged_entries_without_exposing_nested_values() {
        let db = workspace();
        db.execute_batch(
            r#"UPDATE messages SET
                files='[null,"旧数据",{"name":{"text":"private-name"},"text":"private-body"},{"name":"损坏.txt","text":false},{"name":"   ","text":"private-empty"},{"name":"有效.txt","text":"private-valid"}]',
                images='[42,{"name":"空图片.png","mediaType":"image/png","data":"  "},{"name":"不支持.gif","mediaType":"image/gif","data":"abc"},{"name":{"data":"private-image-name"},"mediaType":"image/png","data":"YWJj"},{"name":"有效.jpg","mediaType":"image/jpeg","data":"ZGVm"}]'
                WHERE id=1;
               INSERT INTO messages(id,chat,user,body,state,files,images) VALUES
                (5,'a',1,'损坏数据','done','{invalid','[broken'),
                (6,'a',1,'错误结构','done','{"0":{"name":"错误.txt","text":"private"}}','null'),
                (7,'a',1,'旧版空值','done',NULL,NULL);"#,
        )
        .unwrap();
        let items = attachments(&db, "a").unwrap();
        assert_eq!(
            items,
            json!([
                {"mid":1,"kind":"file","ordinal":5,"name":"有效.txt"},
                {"mid":1,"kind":"image","ordinal":3,"name":"未命名图片"},
                {"mid":1,"kind":"image","ordinal":4,"name":"有效.jpg"}
            ])
        );
        assert!(!items.to_string().contains("private"));
        assert_eq!(
            list(&db, "SELECT files,images FROM messages WHERE id=5", []).unwrap(),
            json!([{"files":"{invalid","images":"[broken"}])
        );
    }

    #[test]
    fn activity_tracks_actual_steps_and_deduplicates_source_paths() {
        let db = workspace();
        db.execute_batch(
            r#"INSERT INTO code_context VALUES(2,'p','apply','["src/main.ts","src/shared.ts"]');
               INSERT INTO agent_steps(mid,seq,title,tool,state,input) VALUES
                (2,1,'读取入口','read_file','done','{"path":"src/main.ts"}'),
                (2,2,'读取组件','read_file','done','{"path":"src/view.tsx"}'),
                (2,3,'等待修改审批','write_file','waiting','{"path":"src/pending.ts"}'),
                (4,1,'其他任务','read_file','done','{"path":"other.ts"}');"#,
        )
        .unwrap();
        let data = activity(&db, "a").unwrap();
        assert_eq!(data["runs"].as_array().unwrap().len(), 1);
        let run = &data["runs"][0];
        assert_eq!(run["mid"], 2);
        assert_eq!(run["title"], "检查并修改项目");
        assert_eq!(run["state"], "running");
        assert_eq!(run["steps"], 3);
        assert_eq!(run["finished"], 2);
        assert_eq!(run["currentStep"], "等待修改审批");
        assert_eq!(run["stepState"], "waiting");
        assert_eq!(
            data["paths"],
            json!([
                {"mid":2,"path":"src/main.ts"},
                {"mid":2,"path":"src/shared.ts"},
                {"mid":2,"path":"src/view.tsx"}
            ])
        );
        assert_eq!(data["changes"], json!([]));
        assert!(!data.to_string().contains("other.ts"));
        db.execute_batch(
            "UPDATE agent_steps SET state='done' WHERE mid=2 AND seq=3;
             UPDATE messages SET state='done' WHERE id=2;",
        )
        .unwrap();
        let completed = activity(&db, "a").unwrap();
        assert_eq!(completed["runs"][0]["state"], "done");
        assert_eq!(completed["runs"][0]["finished"], 3);
    }

    #[test]
    fn activity_returns_real_child_lifecycles_in_reverse_order_for_this_chat() {
        let db = workspace();
        let done = crate::agent_children::start(&db, 2, "检查入口", "核对项目入口").unwrap();
        crate::agent_children::progress(&db, done, 2, "检查导入").unwrap();
        crate::agent_children::finish(&db, done, "done", 3, "入口正常").unwrap();
        let running = crate::agent_children::start(&db, 2, "检查测试", "核对现有测试").unwrap();
        crate::agent_children::progress(&db, running, 1, "读取测试文件").unwrap();
        db.execute("UPDATE messages SET state='running' WHERE id=4", [])
            .unwrap();
        crate::agent_children::start(&db, 4, "其他会话的检查", "不得泄露到会话 A").unwrap();
        let data = activity(&db, "a").unwrap();
        let children = data["children"].as_array().unwrap();
        assert_eq!(children.len(), 2);
        assert_eq!(children[0]["id"], running);
        assert_eq!(children[0]["mid"], 2);
        assert_eq!(children[0]["name"], "检查测试");
        assert_eq!(children[0]["task"], "核对现有测试");
        assert_eq!(children[0]["state"], "running");
        assert_eq!(children[0]["steps"], 1);
        assert_eq!(children[0]["currentStep"], "读取测试文件");
        assert_eq!(children[0]["result"], "");
        assert!(children[0]["started"].is_i64());
        assert!(children[0].get("finished").is_some_and(V::is_null));
        assert_eq!(children[1]["id"], done);
        assert_eq!(children[1]["state"], "done");
        assert_eq!(children[1]["steps"], 3);
        assert_eq!(children[1]["result"], "入口正常");
        assert!(children[1]["finished"].is_i64());
        assert_eq!(children[0].as_object().unwrap().len(), 10);
        assert!(!data.to_string().contains("不得泄露"));
        assert_eq!(data["runs"][0]["steps"], 0);
    }

    #[test]
    fn activity_distinguishes_queued_children_and_actual_activation_time() {
        let db = workspace();
        let id = crate::agent_children::enqueue(&db, 2, "检查入口", "等待并发空位").unwrap();
        db.execute("UPDATE agent_children SET started=1 WHERE id=?", [id]).unwrap();
        let queued = activity(&db, "a").unwrap();
        assert_eq!(queued["children"][0]["id"], id);
        assert_eq!(queued["children"][0]["state"], "queued");
        assert_eq!(queued["children"][0]["started"], 1);
        assert_eq!(queued["children"][0]["finished"], V::Null);
        assert_eq!(queued["children"][0]["steps"], 0);
        let before = crate::store::now();
        crate::agent_children::activate(&db, id).unwrap();
        let running = activity(&db, "a").unwrap();
        assert_eq!(running["children"][0]["state"], "running");
        assert!(running["children"][0]["started"].as_i64().unwrap() >= before);
        crate::agent_children::settle(&db, 2, "stopped").unwrap();
        let stopped = activity(&db, "a").unwrap();
        assert_eq!(stopped["children"][0]["state"], "stopped");
        assert!(stopped["children"][0]["finished"].is_i64());
    }

    #[test]
    fn changes_keep_distinct_paths_and_exclude_undone_or_unapplied_edits() {
        let db = workspace();
        db.execute_batch(
            r#"INSERT INTO agent_steps(mid,seq,title,tool,state,input,output,changes) VALUES
                (2,1,'修改两个文件','write_file','done','{}','{"applied":true}',
                    '[{"path":"a.ts","before":"old-a","after":"new-a"},{"path":"b.ts","before":null,"after":"new-b"}]'),
                (2,2,'继续修改','replace_text','done','{}','{"applied":true}',
                    '[{"path":"a.ts","before":"new-a","after":"final-a"}]'),
                (2,3,'已经撤销','delete_file','undone','{}','{"applied":true}',
                    '[{"path":"reverted.ts","before":"text","after":null}]'),
                (2,4,'仅预览','write_file','done','{}','{"applied":false}',
                    '[{"path":"preview.ts","before":null,"after":"text"}]'),
                (2,5,'无实际变化','replace_text','done','{}','{"applied":true}',
                    '[{"path":"same.ts","before":"same","after":"same"}]'),
                (4,1,'其他会话修改','write_file','done','{}','{"applied":true}',
                    '[{"path":"other.ts","before":null,"after":"text"}]');"#,
        )
        .unwrap();
        let data = activity(&db, "a").unwrap();
        assert_eq!(
            data["changes"],
            json!([
                {"mid":2,"path":"a.ts"},
                {"mid":2,"path":"b.ts"}
            ])
        );
        assert!(!data.to_string().contains("old-a"));
        assert!(!data.to_string().contains("final-a"));
        assert_eq!(
            file_diff(&db, "a", "a.ts").unwrap(),
            json!({"path":"a.ts","before":"old-a","after":"final-a"})
        );
        assert_eq!(
            file_diff(&db, "a", "b.ts").unwrap(),
            json!({"path":"b.ts","before":null,"after":"new-b"})
        );
        for path in [
            "reverted.ts",
            "preview.ts",
            "same.ts",
            "other.ts",
            "../a.ts",
        ] {
            assert!(file_diff(&db, "a", path).is_err());
        }
        db.execute("UPDATE agent_steps SET state='undone' WHERE mid=2", [])
            .unwrap();
        assert_eq!(activity(&db, "a").unwrap()["changes"], json!([]));
        assert!(file_diff(&db, "a", "a.ts").is_err());
    }

    #[test]
    fn file_diff_joins_turns_without_including_external_changes() {
        let db = workspace();
        db.execute_batch(
            r#"INSERT INTO messages(id,chat,user,body,state) VALUES(5,'a',0,'后续任务','done');
               INSERT INTO agent_runs VALUES(5,'p','bound-root','apply','ask');
               INSERT INTO agent_steps(mid,seq,title,tool,state,input,output,changes) VALUES
                (5,2,'移动','move_file','done','{}','{"applied":true}',
                    '[{"path":"旧.ts","before":"外部修改","after":null},{"path":"新.ts","before":null,"after":"外部修改"}]'),
                (5,1,'继续修改','replace_text','done','{}','{"applied":true}',
                    '[{"path":"旧.ts","before":"中间结果","after":"完成"}]'),
                (4,1,'其他会话','write_file','done','{}','{"applied":true}',
                    '[{"path":"旧.ts","before":"中间结果","after":"其他会话内容"}]'),
                (2,1,'初次修改','write_file','done','{}','{"applied":true}',
                    '[{"path":"旧.ts","before":"原始","after":"中间结果"}]'),
                (2,2,'命令','run_command','done','{}','{"applied":true}',
                    '[{"path":"旧.ts","before":"中间结果","after":"命令内容"}]');"#,
        )
        .unwrap();
        assert_eq!(
            file_diff(&db, "a", "旧.ts").unwrap(),
            json!({"path":"旧.ts","patches":[
                {"path":"旧.ts","before":"原始","after":"完成"},
                {"path":"旧.ts","before":"外部修改","after":null}
            ]})
        );
        assert_eq!(
            file_diff(&db, "a", "新.ts").unwrap(),
            json!({"path":"新.ts","before":null,"after":"外部修改"})
        );
    }

    #[test]
    fn file_diff_handles_cancelled_edits_and_caps_disconnected_snapshots() {
        let db = workspace();
        db.execute_batch(
            r#"INSERT INTO agent_steps(mid,seq,title,tool,state,input,output,changes) VALUES
                (2,1,'新增空文件','write_file','done','{}','{"applied":true}',
                    '[{"path":"tmp","before":null,"after":""}]'),
                (2,2,'删除空文件','delete_file','done','{}','{"applied":true}',
                    '[{"path":"tmp","before":"","after":null}]');"#,
        )
        .unwrap();
        assert!(file_diff(&db, "a", "tmp").unwrap_err().contains("抵消"));

        for seq in 3..=5 {
            let changes = json!([{
                "path":"large",
                "before":"a".repeat(400_000),
                "after":"b".repeat(400_000)
            }]);
            db.execute(
                r#"INSERT INTO agent_steps(mid,seq,title,tool,state,input,output,changes)
                   VALUES(2,?1,'写入','write_file','done','{}','{"applied":true}',?2)"#,
                rusqlite::params![seq, changes.to_string()],
            )
            .unwrap();
        }
        assert!(file_diff(&db, "a", "large")
            .unwrap_err()
            .contains("分别查看"));
    }

    #[test]
    fn moving_a_chat_or_rebinding_a_directory_invalidates_old_run_records() {
        let db = workspace();
        let child = crate::agent_children::start(&db, 2, "检查源码", "核对旧目录").unwrap();
        crate::agent_children::finish(&db, child, "done", 1, "旧目录检查完成").unwrap();
        db.execute_batch(
            r#"INSERT INTO code_context VALUES(2,'p','apply','["old.ts"]');
               INSERT INTO agent_steps(mid,seq,title,tool,state,input,output,changes) VALUES
                (2,1,'修改文件','write_file','done','{}','{"applied":true}',
                    '[{"path":"old.ts","before":null,"after":"text"}]');"#,
        )
        .unwrap();
        let original = activity(&db, "a").unwrap();
        assert_eq!(original["runs"].as_array().unwrap().len(), 1);
        assert_eq!(original["paths"].as_array().unwrap().len(), 1);
        assert_eq!(original["changes"].as_array().unwrap().len(), 1);
        assert_eq!(original["children"].as_array().unwrap().len(), 1);
        let empty = json!({"runs":[],"paths":[],"changes":[],"children":[]});
        // Rebinding must remain blocked while a project task is running.
        assert!(db
            .execute("UPDATE projects SET root='new-root' WHERE id='p'", [])
            .is_err());
        assert_eq!(activity(&db, "a").unwrap(), original);
        db.execute("UPDATE messages SET state='done' WHERE id=2", [])
            .unwrap();
        db.execute("UPDATE projects SET root='new-root' WHERE id='p'", [])
            .unwrap();
        assert_eq!(activity(&db, "a").unwrap(), empty);
        assert!(file_diff(&db, "a", "old.ts").is_err());
        db.execute_batch(
            "UPDATE projects SET root='bound-root' WHERE id='p';
             UPDATE chats SET folder='' WHERE id='a';",
        )
        .unwrap();
        assert_eq!(activity(&db, "a").unwrap(), empty);
        assert_eq!(activity(&db, "missing").unwrap(), empty);
        assert!(file_diff(&db, "a", "old.ts").is_err());
    }
}
