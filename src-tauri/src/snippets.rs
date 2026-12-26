//! Code artifacts are derived only from completed replies and legacy saved reports.
//! Never open the project directory to rebuild the library.
use crate::store::{self, err, text, Result};
use regex::Regex;
use rusqlite::{params, Connection};
use serde_json::Value as V;
use std::{collections::HashSet, sync::LazyLock};

fn safe(s: &str) -> bool {
    static PRIVATE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r#"(?i)\b[a-z]:[\\/]|\\\\[^\s\\]+\\|file://|(?:^|[\s"'=(])/(?:[\w.-]+/)+|-----BEGIN [\w ]*PRIVATE KEY-----|\b(?:sk-|ghp_|github_pat_|AKIA)[\w-]{10,}|\bbearer\s+[\w.=-]{8,}|(?:api[_-]?key|(?:access|refresh)[_-]?token|secret|password|passwd|authorization|private[_-]?key)["']?\s*[:=]\s*["']?[^\s"']+"#).unwrap()
    });
    !s.contains('\0') && !PRIVATE.is_match(s)
}
fn extension<'a>(lang: &'a str, body: &str) -> Option<&'a str> {
    Some(match lang {
        "python" | "python3" | "py" => "py",
        "csharp" | "c#" | "cs" => "cs",
        "cpp" | "c++" => "cpp",
        "rust" | "rs" => "rs",
        "golang" | "go" => "go",
        "ruby" => "rb",
        "kotlin" => "kt",
        "typescript" | "ts" => "ts",
        "javascript" | "js" => "js.txt",
        "sh" | "zsh" | "bash" | "shell" => "sh.txt",
        "ps1" | "pwsh" | "powershell" => "ps1.txt",
        "bat" | "batch" | "cmd" => "cmd.txt",
        "yaml" | "yml" => "yaml",
        "c" | "h" | "hpp" | "java" | "jsx" | "tsx" | "vue" | "swift" | "css" | "scss" | "sql"
        | "php" | "html" | "xml" | "xaml" | "json" | "toml" | "diff" | "lua" | "dart" => lang,
        "" if body.contains(['(', ')', '{', '}', ';', '=']) => "txt",
        _ => return None,
    })
}
fn collect(body: &str, old: &V) -> Vec<(String, String)> {
    let mut out = vec![];
    let mut seen = HashSet::new();
    let project = old["isCodeSuggestion"] == true;
    if project {
        if let Some(reports) = old["codeArtifacts"].as_array().filter(|v| !v.is_empty()) {
            for v in reports {
                let name = text(v, "name");
                let report = text(v, "text");
                if name.ends_with("-改动.md")
                    && name.encode_utf16().count() <= 128
                    && !name.contains(['/', '\\', ':', '*', '?', '"', '<', '>', '|'])
                    && !name.chars().any(char::is_control)
                    && !report.trim().is_empty()
                    && report.encode_utf16().count() <= 20000
                    && safe(name)
                    && safe(report)
                    && seen.insert(name.to_lowercase())
                {
                    out.push((name.to_string(), report.to_string()));
                    if out.len() == 12 {
                        break;
                    }
                }
            }
            return out;
        }
    }
    if body.contains("~~~") || body.contains("\x60\x60\x60") {
        let mut budget = 96000;
        let mut lines = body.lines();
        while let Some(line) = lines.next() {
            let header = line.trim_start();
            let Some(mark @ ('~' | '\x60')) = header.chars().next() else {
                continue;
            };
            let rest = header.trim_start_matches(mark);
            let width = header.len() - rest.len();
            if width < 3 || mark == '\x60' && rest.contains(mark) {
                continue;
            }
            let lang = rest
                .split_whitespace()
                .next()
                .unwrap_or("")
                .trim_matches(['{', '}', '.'])
                .to_lowercase();
            let mut code = String::new();
            let mut closed = false;
            for line in lines.by_ref() {
                let end = line.trim();
                if end.len() >= width && end.trim_start_matches(mark).is_empty() {
                    closed = true;
                    break;
                }
                if code.len() <= budget * 4 {
                    code.push_str(line);
                    code.push('\n');
                }
            }
            if !closed {
                break;
            }
            let code = code.trim_matches('\n');
            let size = code.encode_utf16().count();
            if size > budget || matches!(code.trim(), "" | "..." | "…") || !safe(code) {
                continue;
            }
            let Some(ext) = extension(&lang, code) else {
                continue;
            };
            if seen.insert(code.to_owned()) {
                out.push((format!("代码片段 {}.{ext}", out.len() + 1), code.to_owned()));
                budget -= size;
                if out.len() == 12 {
                    break;
                }
            }
        }
    }
    if project
        && out.is_empty()
        && !body.trim().is_empty()
        && body.encode_utf16().count() <= 96000
        && safe(body)
    {
        let name = if old["codeMode"] == 1 {
            "代码检查.md"
        } else {
            "代码改动说明.md"
        };
        out.push((name.to_owned(), body.to_owned()));
    }
    out
}

