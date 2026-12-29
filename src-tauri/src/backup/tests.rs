use super::*;
use std::io::Read;
fn fixture() -> (tempfile::TempDir, Workspaces, PathBuf) {
    let tmp = tempfile::tempdir().unwrap();
    let base = tmp.path().join("app");
    fs::create_dir(&base).unwrap();
    let (state, path) = Workspaces::load(base).unwrap();
    let db = store::connect(&path).unwrap();
    store::setup(&db).unwrap();
    db.execute_batch(
        r#"
       INSERT INTO profiles VALUES('a','local','chat','http://localhost:1234/v1','model',1);
       INSERT INTO profile_options VALUES('a','{"envKey":true,"family":"sample"}');
       INSERT INTO chats(id,title,profile) VALUES('chat','会话一','a');
       INSERT INTO messages(id,chat,user,body,state) VALUES(1,'chat',0,'合成消息','done');
       INSERT INTO extras(mid,profile) VALUES(1,'a');
       INSERT INTO archive VALUES(1,'file.bin',X'0001FF');
       INSERT INTO agent_runs VALUES(1,'','x','web','fullAccess');
       INSERT INTO folders(id,kind) VALUES('folder','project');
       INSERT INTO projects(id,root) VALUES('folder','/untrusted');
       INSERT INTO jobs(id,name,enabled) VALUES('j','example',1);
       INSERT INTO prefs VALUES('approval','"fullAccess"');
       INSERT INTO prefs VALUES('proxy','{"mode":"custom"}');
       INSERT INTO library VALUES('library','title','old',55);
    "#,
    )
    .unwrap();
    let web = crate::web_tasks::root(&db, "chat", "", "a", true).unwrap();
    fs::write(web.join("示例.html"), b"demo").unwrap();
    let credentials = state.base.join("MemberProfiles");
    fs::create_dir(&credentials).unwrap();
    fs::write(credentials.join("auth.json"), b"never-export-this").unwrap();
    (tmp, state, path)
}

#[test]
fn missing_selected_copy_can_only_return_with_explicit_consent() {
    let (_temp, state, original) = fixture();
    let id = store::id();
    let index = state.base.join(STATE);
    let entries = vec![id.clone(), ORIGINAL.to_owned()];
    fs::write(&index, serde_json::to_vec(&entries).unwrap()).unwrap();
    let copy = state.base.join(format!("workspace-{id}"));
    assert!(Workspaces::load(state.base.clone()).is_err());
    assert!(!copy.exists());
    fs::create_dir(&copy).unwrap();
    let absent = copy.join("workspace.sqlite3");
    assert!(Workspaces::load(state.base.clone()).is_err());
    assert!(!absent.exists());
    fs::write(&absent, b"truncated").unwrap();
    assert!(Workspaces::load(state.base.clone()).is_err());
    let failure = StartupFailure::new(state.base.clone(), tempfile::tempfile().unwrap());
    assert!(failure.can_return());
    assert!(failure.return_to_original(false).is_err());
    assert_eq!(read_index(&state.base).unwrap(), entries);
    failure.return_to_original(true).unwrap();
    assert_eq!(Workspaces::load(state.base.clone()).unwrap().1, original);
    assert_eq!(
        read_index(&state.base).unwrap(),
        vec![ORIGINAL.to_owned(), id]
    );
    assert_eq!(fs::read(&absent).unwrap(), b"truncated");
    assert!(!failure.can_return());
    assert!(failure.return_to_original(true).is_err());
    let body: String = store::connect(&original)
        .unwrap()
        .query_row("SELECT body FROM messages WHERE id=1", [], |r| r.get(0))
        .unwrap();
    assert_eq!(body, "合成消息");
}

