use crate::{import, model, store::*};
use rusqlite::Connection;
use serde_json::json;
use std::{
    io::{Read, Write},
    time::Instant,
};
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