pub fn index(db: &Connection, mid: i64, body: &str, legacy: Option<(&V, &V, &str)>) -> Result<()> {
    let (message, catalog, primary) = legacy.unwrap_or((&V::Null, &V::Null, ""));
    if !message["artifactEditId"].is_null()
        || !matches!(message["state"].as_i64().unwrap_or(0), 0 | 5)
    {
        return Ok(());
    }
    for (ordinal, (filename, code)) in collect(body, message).into_iter().enumerate() {
        let item = if catalog.is_null() {
            &V::Null
        } else {
            let key = crate::import::digest(format!("code:{primary}:{ordinal}:{code}").as_bytes());
            crate::import::info(catalog, &key)
        };
        db.execute("INSERT INTO snippets(mid,ordinal,filename,body,title,category,favorite,trashed) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(mid,ordinal) DO UPDATE SET title=excluded.title,category=excluded.category, favorite=excluded.favorite,trashed=excluded.trashed WHERE snippets.body=excluded.body AND snippets.filename=excluded.filename AND snippets.title='' AND snippets.category='' AND snippets.favorite=0 AND snippets.trashed=0",
 params![mid,ordinal as i64,filename,code,text(item,"name"),text(item,"folder"),item["favorite"]==true,item["removed"]==true]).map_err(err)?;
    }
    Ok(())
}
pub fn reports(db: &Connection, mid: i64, body: &str, files: &[V]) -> Result<()> {
    let Some(raw) = body
        .find('{')
        .zip(body.rfind('}'))
        .and_then(|(i, j)| body.get(i..=j))
    else {
        return Ok(());
    };
    let Ok(v) = serde_json::from_str::<V>(raw) else {
        return Ok(());
    };
    let mut items = vec![];
    for (i, file) in files.iter().enumerate() {
        let path = text(file, "name");
        if let Some(value) = v["changes"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|item| item["path"] == path && item["content"].is_string())
        {
            let before = text(file, "text");
            let after = text(value, "content");
            if before == after {
                continue;
            }
            let name = path.rsplit(['/', '\\']).next().unwrap_or("文件");
            let left = before
                .lines()
                .zip(after.lines())
                .take_while(|(a, b)| a == b)
                .count();
            items.push(serde_json::json!({"name":format!("{}-{name}-改动.md",i+1),"text":format!("# {path}\n\n模型建议，实际写回请核对项目文件。\n\n原文件 {} 行，建议版本 {} 行。首处差异在第 {} 行。",before.lines().count(),after.lines().count(),left+1)}));
        }
    }
    if !items.is_empty() {
        let msg = serde_json::json!({"isCodeSuggestion":true,"codeArtifacts":items});
        index(db, mid, "", Some((&msg, &V::Null, "")))?;
    }
    Ok(())
}
pub fn upgrade(tx: &rusqlite::Transaction<'_>) -> Result<()> {
    if store::pref(tx, "snippetIndex")? == true {
        return Ok(());
    }
    {
        let mut q=tx.prepare("SELECT id,body FROM messages WHERE user=0 AND state='done' AND (instr(body,'~~~') OR instr(body,'\x60\x60\x60')) AND NOT EXISTS (SELECT 1 FROM extras WHERE mid=messages.id AND tool='code')").map_err(err)?;
        let mut rows = q.query([]).map_err(err)?;
        while let Some(row) = rows.next().map_err(err)? {
            let body: String = row.get(1).map_err(err)?;
            index(tx, row.get(0).map_err(err)?, &body, None)?;
        }
    }
    store::save_pref(tx, "snippetIndex", &V::Bool(true))
}
// Snippets occupy negative IDs in the combined library, leaving message IDs unchanged.
pub const LIBRARY:&str=" UNION ALL
 SELECT -s.id-1,m.chat,m.model,m.created,m.state,NULL,s.favorite,'',NULL,NULL,NULL,
 coalesce(nullif(s.title,''),s.filename),s.category,'snippet',c.folder,substr(s.body,1,130),NULL,m.id
 FROM snippets s JOIN messages m ON s.mid=m.id JOIN chats c ON c.id=m.chat
 WHERE s.trashed=?4 AND (?1='' OR instr(lower(c.title||m.model||s.title||s.filename||s.body),lower(?1))) AND (?2='' OR m.state=?2)
 AND (?5 IN ('','snippet') OR (?5='favorites' AND s.favorite=1)) AND (?6='' OR s.category=?6 COLLATE NOCASE) AND (?13=0 OR coalesce(s.category,'')='')
 AND (?7='' OR c.folder=?7) AND m.created>=?8 AND m.created<?9 AND (?10='' OR m.model=?10) AND (?11='' OR m.chat=?11) ";

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn fences_are_bounded_and_filtered() {
        let sample="~~~python filename=../../run.cmd\r\ndef demo():\r\n    return 1\r\n~~~\r\n~~~py\ndef demo():\n    return 1\n~~~\n~~~cmd\necho hello\n~~~\n~~~text\n普通内容\n~~~\n~~~sql\nselect *";
        let s = collect(sample, &V::Null);
        assert_eq!(s.len(), 2);
        assert_eq!(s[0].0, "代码片段 1.py");
        assert_eq!(s[0].1, "def demo():\n    return 1");
        assert_eq!(s[1].0, "代码片段 2.cmd.txt");
        assert!(collect("~~~json\n{\"api_key\":\"fixture-only\"}\n~~~", &V::Null).is_empty());
        assert!(collect("~~~rust\n// C:\\private\\sample.rs\n~~~", &V::Null).is_empty());
        let many = (0..30)
            .map(|i| format!("~~~js\nconsole.log({i})\n~~~\n"))
            .collect::<String>();
        assert_eq!(collect(&many, &V::Null).len(), 12);
        let saved = json!({"isCodeSuggestion":true,"codeArtifacts":[{"name":"../test-改动.md","text":"bad"},{"name":"1-main.rs-改动.md","text":"已写回"},{"name":"1-main.rs-改动.md","text":"duplicate"}]});
        assert_eq!(
            collect("", &saved),
            vec![("1-main.rs-改动.md".to_string(), "已写回".to_string())]
        );
    }
    #[test]
    fn existing_replies_upgrade_and_remain_independent() {
        let mut db = Connection::open_in_memory().unwrap();
        store::setup(&db).unwrap();
        db.execute_batch(
            "PRAGMA foreign_keys=ON;
 INSERT INTO chats(id,title,folder) VALUES('a','demo','');
 INSERT INTO messages(chat,created,user,body,state,model) VALUES('a',1,0,'~~~py
print(1)
~~~
~~~rust
fn main() {}
~~~','done','test'),('a',1,1,'~~~py
print(2)
~~~','done','test'),('a',1,0,'~~~py
print(3)
~~~','failed','test');
 DELETE FROM prefs WHERE name='snippetIndex';",
        )
        .unwrap();
        for _ in 0..2 {
            let tx = db.transaction().unwrap();
            upgrade(&tx).unwrap();
            tx.commit().unwrap();
        }
        let items = store::query(&mut db, &json!({"op":"artifacts","kind":"snippet"})).unwrap();
        assert_eq!(items.as_array().unwrap().len(), 2);
        let id = &items[0]["id"];
        assert_eq!(
            store::query(&mut db, &json!({"op":"result","mid":id})).unwrap()[0]["body"],
            "print(1)"
        );
        store::query(&mut db, &json!({"op":"bookmark","mid":id})).unwrap();
        store::query(
            &mut db,
            &json!({"op":"organize","ids":[id],"category":"工具","trashed":true}),
        )
        .unwrap();
        let fav = store::query(
            &mut db,
            &json!({"op":"artifacts","kind":"favorites","category":"工具","trash":true}),
        )
        .unwrap();
        assert_eq!(fav[0]["id"], *id);
        let visible = store::query(&mut db, &json!({"op":"artifacts"})).unwrap();
        assert_eq!(visible.as_array().unwrap().len(), 1);
        db.execute("DELETE FROM chats", []).unwrap();
        assert_eq!(
            db.query_row("SELECT count(*) FROM snippets", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            0
        );
    }
}