#[test]
fn cannot_replace_a_missing_or_damaged_original_or_corrupt_index() {
    let tmp = tempfile::tempdir().unwrap();
    let base = tmp.path();
    let index = base.join(STATE);
    let entries = vec![store::id(), ORIGINAL.to_owned()];
    fs::write(&index, serde_json::to_vec(&entries).unwrap()).unwrap();
    let original = base.join("workspace.sqlite3");
    let failure = StartupFailure::new(base.to_owned(), tempfile::tempfile().unwrap());
    assert!(!failure.can_return());
    assert!(failure.return_to_original(true).is_err());
    assert!(!original.exists());
    fs::write(&original, b"damaged").unwrap();
    assert!(!failure.can_return());
    assert!(failure.return_to_original(true).is_err());
    assert_eq!(fs::read(&original).unwrap(), b"damaged");
    assert_eq!(read_index(base).unwrap(), entries);
    fs::write(&index, b"invalid index").unwrap();
    assert!(Workspaces::load(base.to_owned()).is_err());
    assert!(failure.return_to_original(true).is_err());
    assert_eq!(fs::read(&index).unwrap(), b"invalid index");
}

#[test]
fn restored_connections_cannot_reuse_machine_or_fallback_sign_in() {
    let (tmp, state, path) = fixture();
    let db = store::connect(&path).unwrap();
    let dedicated = store::id();
    let fallback = store::id();
    let shared = store::id();
    let email = "example@invalid.test";
    for id in [&dedicated, &fallback, &shared] {
        db.execute("INSERT INTO profiles VALUES(?,'Demo','responses','https://api.openai.com/v1','mock',1)",[id]).unwrap();
    }
    db.execute(
        "INSERT INTO profile_options VALUES(?,'{old-invalid')",
        [&shared],
    )
    .unwrap();
    let accounts = json!({
        (&dedicated):{"mode":"member","email":email,"isolated":true},
        (&fallback):{"mode":"fallback","email":email},
        (&shared):{"mode":"member","email":email},
        "invalid-id":{"mode":"member","isolated":true,"email":email}
    });
    store::save_pref(&db, "billing", &accounts).unwrap();
    let file = tmp.path().join("accounts.leysena");
    archive::save(&path, &file, &state.base).unwrap();
    state.restore(File::open(file).unwrap()).unwrap();
    let (_, restored) = Workspaces::load(state.base.clone()).unwrap();
    let copy = store::connect(&restored).unwrap();
    assert_eq!(store::pref(&db, "billing").unwrap(), accounts);
    assert_eq!(
        store::pref(&copy, "billing").unwrap(),
        json!({(&dedicated):accounts[&dedicated]})
    );
    assert!(!restored.with_file_name("MemberProfiles").exists());
    assert_eq!(
        copy.query_row(
            "SELECT COUNT(*) FROM profiles WHERE remember != 0",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
    assert_eq!(copy.query_row("SELECT COUNT(*) FROM profile_options WHERE json_extract(options,'$.envKey') IS NOT NULL",[],|r|r.get::<_,i64>(0)).unwrap(),0);
}

#[test]
fn completed_child_history_restores_without_allowing_new_children_on_closed_runs() {
    let (tmp, state, path) = fixture();
    let db = store::connect(&path).unwrap();
    db.execute_batch("
        INSERT INTO messages(id,chat,user,body,state) VALUES(2,'chat',0,'父任务','running');
        INSERT INTO agent_runs VALUES(2,'folder','temp','project','ask');
        INSERT INTO agent_children(id,mid,name,task,state,started) VALUES(5,2,'审阅','合成任务','running',10);
        UPDATE agent_children SET state='done',result='已完成审阅',finished=11 WHERE id=5;
        UPDATE messages SET state='done' WHERE id=2;
    ").unwrap();
    let file = tmp.path().join("child.leysena");
    archive::save(&path, &file, &state.base).unwrap();
    state.restore(File::open(&file).unwrap()).unwrap();
    let (_, restored) = Workspaces::load(state.base.clone()).unwrap();
    assert_ne!(restored, path);
    let copy = store::connect(&restored).unwrap();
    assert_eq!(
        copy.query_row(
            "SELECT result FROM agent_children WHERE id=5 AND state='done' AND mid=2",
            [],
            |r| r.get::<_, String>(0)
        )
        .unwrap(),
        "已完成审阅"
    );
    for conn in [&db, &copy] {
        let error=conn.execute("INSERT INTO agent_children(mid,name,task,state,started) VALUES(2,'审阅','错误','running',20)",[]).unwrap_err();
        assert!(error.to_string().contains("父任务已结束"));
    }
}
#[test]
fn round_trip_switch_and_rollback_without_credentials() {
    let (tmp, state, db_path) = fixture();
    let file = tmp.path().join("a.leysena");
    let db = store::connect(&db_path).unwrap();
    // Keep the source connection open with a live WAL.
    db.execute_batch("UPDATE library SET body='snapshot'")
        .unwrap();
    assert_eq!(
        archive::save(&db_path, &file, &state.base).unwrap()["files"],
        1
    );
    assert!(archive::save(&db_path, &file, &state.base).is_err());
    assert!(archive::save(&db_path, &state.base.join("bad.leysena"), &state.base).is_err());
    db.execute_batch("UPDATE library SET body='after'").unwrap();
    let result = state.restore(File::open(&file).unwrap()).unwrap();
    assert_eq!(result["chats"], 1);
    assert_eq!(state.status().unwrap()["pending"], true);
    let (new, new_path) = Workspaces::load(state.base.clone()).unwrap();
    assert_ne!(new_path, db_path);
    let copy = store::connect(&new_path).unwrap();
    let value = |db: &rusqlite::Connection| {
        db.query_row("SELECT body FROM library", [], |r| r.get::<_, String>(0))
            .unwrap()
    };
    assert_eq!(value(&db), "after");
    assert_eq!(value(&copy), "snapshot");
    assert!(!new_path.with_file_name("MemberProfiles").exists());
    assert!(store::pref(&copy, "approval").unwrap().is_null());
    assert!(store::pref(&copy, "proxy").unwrap().is_null());
    assert_eq!(
        copy.query_row("SELECT remember FROM profiles", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        0
    );
    assert_eq!(
        copy.query_row("SELECT root FROM projects", [], |r| r.get::<_, String>(0))
            .unwrap(),
        ""
    );
    assert_eq!(
        copy.query_row("SELECT enabled FROM jobs", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        0
    );
    assert_eq!(
        copy.query_row("SELECT data FROM archive", [], |r| r.get::<_, Vec<u8>>(0))
            .unwrap(),
        [0, 1, 255]
    );
    let web = crate::web_tasks::bound(&copy, 1).unwrap().unwrap();
    assert_eq!(fs::read(web.join("示例.html")).unwrap(), b"demo");
    assert!(new.activate("../", false).is_err());
    new.activate(ORIGINAL, false).unwrap();
    assert_eq!(Workspaces::load(state.base.clone()).unwrap().1, db_path);
    assert_eq!(value(&db), "after");
}

#[test]
fn truncated_or_modified_archives_never_publish_a_workspace() {
    use zip::{write::SimpleFileOptions, ZipArchive, ZipWriter};
    let (tmp, state, path) = fixture();
    let file = tmp.path().join("x.leysena");
    archive::save(&path, &file, &state.base).unwrap();
    let mut input = ZipArchive::new(File::open(&file).unwrap()).unwrap();
    let mut out = ZipWriter::new(tempfile::tempfile().unwrap());
    for i in 0..input.len() {
        let mut entry = input.by_index(i).unwrap();
        let name = entry.name().unwrap().into_owned();
        assert!(!name.contains("MemberProfiles"));
        let mut data = vec![];
        entry.read_to_end(&mut data).unwrap();
        if name == "rows/library.jsonl" {
            data = br#"["library","title","changed",55]
"#
            .to_vec();
        }
        out.start_file(name, SimpleFileOptions::default()).unwrap();
        out.write_all(&data).unwrap();
    }
    assert!(state.restore(out.finish().unwrap()).is_err());
    let mut malicious = ZipWriter::new(tempfile::tempfile().unwrap());
    malicious
        .start_file("WebExports/../../file", SimpleFileOptions::default())
        .unwrap();
    malicious.write_all(b"test").unwrap();
    assert!(state.restore(malicious.finish().unwrap()).is_err());
    assert!(state.restore(tempfile::tempfile().unwrap()).is_err());
    assert!(!state.base.join(STATE).exists());
    assert!(!state.base.join("file").exists());
    assert_eq!(
        state.status().unwrap()["items"].as_array().unwrap().len(),
        1
    );
}
