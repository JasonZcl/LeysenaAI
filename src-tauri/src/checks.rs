use crate::{import, model, store::*};
use rusqlite::Connection;
use serde_json::json;
use std::{
    io::{Read, Write},
    time::Instant,
};

#[cfg(not(feature = "smoke"))]
mod provider_audit;

#[test]
fn store_query_paths() {
    let mut db = Connection::open_in_memory().unwrap();
    setup(&db).unwrap();
    db.execute_batch("INSERT INTO profiles VALUES('p','local','chat','http://localhost','llm',0);
 INSERT INTO chats VALUES('c','示例',1,0,'','p');
 INSERT INTO messages(chat,user,body,created,model,state,workflow) VALUES('c',0,'待整理正文',1,'llm','done',1);
 ").unwrap();
    for op in [
        "overview",
        "chats",
        "tasks",
        "artifacts",
        "usage",
        "library",
        "messages",
        "result",
        "attachments",
        "versions",
    ] {
        query(&mut db, &json!({"op":op,"mid":1})).unwrap();
    }
    for op in [
        "pin", "rename", "move", "bookmark", "revise", "addDoc", "job", "folder",
    ] {
        query(&mut db,&json!({"op":op,"id":"c","mid":1,"body":"第二版","name":"本机","prompt":"提醒","text":"资料","profile":"p","at":now()+360000,"repeat":"daily"})).unwrap();
    }
    assert_eq!(
        query(&mut db, &json!({"op":"chats","q":"整理"})).unwrap()[0]["title"],
        "本机"
    );
    assert_eq!(
        query(&mut db, &json!({"op":"versions","mid":1})).unwrap()[0]["body"],
        "第二版"
    );
}
#[test]
fn profile_does_not_persist_session_key() {
    let db = Connection::open_in_memory().unwrap();
    setup(&db).unwrap();
    let cache = model::Secrets::default();
    let mut args = json!({"name":"测试","model":"fake","url":"http://localhost:1234/v1","protocol":"chat","key":"local-fake","remember":false});
    let k = model::configure(&db, &cache, &args).unwrap();
    assert!(!list(&db, "SELECT * FROM profiles", [])
        .unwrap()
        .to_string()
        .contains("local-fake"));
    args["id"] = k;
    args["url"] = json!("https://example.org");
    assert!(model::configure(&db, &cache, &args).is_err());
}
#[tokio::test]
async fn stream_over_loopback() {
    let socket = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = socket.local_addr().unwrap();
    let server = std::thread::spawn(move || {
        let (mut tcp, _) = socket.accept().unwrap();
        let mut buf = [0; 8000];
        let n = tcp.read(&mut buf).unwrap();
        assert!(String::from_utf8_lossy(&buf[..n]).contains("POST /v1/chat/completions"));
        let data="data: {\"choices\":[{\"delta\":{\"content\":\"收到\"}}]}\r\n\r\ndata: {\"choices\":[{\"delta\":{\"content\":\"了\"},\"finish_reason\":\"stop\"}],\"usage\":{\"prompt_tokens\":7,\"completion_tokens\":3}}\n\ndata: [DONE]\n\n";
        write!(tcp,"HTTP/1.1 200 OK\r\nContent-Length: {}\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n",data.len()).unwrap();
        for chunk in data.as_bytes().chunks(2) {
            tcp.write_all(chunk).unwrap();
        }
    });
    let p = model::Profile {
        options: json!({}),
        protocol: "chat".into(),
        model: "local".into(),
        key: "".into(),
        url: format!("http://{addr}/v1"),
    };
    let http = reqwest::Client::builder().no_proxy().build().unwrap();
    let mut reply = model::Reply::default();
    let mut deltas = String::new();
    p.request(
        &http,
        &[json!({"user":true,"body":"你好"})],
        "",
        &mut reply,
        |d| deltas.push_str(d),
    )
    .await
    .unwrap();
    assert_eq!(deltas, "收到了");
    assert_eq!(reply.input, Some(7));
    assert_eq!(reply.output, Some(3));
    server.join().unwrap();
}
#[test]
#[ignore = "Set LEYSENA_FIXTURE to the synthetic WPF workspace created by the benchmark"]
fn synthetic_import_and_first_page() {
    let root = std::path::PathBuf::from(std::env::var_os("LEYSENA_FIXTURE").unwrap());
    let path = std::env::temp_dir().join(format!("leysena-{}.sqlite", id()));
    let mut db = connect(&path).unwrap();
    setup(&db).unwrap();
    let t = Instant::now();
    let result = import::workspace(&mut db, &root).unwrap();
    println!("Import: {result}, {:?}", t.elapsed());
    assert_eq!(result["added"], 1200);
    assert_eq!(
        db.query_row("select count(*) from messages", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        40000
    );
    let started = Instant::now();
    let tasks = query(&mut db, &json!({"op":"tasks"})).unwrap();
    assert_eq!(tasks.as_array().unwrap().len(), 50);
    println!("First 50 tasks: {:?}", started.elapsed());
    drop(db);
    for _ in 0..5 {
        let start = Instant::now();
        let mut db = connect(&path).unwrap();
        setup(&db).unwrap();
        let a = query(&mut db, &json!({"op":"overview"})).unwrap();
        let b = query(&mut db, &json!({"op":"chats"})).unwrap();
        let c = query(&mut db, &json!({"op":"library"})).unwrap();
        let n = json!([a, b, c]).to_string().len();
        println!(
            "Open overview + 50 chats + 50 documents: {:?}, {n} bytes",
            start.elapsed()
        );
    }
    std::fs::remove_file(path).unwrap();
}

#[test]
fn upgrading_a_preview_keeps_chats_and_job_ownership() {
    let mut db = Connection::open_in_memory().unwrap();
    db.execute_batch("CREATE TABLE chats(id TEXT PRIMARY KEY,title TEXT,updated INTEGER,pinned INTEGER DEFAULT 0,folder TEXT,profile TEXT);
 INSERT INTO chats VALUES('original','原会话',7,1,'','p');").unwrap();
    setup(&db).unwrap();
    setup(&db).unwrap();
    db.execute_batch(
        "INSERT INTO profiles VALUES('p','模拟','chat','http://localhost','mock',0);
 INSERT INTO chats VALUES('b','另一个会话',1,0,'','p');",
    )
    .unwrap();
    for name in ["a", "b"] {
        query(&mut db,&json!({"op":"job","id":name,"name":name,"prompt":"库存提醒","profile":"p","at":now()+3600000,"delivery":"original","repeat":"interval","minutes":10})).unwrap();
    }
    query(&mut db, &json!({"op":"bindPlans","id":"b","ids":["a"]})).unwrap();
    assert!(query(
        &mut db,
        &json!({"op":"bindPlans","id":"original","ids":["b","a"],"remove":true})
    )
    .is_err());
    assert_eq!(
        query(&mut db, &json!({"op":"overview"})).unwrap()["jobs"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    query(
        &mut db,
        &json!({"op":"bindPlans","id":"b","ids":["a"],"remove":true}),
    )
    .unwrap();
    assert_eq!(
        query(&mut db, &json!({"op":"chats"})).unwrap()[0]["title"],
        "原会话"
    );
    let jobs = query(&mut db, &json!({"op":"overview"})).unwrap();
    assert_eq!(jobs["jobs"][0]["delivery"], "original");
    assert_eq!(jobs["jobs"][0]["minutes"], 10);
    assert_eq!(
        db.query_row("SELECT count(*) FROM bindings", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        1
    );
}
#[test]
fn library_feed_merges_before_paging_and_preserves_source_ids() {
    let mut db = Connection::open_in_memory().unwrap();
    setup(&db).unwrap();
    db.execute_batch(
        "INSERT INTO chats(id,title) VALUES('c','项目例会');
         INSERT INTO messages(id,chat,user,body,created,model,state,workflow) VALUES
           (1,'c',0,'Alpha 成果正文',100,'demo','done',1),
           (2,'c',0,'Alpha 已回收',300,'demo','done',1),
           (3,'c',0,'Alpha 普通回复',400,'demo','done',NULL);
         INSERT INTO library VALUES('1','资料.txt','Alpha 资料正文',100);
         WITH RECURSIVE seq(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM seq WHERE i<49)
         INSERT INTO library SELECT printf('d%02d',i),'其他资料','内容',200 FROM seq;",
    )
    .unwrap();
    query(&mut db, &json!({"op":"organize","ids":[2],"trashed":true})).unwrap();

    let first = query(&mut db, &json!({"op":"libraryFeed"})).unwrap();
    let next = query(&mut db, &json!({"op":"libraryFeed","offset":50})).unwrap();
    assert_eq!(first.as_array().unwrap().len(), 50);
    assert_eq!(first[0]["id"], "d49");
    assert_eq!(first[48]["id"], "d01");
    assert_eq!(first[49]["entryType"], "artifact");
    assert_eq!(first[49]["id"], 1);
    assert_eq!(next.as_array().unwrap().len(), 1);
    assert_eq!(next[0]["entryType"], "document");
    assert_eq!(next[0]["id"], "1");

    let matches = query(&mut db, &json!({"op":"libraryFeed","q":" alpha "})).unwrap();
    assert_eq!(matches, json!([first[49], next[0]]));
    let trash = query(&mut db, &json!({"op":"artifacts","trash":true})).unwrap();
    assert_eq!(trash[0]["id"], 2);
    let docs = query(&mut db, &json!({"op":"library","q":"alpha"})).unwrap();
    assert_eq!(docs.as_array().unwrap().len(), 1);
    assert_eq!(docs[0]["id"], "1");
}

#[test]
fn filters_and_recycle_do_not_delete_chat_text() {
    let mut db = Connection::open_in_memory().unwrap();
    setup(&db).unwrap();
    db.execute_batch("INSERT INTO chats VALUES('k','项目例会',1,0,'folder','p');
 INSERT INTO messages(chat,user,body,created,model,state,workflow) VALUES('k',0,'内容',150,'demo','done',1);").unwrap();
    query(
        &mut db,
        &json!({"op":"organize","ids":[1],"title":"三月报表","category":"月报"}),
    )
    .unwrap();
    let mut f = json!({"op":"artifacts","kind":"docs","model":"demo","project":"folder","chat":"k","category":"月报","from":100,"to":200,"q":"报表"});
    assert_eq!(query(&mut db, &f).unwrap()[0]["id"], 1);
    query(&mut db, &json!({"op":"organize","ids":[1],"trashed":true})).unwrap();
    assert_eq!(query(&mut db, &f).unwrap(), json!([]));
    f["trash"] = true.into();
    assert_eq!(query(&mut db, &f).unwrap()[0]["id"], 1);
    assert_eq!(
        query(&mut db, &json!({"op":"result","mid":1})).unwrap()[0]["body"],
        "内容"
    );
    query(&mut db, &json!({"op":"organize","ids":[1],"trashed":false})).unwrap();
    assert_eq!(query(&mut db, &f).unwrap(), json!([]));
}

#[test]
fn running_jobs_are_protected_and_batch_deletion_is_atomic() {
    let mut db = Connection::open_in_memory().unwrap();
    setup(&db).unwrap();
    db.execute_batch(
        "PRAGMA foreign_keys=ON;
 INSERT INTO chats(id,title) VALUES('c','test');
 INSERT INTO messages(id,chat,state) VALUES(1,'c','running');
 INSERT INTO jobs(id,name) VALUES('active','A'),('idle','B');
 INSERT INTO plans(id,delivery) VALUES('active','c'),('idle','c');
 INSERT INTO runs(job,title,mid) VALUES('active','A',1);",
    )
    .unwrap();
    for req in [
        json!({"op":"deleteJob","id":"active"}),
        json!({"op":"jobBatch","mode":"remove","ids":["idle","active"]}),
        json!({"op":"bindPlans","id":"c","remove":true,"ids":["idle","active"]}),
    ] {
        assert!(query(&mut db, &req).unwrap_err().contains("正在运行"));
        assert_eq!(
            db.query_row("SELECT count(*) FROM jobs", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            2
        );
    }
    query(&mut db, &json!({"op":"deleteJob","id":"idle"})).unwrap();
    db.execute("UPDATE messages SET state='done' WHERE id=1", [])
        .unwrap();
    query(
        &mut db,
        &json!({"op":"bindPlans","id":"c","remove":true,"ids":["active"]}),
    )
    .unwrap();
    assert_eq!(
        query(&mut db, &json!({"op":"runs","id":"active"})).unwrap()[0]["state"],
        "done"
    );
}

#[test]
fn legacy_selection_per_run_status_and_safe_removal() {
    let root = tempfile::tempdir().unwrap();
    let write = |path: &str, v: serde_json::Value| {
        std::fs::write(root.path().join(path), v.to_string()).unwrap()
    };
    std::fs::create_dir(root.path().join("Conversations")).unwrap();
    let chat = uuid::Uuid::new_v4();
    let (profile, project, job, a, b) = (id(), id(), id(), id(), id());
    let stamp = "2026-10-01T09:00:00Z";
    let endpoint = import::digest(b"Compatible\nhttps://example.com/v1");
    write(
        "models.json",
        json!({"items":[{"profile":{"id":profile,"provider":2,"baseUrl":"https://example.com/v1","model":"default","envKey":true}}]}),
    );
    write("projects.json", json!([{"id":project,"name":"Project"}]));
    write(
        &format!("Conversations/{}.json", chat.simple()),
        json!({"id":chat,"title":"test","modelId":profile,"modelSelection":{"model":"selected","reasoningEffort":"high"},"messages":[
           {"createdAt":stamp,"text":"first","scheduledRunId":a,"state":5},
           {"createdAt":stamp,"text":"second","scheduledRunId":b,"state":4},
           {"createdAt":stamp,"text":"unrelated"}
        ]}),
    );
    write(
        "schedules.json",
        json!({"jobs":[{"id":job,"name":"plan","modelId":profile,"modelSelection":{"model":"bound"},"executionEndpoint":endpoint,"projectId":project,"nextRunAt":"2030-01-01T00:00:00Z","webSearch":true,"searchService":{"connectionId":profile,"endpoint":endpoint,"model":"tool"}}],"runs":[
           {"id":a,"jobId":job,"conversationId":chat,"startedAt":stamp,"state":5},
           {"id":b,"jobId":job,"conversationId":chat,"startedAt":stamp,"state":4}
        ]}),
    );
    let mut db = Connection::open_in_memory().unwrap();
    db.execute_batch("PRAGMA foreign_keys=ON;").unwrap();
    setup(&db).unwrap();
    for _ in 0..2 {
        import::workspace(&mut db, root.path()).unwrap();
    }
    let c = query(&mut db, &json!({"op":"chat","id":chat})).unwrap();
    assert_eq!(c[0]["fixedModel"], "selected");
    query(
        &mut db,
        &json!({"op":"setSelection","id":chat,"profile":profile,"model":"new-model"}),
    )
    .unwrap();
    assert_eq!(
        query(&mut db, &json!({"op":"chat","id":chat})).unwrap()[0]["fixedModel"],
        "new-model"
    );
    let meta = query(&mut db, &json!({"op":"overview"})).unwrap();
    let j = &meta["jobs"][0];
    assert_eq!(j["project"], project);
    assert_eq!(j["fixedModel"], "bound");
    assert_eq!(j["service_model"], "tool");
    assert_eq!(j["enabled"], 0);
    assert_eq!(j["locked"], 0);
    assert!(meta["profiles"][0]["envKey"].is_null());
    let runs = query(&mut db, &json!({"op":"runs"})).unwrap();
    assert_eq!(runs.as_array().unwrap().len(), 2);
    assert_eq!(runs[0]["mid"], 2);
    assert_eq!(runs[1]["mid"], 1);
    assert_eq!(runs[0]["state"], "skipped");
    assert_eq!(runs[1]["state"], "partial");
    query(&mut db, &json!({"op":"deleteChat","id":chat})).unwrap();
    db.execute_batch("INSERT INTO chats(id) VALUES('other');INSERT INTO messages(id,chat,user) VALUES(1,'other',0),(2,'other',0)").unwrap();
    let logs = query(&mut db, &json!({"op":"runs"})).unwrap();
    assert!(logs[0]["chat"].is_null() && logs[1]["chat"].is_null());
    assert_eq!(logs[1]["state"], "partial");
    assert_eq!(
        query(
            &mut db,
            &json!({"op":"tasks","kind":"scheduled","id":"skipped"})
        )
        .unwrap()
        .as_array()
        .unwrap()
        .len(),
        1
    );
}

#[test]
fn isolated_results_and_analysis_file_versions() {
    let mut db = Connection::open_in_memory().unwrap();
    setup(&db).unwrap();
    db.execute_batch("INSERT INTO chats VALUES('c','Demo',1,0,'','p');
    INSERT INTO messages(chat,user,body,created,model,state,workflow) VALUES('c',0,'original',1,'model','done',5),('c',0,'copy',2,'model','done',5),('c',0,'ongoing',3,'model','running',NULL);
    INSERT INTO message_scope(mid,kind,source) VALUES(2,'delivery',1);").unwrap();
    let file = json!({"name":"table.csv","container":"c","file":"f"});
    db.execute(
        "INSERT INTO extras(mid,downloads,tool) VALUES(1,?,'compute')",
        [json!([file]).to_string()],
    )
    .unwrap();
    let child = query(
        &mut db,
        &json!({"op":"saveAnalysis","mid":1,"ordinal":0,"file":file,"encoded":"YQ=="}),
    )
    .unwrap();
    assert_eq!(
        query(&mut db, &json!({"op":"messages","id":"c"}))
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        3
    );
    assert_eq!(
        query(&mut db, &json!({"op":"tasks"}))
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        2
    );
    assert_eq!(
        query(&mut db, &json!({"op":"artifacts"}))
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        2
    );
    assert_eq!(
        query(&mut db, &json!({"op":"tasks","id":"paused","paused":["c"]})).unwrap()[0]["id"],
        3
    );
    assert_eq!(
        query(
            &mut db,
            &json!({"op":"tasks","id":"running","paused":["c"]})
        )
        .unwrap(),
        json!([])
    );
    query(
        &mut db,
        &json!({"op":"replaceFile","mid":child,"name":"table.csv","encoded":"Yg=="}),
    )
    .unwrap();
    query(
        &mut db,
        &json!({"op":"restoreFile","mid":child,"revision":1}),
    )
    .unwrap();
    let bytes: Vec<u8> = db
        .query_row(
            "SELECT data FROM archive WHERE mid=?",
            [child.as_i64()],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(bytes, b"a");
    assert_eq!(
        query(&mut db, &json!({"op":"fileVersions","mid":child})).unwrap()[0]["revision"],
        3
    );
}

#[test]
fn expired_recurring_plans_resume_and_locked_plans_do_not() {
    let mut db = Connection::open_in_memory().unwrap();
    setup(&db).unwrap();
    db.execute_batch(
        "INSERT INTO profiles VALUES('p','demo','chat','http://localhost','model',0);",
    )
    .unwrap();
    query(&mut db,&json!({"op":"job","id":"j","name":"every day","prompt":"test","at":now()+60000,"profile":"p","repeat":"daily","fixedModel":"other"})).unwrap();
    db.execute("UPDATE jobs SET enabled=0,at=?", [now() - 2 * 86400000])
        .unwrap();
    query(&mut db, &json!({"op":"toggleJob","id":"j"})).unwrap();
    let meta = query(&mut db, &json!({"op":"overview"})).unwrap();
    assert_eq!(meta["jobs"][0]["fixedModel"], "other");
    assert!(meta["jobs"][0]["at"].as_i64().unwrap() > now());
    db.execute_batch("UPDATE job_context SET locked=1; UPDATE jobs SET enabled=0")
        .unwrap();
    assert!(query(
        &mut db,
        &json!({"op":"jobBatch","ids":["j"],"mode":"resume"})
    )
    .is_err());
}

#[test]
fn preserved_options_and_code_report_versions() {
    let p = model::Profile {
        model: "gpt-6.3-astra".into(),
        protocol: "responses".into(),
        url: "https://api.openai.com/v1".into(),
        key: String::new(),
        options: json!({"reasoningEffort":"high","serviceTier":"fast"}),
    };
    let (_, payload) = p.payload(&[], "");
    assert_eq!(payload["reasoning"]["effort"], "high");
    assert_eq!(payload["service_tier"], "fast");
    let mut db = Connection::open_in_memory().unwrap();
    setup(&db).unwrap();
    db.execute_batch("INSERT INTO chats(id) VALUES('chat'); INSERT INTO messages(id,chat,user,state,created) VALUES(1,'chat',0,'done',1);").unwrap();
    crate::snippets::reports(
        &db,
        1,
        &json!({"changes":[{"path":"src/demo.rs","content":"NEW CONTENT"}]}).to_string(),
        &[json!({"name":"src/demo.rs","text":"PRIVATE SOURCE"})],
    )
    .unwrap();
    let report = query(&mut db, &json!({"op":"result","mid":-2})).unwrap();
    assert!(report[0]["body"].as_str().unwrap().contains("demo.rs"));
    assert!(!report.to_string().contains("PRIVATE SOURCE"));
    query(&mut db, &json!({"op":"revise","mid":-2,"body":"revision"})).unwrap();
    let versions = query(&mut db, &json!({"op":"versions","mid":-2})).unwrap();
    assert_eq!(versions[0]["body"], "revision");
    assert_eq!(versions[1]["body"], report[0]["body"]);
}

#[test]
fn cny_rates_are_converted_once_at_request_time() {
    let db = Connection::open_in_memory().unwrap();
    setup(&db).unwrap();
    db.execute_batch(
        "INSERT INTO profiles VALUES('p','demo','responses','https://api.openai.com/v1','model',0)",
    )
    .unwrap();
    save_pref(
        &db,
        "prices",
        &json!({"p/model":{"input":7,"output":14,"unit":"CNY"}}),
    )
    .unwrap();
    save_pref(&db, "currency", &json!({"rate":7})).unwrap();
    let mut reply = model::Reply::default();
    reply.input = Some(1000000);
    reply.output = Some(500000);
    reply.tool_cost = 0.04;
    crate::runner::ledger(&db, 1, "p", "model", "auto", &reply).unwrap();
    save_pref(&db, "currency", &json!({"rate":8})).unwrap();
    assert_eq!(
        db.query_row("SELECT cost FROM ledger", [], |r| r.get::<_, f64>(0))
            .unwrap(),
        2.04
    );
}

#[test]
fn files_and_partial_runs_are_filterable_without_duplicate_tasks() {
    let mut db = Connection::open_in_memory().unwrap();
    setup(&db).unwrap();
    db.execute_batch(
        r#"INSERT INTO chats VALUES('c','普通会话',1,0,'','p');
     INSERT INTO messages(chat,user,body,created,model,state,files) VALUES
      ('c',1,'整理',1,'','done','[{"name":"Rates.CSV","text":"not-a-file-name"}]'),
      ('c',0,'普通分析',2,'m','done','[]'),
      ('c',0,'简报',3,'m','done','[]'),
      ('c',0,'闲聊',4,'m','done','[]');
     INSERT INTO extras(mid,tool,downloads) VALUES(2,'compute','[{"name":"Forecast.XLSX"}]');
     INSERT INTO runs(job,title,started,mid,error) VALUES('j','晨报',9,3,'部分数据未返回');
     INSERT INTO run_info(run,state,elapsed) VALUES(1,'partial',451);
     INSERT INTO run_documents VALUES(1,'["Daily.docx"]');"#,
    )
    .unwrap();
    for name in ["rates.csv", "FORECAST.xlsx", "daily.DOCX"] {
        let files = query(&mut db, &json!({"op":"tasks","kind":"files","q":name})).unwrap();
        assert_eq!(files.as_array().unwrap().len(), 1, "{name}");
        assert!(text(&files[0], "fileNames")
            .to_lowercase()
            .contains(&name.to_lowercase()));
    }
    let tasks = query(&mut db, &json!({"op":"tasks","kind":"special"})).unwrap();
    assert_eq!(tasks.as_array().unwrap().len(), 2);
    let row = &tasks[0];
    assert_eq!(row["title"], "晨报");
    assert_eq!(row["created"], 9);
    assert_eq!(row["elapsed"], 451);
    assert_eq!(row["notice"], "部分数据未返回");
    assert_eq!(row["state"], "partial");
    assert_eq!(row["latest"], 1);
    for q in ["not-a-file-name", "简报"] {
        assert_eq!(
            query(
                &mut db,
                &json!({"op":"tasks","kind":"files","q":q,"id":"done"})
            )
            .unwrap(),
            json!([])
        );
    }
    assert_eq!(
        query(
            &mut db,
            &json!({"op":"tasks","kind":"scheduled","q":"晨报","id":"partial"})
        )
        .unwrap()
        .as_array()
        .unwrap()
        .len(),
        1
    );
}
#[test]
fn damaged_task_attachments_preserve_valid_names_and_search_results() {
    let mut db = Connection::open_in_memory().unwrap();
    setup(&db).unwrap();
    db.execute_batch(
        r#"INSERT INTO chats(id,title) VALUES('c','测试会话');
        INSERT INTO messages(id,chat,user,body,created,model,state,files) VALUES
          (1,'c',1,'用户要求',1,'','done','[]'),
          (2,'c',0,'保留正文',2,'m','done','[]');
        INSERT INTO message_scope(mid,kind) VALUES(1,'run');
        INSERT INTO extras(mid,downloads) VALUES(2,'[]');
        INSERT INTO runs(id,job,title,started,mid) VALUES(1,'j','测试计划',2,2);
        INSERT INTO run_documents VALUES(1,'[]');"#,
    )
    .unwrap();
    for (docs, uploads, downloads, expected) in [
        ("{broken", "[]", "[]", None),
        ("[]", "{broken", "[]", None),
        ("[]", "[]", "{broken", None),
        ("{}", "null", "false", None),
        (
            r#"["\u1680","\u2000\u2009","\u202f"]"#,
            r#"[{"name":"\u2002\u2003","text":"hidden-content"},{"name":"\ufeff"}]"#,
            r#"[{"name":"\u2028\u2029"},{"name":"\u205f"}]"#,
            None,
        ),
        (
            r#"["\u200a","Daily.md"]"#,
            r#"[{"name":"\u2007"},{"name":"Report.PDF","text":"hidden-content"}]"#,
            r#"[{"name":"\ufeff\u3000"},{"name":"Data.csv"}]"#,
            Some("Daily.md · Data.csv · Report.PDF"),
        ),
        (
            r#"[null,12,{}," ","\t","\u3000"]"#,
            r#"[{"name":false},{"name":{}},{"name":"\n"}]"#,
            r#"[null,42,"legacy"]"#,
            None,
        ),
        (
            "{broken",
            r#"[{"name":"Report.PDF","text":"hidden-content"}]"#,
            "broken",
            Some("Report.PDF"),
        ),
        (
            r#"[null,42,"Daily.md","Report.PDF"]"#,
            r#"["legacy",null,{"name":"Report.PDF"},{"name":false}]"#,
            r#"[false,{"name":"Data.csv"},{"name":"Daily.md"}]"#,
            Some("Daily.md · Data.csv · Report.PDF"),
        ),
        (
            "[]",
            r#"["{\"name\":\"Fake.txt\"}",{"name":"Report.PDF"}]"#,
            "[]",
            Some("Report.PDF"),
        ),
    ] {
        db.execute("UPDATE run_documents SET names=?", [docs])
            .unwrap();
        db.execute("UPDATE messages SET files=? WHERE id=1", [uploads])
            .unwrap();
        db.execute("UPDATE extras SET downloads=?", [downloads])
            .unwrap();
        let rows = query(&mut db, &json!({"op":"tasks"})).unwrap();
        assert_eq!(rows.as_array().unwrap().len(), 1);
        assert_eq!(rows[0]["fileNames"], json!(expected));
        assert_eq!(rows[0]["hasFiles"], i64::from(expected.is_some()));
        let files = query(&mut db, &json!({"op":"tasks","kind":"files"})).unwrap();
        assert_eq!(files.as_array().unwrap().len(), usize::from(expected.is_some()));
        for keyword in ["report.pdf", "DAILY.MD", "data.csv", "Fake.txt", "hidden-content"] {
            let matches = expected.is_some_and(|names| {
                names.to_lowercase().contains(&keyword.to_lowercase())
            });
            let hits = query(
                &mut db,
                &json!({"op":"tasks","kind":"files","q":keyword}),
            )
            .unwrap();
            assert_eq!(hits.as_array().unwrap().len(), usize::from(matches), "{keyword}");
        }
        let scheduled = query(
            &mut db,
            &json!({"op":"tasks","kind":"scheduled","q":"用户要求"}),
        )
        .unwrap();
        assert_eq!(scheduled.as_array().unwrap().len(), 1);
    }
}

#[test]
fn stale_picker_and_missing_document_do_not_modify_a_plan() {
    let mut db = Connection::open_in_memory().unwrap();
    setup(&db).unwrap();
    db.execute_batch(
        "INSERT INTO profiles VALUES('p','local','chat','http://localhost','llm',0);
      INSERT INTO folders VALUES('f','个人项目','project','');
      INSERT INTO chats VALUES('a','简报',1,0,'f','p'),('b','未分组',2,0,'','p');
      INSERT INTO library VALUES('doc','ref','file',0);",
    )
    .unwrap();
    let mut plan = json!({"op":"job","id":"j","name":"周报","delivery":"a","at":now()+60000,"profile":"p","prompt":"整理","repeat":"once","docs":["doc"]});
    query(&mut db, &plan).unwrap();
    let picker = json!({"op":"bindPlans","id":"b","ids":["j"],"expected":{"j":{"name":"周报","delivery":"a"}}});
    query(&mut db, &picker).unwrap();
    assert!(query(&mut db, &picker).is_err());
    db.execute("DELETE FROM library", []).unwrap();
    plan["editing"] = true.into();
    assert!(query(&mut db, &plan).is_err());
    let jobs = query(&mut db, &json!({"op":"overview"})).unwrap();
    assert_eq!(jobs["jobs"][0]["delivery"], "b");
    assert_eq!(
        query(&mut db, &json!({"op":"choices","q":"个人项目"})).unwrap()[0]["id"],
        "a"
    );
    assert_eq!(
        query(&mut db, &json!({"op":"chats","personal":true}))
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert_eq!(
        query(&mut db, &json!({"op":"chats","q":"简报","personal":true})).unwrap()[0]["id"],
        "a"
    );
    query(&mut db, &json!({"op":"deleteJob","id":"j"})).unwrap();
    plan["docs"] = json!([]);
    assert!(query(&mut db, &plan).is_err());
}
#[test]
fn mixed_resume_skips_elapsed_once_without_replaying_old_runs() {
    let mut db = Connection::open_in_memory().unwrap();
    setup(&db).unwrap();
    db.execute_batch("INSERT INTO profiles VALUES('p','local','chat','http://localhost','llm',0);")
        .unwrap();
    for kind in ["once", "daily"] {
        query(&mut db,&json!({"op":"job","id":kind,"name":kind,"profile":"p","prompt":"整理","repeat":kind,"at":now()+60000})).unwrap();
    }
    db.execute("UPDATE jobs SET enabled=0,at=?", [now() - 7200000])
        .unwrap();
    let resume = json!({"op":"jobBatch","mode":"resume","ids":["once","daily"]});
    assert_eq!(query(&mut db, &resume).unwrap()["skipped"], json!(["once"]));
    let jobs = query(&mut db, &json!({"op":"overview"})).unwrap();
    assert_eq!(jobs["jobs"][0]["enabled"], 0);
    assert_eq!(jobs["jobs"][1]["enabled"], 1);
    assert!(jobs["jobs"][1]["at"].as_i64().unwrap() > now());
    assert_eq!(query(&mut db, &json!({"op":"runs"})).unwrap(), json!([]));
}
#[test]
fn saving_paused_plans_preserves_state_and_elapsed_dates() {
    let mut db = Connection::open_in_memory().unwrap();
    setup(&db).unwrap();
    db.execute_batch("INSERT INTO profiles VALUES('p','local','chat','http://localhost','llm',0);")
        .unwrap();
    let past = now() - 7200000;
    let mut plan = json!({"op":"job","id":"paused","name":"暂停简报","profile":"p",
        "prompt":"整理","repeat":"once","at":past,"enabled":0});
    query(&mut db, &plan).unwrap();
    let stored = list(&db, "SELECT enabled,at FROM jobs WHERE id='paused'", []).unwrap();
    assert_eq!(stored[0], json!({"enabled":0,"at":past}));
    assert_eq!(
        list(
            &db,
            "SELECT id FROM jobs WHERE enabled=1 AND at<=?",
            [now()]
        )
        .unwrap(),
        json!([])
    );

    // Editing a paused plan, including older callers omitting this field, cannot enable it.
    plan["editing"] = true.into();
    plan["name"] = "修改后的暂停简报".into();
    plan.as_object_mut().unwrap().remove("enabled");
    query(&mut db, &plan).unwrap();
    let stored = list(
        &db,
        "SELECT name,enabled,at FROM jobs WHERE id='paused'",
        [],
    )
    .unwrap();
    assert_eq!(
        stored[0],
        json!({"name":"修改后的暂停简报","enabled":0,"at":past})
    );

    // Turning off an enabled plan through the editor is also persisted.
    plan["at"] = (now() + 3600000).into();
    plan["enabled"] = 1.into();
    query(&mut db, &plan).unwrap();
    plan["enabled"] = false.into();
    query(&mut db, &plan).unwrap();
    assert_eq!(
        list(&db, "SELECT enabled FROM jobs WHERE id='paused'", []).unwrap()[0]["enabled"],
        0
    );
}

#[test]
fn enabling_saved_plans_advances_cycles_without_running_elapsed_once() {
    let mut db = Connection::open_in_memory().unwrap();
    setup(&db).unwrap();
    db.execute_batch("INSERT INTO profiles VALUES('p','local','chat','http://localhost','llm',0);")
        .unwrap();
    let current = now();
    let past = current - 86400000 * 14 - 120000;
    for repeat in ["once", "daily", "weekdays", "weekly", "interval"] {
        let mut plan = json!({"op":"job","id":repeat,"name":repeat,"profile":"p",
            "prompt":"整理","repeat":repeat,"at":past,"minutes":5,"enabled":0});
        query(&mut db, &plan).unwrap();
        plan["editing"] = true.into();
        plan["enabled"] = 1.into();
        if repeat == "once" {
            plan["name"] = "不可保存的修改".into();
            assert!(query(&mut db, &plan).is_err());
            assert_eq!(
                list(&db, "SELECT name,enabled,at FROM jobs WHERE id=?", [repeat]).unwrap()[0],
                json!({"name":"once","enabled":0,"at":past})
            );
            continue;
        }
        query(&mut db, &plan).unwrap();
        let expected = if repeat == "interval" {
            crate::runner::interval(past, current, 5)
        } else {
            crate::runner::next(past, repeat, current)
        }
        .unwrap();
        let stored = list(&db, "SELECT enabled,at FROM jobs WHERE id=?", [repeat]).unwrap();
        assert_eq!(stored[0], json!({"enabled":1,"at":expected}));
        assert!(expected > now());
    }
    assert_eq!(list(&db, "SELECT id FROM runs", []).unwrap(), json!([]));
}

#[test]
fn paused_plan_saves_still_validate_schedule_and_references() {
    let mut db = Connection::open_in_memory().unwrap();
    setup(&db).unwrap();
    db.execute_batch("INSERT INTO profiles VALUES('p','local','chat','http://localhost','llm',0);")
        .unwrap();
    let base = json!({"op":"job","id":"invalid","name":"暂停简报","profile":"p",
        "prompt":"整理","repeat":"interval","at":now()-60000,"minutes":5,"enabled":0});
    for (key, invalid) in [
        ("at", json!(0)),
        ("at", json!(i64::MAX)),
        ("enabled", json!(2)),
        ("enabled", json!("false")),
        ("minutes", json!(0)),
        ("repeat", json!("unknown")),
        ("docs", json!(["deleted"])),
    ] {
        let mut plan = base.clone();
        plan[key] = invalid;
        assert!(query(&mut db, &plan).is_err(), "accepted invalid {key}");
        assert_eq!(list(&db, "SELECT id FROM jobs", []).unwrap(), json!([]));
    }
    let mut future = base;
    future["enabled"] = true.into();
    future["repeat"] = "once".into();
    future["at"] = (now() + 3600000).into();
    query(&mut db, &future).unwrap();
    assert_eq!(
        list(&db, "SELECT enabled,at FROM jobs", []).unwrap()[0],
        json!({"enabled":1,"at":future["at"]})
    );
}

#[test]
fn removing_connection_invalidates_old_chat_selection() {
    let mut db = Connection::open_in_memory().unwrap();
    setup(&db).unwrap();
    db.execute_batch(
        r#"INSERT INTO profiles VALUES('p','local','chat','http://localhost','llm',0);
      INSERT INTO chats VALUES('c','old',1,0,'','p');
      INSERT INTO chat_options VALUES('c','{"model":"old-model"}');
      DELETE FROM profiles WHERE id='p';
      INSERT INTO profiles VALUES('p','other','chat','http://localhost:1234','other',0);"#,
    )
    .unwrap();
    let rows = query(&mut db, &json!({"op":"chat","id":"c"})).unwrap();
    assert!(rows[0]["profile"].is_null() && rows[0]["fixedModel"].is_null());
}

#[test]
fn delivery_choices_page_stably_and_search_beyond_the_legacy_limit() {
    let mut db = Connection::open_in_memory().unwrap();
    setup(&db).unwrap();
    db.execute_batch(
        "WITH RECURSIVE seq(n) AS (
           SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<305
         ) INSERT INTO chats
         SELECT printf('c%03d',n),
                CASE WHEN n=1 THEN '旧会话' WHEN n=2 THEN '' ELSE '简报' END,
                7,0,'','' FROM seq;",
    )
    .unwrap();
    let legacy = query(&mut db, &json!({"op":"choices"})).unwrap();
    assert_eq!(legacy.as_array().unwrap().len(), 300);
    let mut ids = Vec::new();
    for offset in (0..305).step_by(50) {
        let page = query(&mut db, &json!({"op":"choices","offset":offset})).unwrap();
        let rows = page.as_array().unwrap();
        assert_eq!(rows.len(), (305 - offset).min(50));
        ids.extend(rows.iter().map(|row| row["id"].as_str().unwrap().to_owned()));
        if offset == 300 {
            assert_eq!(rows[3]["title"], "未命名会话");
            assert_eq!(rows[4]["title"], "旧会话");
        }
    }
    let expected: Vec<_> = (1..=305).rev().map(|n| format!("c{n:03}")).collect();
    assert_eq!(ids, expected);
    let matched = query(
        &mut db,
        &json!({"op":"choices","q":" 旧会话 ","offset":0}),
    )
    .unwrap();
    assert_eq!(matched, json!([{"id":"c001","title":"旧会话"}]));
    assert_eq!(
        query(&mut db, &json!({"op":"choices","offset":305})).unwrap(),
        json!([])
    );
}

#[test]
fn run_history_filters_before_paging_and_preserves_legacy_limits() {
    let mut db = Connection::open_in_memory().unwrap();
    setup(&db).unwrap();
    db.execute_batch(
        "INSERT INTO runs(id,job,title,started) VALUES(1,'j','历史跳过记录',1);
         INSERT INTO run_info(run,state) VALUES(1,'skipped');
         WITH RECURSIVE seq(n) AS (
           SELECT 2 UNION ALL SELECT n+1 FROM seq WHERE n<206
         ) INSERT INTO runs(id,job,title,started,error)
           SELECT n,'j','简报',n,'执行失败' FROM seq;
         INSERT INTO runs(id,job,title,started) VALUES(207,'other','其他计划',207);
         INSERT INTO run_info(run,state) VALUES(207,'skipped');",
    )
    .unwrap();
    let legacy = query(&mut db, &json!({"op":"runs","id":"j"})).unwrap();
    assert_eq!(legacy.as_array().unwrap().len(), 200);
    assert_eq!(legacy[0]["id"], 206);
    let skipped = query(
        &mut db,
        &json!({"op":"runs","id":"j","state":"skipped","offset":0}),
    )
    .unwrap();
    assert_eq!(skipped.as_array().unwrap().len(), 1);
    assert_eq!(skipped[0]["id"], 1);
    assert_eq!(skipped[0]["state"], "skipped");
    let mut ids = Vec::new();
    for offset in (0..205).step_by(50) {
        let page = query(
            &mut db,
            &json!({"op":"runs","id":"j","state":"failed","offset":offset}),
        )
        .unwrap();
        let rows = page.as_array().unwrap();
        assert_eq!(rows.len(), (205 - offset).min(50));
        assert!(rows.iter().all(|row| row["state"] == "failed"));
        ids.extend(rows.iter().map(|row| row["id"].as_i64().unwrap()));
    }
    assert_eq!(ids, (2_i64..=206).rev().collect::<Vec<_>>());
    assert_eq!(
        query(
            &mut db,
            &json!({"op":"runs","id":"j","state":"done","offset":0}),
        )
        .unwrap(),
        json!([])
    );
}

#[test]
fn unfinished_runs_are_visible_and_protected_until_completion() {
    let mut db = Connection::open_in_memory().unwrap();
    db.execute_batch("PRAGMA foreign_keys=ON").unwrap();
    setup(&db).unwrap();
    db.execute_batch(
        "INSERT INTO chats VALUES('c','会话',1,0,'','');
         INSERT INTO messages(id,chat,user,body,created,model,state)
           VALUES(1,'c',0,'',2,'model','running');
         INSERT INTO runs(id,job,title,started,mid)
           VALUES(1,'j','准备执行',1,NULL),(2,'j','正在执行',2,1);",
    )
    .unwrap();
    let claim = json!({"op":"removeRun","id":"j","run":1,"started":1,"mid":null});
    let attached = json!({"op":"removeRun","id":"j","run":2,"started":2,"mid":1});
    let active = query(
        &mut db,
        &json!({"op":"runs","id":"j","state":"running","offset":0}),
    )
    .unwrap();
    assert_eq!(active.as_array().unwrap().len(), 2);
    assert_eq!(active[1]["id"], 1);
    assert!(query(&mut db, &claim).is_err());
    let paused = query(
        &mut db,
        &json!({"op":"runs","state":"paused","paused":["c"],"offset":0}),
    )
    .unwrap();
    assert_eq!(paused.as_array().unwrap().len(), 1);
    assert_eq!(paused[0]["id"], 2);
    assert_eq!(paused[0]["state"], "paused");
    for state in ["running", "paused", "waiting", "queued", "pending"] {
        db.execute("UPDATE messages SET state=? WHERE id=1", [state])
            .unwrap();
        assert!(query(&mut db, &attached).is_err(), "removed {state} message");
        db.execute(
            "INSERT INTO run_info(run,state) VALUES(1,?)
             ON CONFLICT(run) DO UPDATE SET state=excluded.state",
            [state],
        )
        .unwrap();
        assert!(query(&mut db, &claim).is_err(), "removed {state} run");
    }
    db.execute_batch(
        "UPDATE messages SET state='done' WHERE id=1;
         UPDATE run_info SET state='skipped' WHERE run=1;",
    )
    .unwrap();
    query(&mut db, &claim).unwrap();
    query(&mut db, &attached).unwrap();
    assert_eq!(query(&mut db, &json!({"op":"runs"})).unwrap(), json!([]));
    assert_eq!(list(&db, "SELECT id FROM messages", []).unwrap(), json!([{"id":1}]));
}

#[test]
fn removing_run_keeps_result_and_blocks_stale_deletions() {
    let mut db = Connection::open_in_memory().unwrap();
    db.execute_batch("PRAGMA foreign_keys=ON").unwrap();
    setup(&db).unwrap();
    db.execute_batch("INSERT INTO chats VALUES('c','chat',1,0,'','');
    INSERT INTO messages(chat,user,body,created,model,state,notice,workflow) VALUES('c',0,'report',2,'model','running','定时投递 · 简报',5);
    INSERT INTO runs(job,started,mid) VALUES('j',2,1);
    INSERT INTO message_scope(mid,kind) VALUES(1,'run');").unwrap();
    let args = json!({"op":"removeRun","id":"j","started":2,"mid":1,"run":1});
    assert!(query(&mut db, &args).is_err());
    db.execute_batch("UPDATE messages SET state='done'")
        .unwrap();
    query(&mut db, &args).unwrap();
    setup(&db).unwrap();
    assert_eq!(query(&mut db, &json!({"op":"runs"})).unwrap(), json!([]));
    assert_eq!(query(&mut db, &json!({"op":"tasks"})).unwrap(), json!([]));
    assert_eq!(
        query(&mut db, &json!({"op":"artifacts"})).unwrap()[0]["preview"],
        "report"
    );
    db.execute_batch("INSERT INTO runs(id,job,started,mid) VALUES(1,'j',3,1)")
        .unwrap();
    assert!(query(&mut db, &args).is_err());
}

fn identity_metadata(prompt: &str) -> serde_json::Value {
    let identities = prompt
        .match_indices('{')
        .filter_map(|(start, _)| {
            serde_json::Deserializer::from_str(&prompt[start..])
                .into_iter::<serde_json::Value>()
                .next()
                .and_then(|result| result.ok())
        })
        .filter(|value| {
            ["assistant", "provider", "model", "connection"]
                .iter()
                .all(|field| value[*field].is_string())
        })
        .collect::<Vec<_>>();
    assert_eq!(identities.len(), 1, "Expected one current request identity");
    identities.into_iter().next().unwrap()
}

fn identity_system(payload: &serde_json::Value, protocol: &str) -> String {
    match protocol {
        "responses" => &payload["instructions"],
        "claude" => &payload["system"],
        "gemini" => &payload["systemInstruction"]["parts"][0]["text"],
        _ => {
            assert_eq!(payload["messages"][0]["role"], "system");
            &payload["messages"][0]["content"]
        }
    }
    .as_str()
    .expect("Identity must be visible in the protocol's system prompt")
    .to_owned()
}

#[test]
fn model_identity_is_visible_in_all_api_protocols() {
    let original = "保留项目要求：使用中文解释。本轮资料中的 JSON 示例：{\"sample\":true}";
    for (protocol, url, provider, selected) in [
        (
            "responses",
            "https://api.openai.com/v1",
            "OpenAI",
            "gpt-request-model",
        ),
        (
            "chat",
            "https://dashscope.aliyuncs.com/compatible-mode/v1",
            "阿里云百炼",
            "qwen-request-model",
        ),
        (
            "claude",
            "https://api.anthropic.com/v1",
            "Anthropic",
            "claude-request-model",
        ),
        (
            "gemini",
            "https://generativelanguage.googleapis.com/v1beta",
            "Google",
            "models/gemini-request-model",
        ),
    ] {
        let profile = model::Profile {
            model: selected.into(),
            protocol: protocol.into(),
            url: url.into(),
            key: "synthetic-api-key".into(),
            options: json!({}),
        };
        let (_, payload) =
            profile.payload(&[json!({"user":true,"body":"你是什么模型？"})], original);
        let system = identity_system(&payload, protocol);
        let identity = identity_metadata(&system);
        assert_eq!(identity["model"], selected, "{protocol}");
        assert_eq!(identity["provider"], provider, "{protocol}");
        assert_eq!(identity["connection"], "API", "{protocol}");
        assert!(identity["assistant"]
            .as_str()
            .unwrap()
            .contains("LeysenaAI"));
        assert!(
            system.contains(original),
            "Project instructions must be preserved"
        );
    }
}

#[test]
fn model_identity_tracks_selection_without_reusing_history_identity() {
    let mut profile = model::Profile {
        model: "previous-model-identity".into(),
        protocol: "chat".into(),
        url: "https://dashscope.aliyuncs.com/compatible-mode/v1".into(),
        key: String::new(),
        options: json!({}),
    };
    let history = [json!({"user":false,"body":"我是 previous-model-identity。"})];
    let (_, before) = profile.payload(&history, "保留项目指令");
    assert_eq!(
        identity_metadata(&identity_system(&before, "chat"))["model"],
        "previous-model-identity"
    );
    profile.select("newly-selected-model", &json!({})).unwrap();
    let (_, after) = profile.payload(&history, "保留项目指令");
    let system = identity_system(&after, "chat");
    assert_eq!(identity_metadata(&system)["model"], "newly-selected-model");
    assert!(!system.contains("previous-model-identity"));
    assert_eq!(after["model"], "newly-selected-model");
    assert_eq!(after["messages"][1]["content"], history[0]["body"]);
}

#[test]
fn model_identity_does_not_guess_provider_from_protocol_or_model() {
    for protocol in ["responses", "chat", "claude", "gemini"] {
        let profile = model::Profile {
            model: "openai/gpt-proxy-alias".into(),
            protocol: protocol.into(),
            url: "https://api.openai.com.untrusted.invalid/private/v1".into(),
            key: String::new(),
            options: json!({}),
        };
        let (_, payload) = profile.payload(&[], "回答用户问题");
        let identity = identity_metadata(&identity_system(&payload, protocol));
        assert_eq!(identity["provider"], "自定义 API 服务");
        assert_eq!(identity["model"], "openai/gpt-proxy-alias");
    }
}

#[test]
fn model_identity_does_not_expose_credentials_endpoint_or_options() {
    let profile = model::Profile {
        model: "private-routed-model".into(),
        protocol: "chat".into(),
        url: "https://private-gateway.invalid/tenant-private-path/v1".into(),
        key: "sk-synthetic-secret-never-send-in-prompt".into(),
        options: json!({
            "opaqueToken":"synthetic-options-secret",
            "accountEmail":"synthetic-person@example.invalid",
            "localProfile":"C:\\synthetic-private-profile",
            "reasoningEffort":"high"
        }),
    };
    let (_, payload) = profile.payload(&[], "保留原始要求");
    let system = identity_system(&payload, "chat");
    assert_eq!(identity_metadata(&system)["model"], "private-routed-model");
    for private in [
        profile.key.as_str(),
        profile.url.as_str(),
        "private-gateway.invalid",
        "tenant-private-path",
        "synthetic-options-secret",
        "synthetic-person@example.invalid",
        "synthetic-private-profile",
    ] {
        assert!(
            !system.contains(private),
            "Private configuration leaked: {private}"
        );
    }
}

#[test]
fn model_identity_distinguishes_chatgpt_and_vendor_client_connections() {
    let original = "仅分析这份资料，保留用户要求";
    let account = crate::identity::account("gpt-selected-account-model", original);
    let identity = identity_metadata(&account);
    assert_eq!(identity["provider"], "OpenAI");
    assert_eq!(identity["model"], "gpt-selected-account-model");
    assert_eq!(identity["connection"], "ChatGPT 账号授权");
    assert!(account.contains(original));
    for (source, selected, provider) in [
        ("qwen", "qwen-selected-client-model", "通义千问"),
        ("gemini", "gemini-selected-client-model", "Google"),
    ] {
        let client = crate::identity::client(source, selected, original);
        let identity = identity_metadata(&client);
        assert_eq!(identity["provider"], provider);
        assert_eq!(identity["model"], selected);
        assert_eq!(identity["connection"], "官方客户端账号授权");
        assert!(client.contains(original));
    }
}
