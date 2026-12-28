//! Exercise the real stdio client against the smoke-only Codex stand-in.
use super::{chat, scope, Member, Reply, Result, Session};
use serde_json::json;
use std::{fs, path::PathBuf};

const EMAIL: &str = "test@example.invalid";

struct Profile {
    _root: tempfile::TempDir,
    home: PathBuf,
}

impl Profile {
    fn new(scenario: &str) -> Self {
        let root = tempfile::Builder::new()
            .prefix("leysena-smoke-")
            .tempdir()
            .unwrap();
        let db = root.path().join("workspace.sqlite3");
        let home = scope(&db, &crate::store::id()).unwrap().unwrap();
        fs::write(home.join("mock-session"), "mock").unwrap();
        fs::write(home.join("mock-recovery"), scenario).unwrap();
        Self { _root: root, home }
    }

    async fn send(&self, expected: &str, task: &str) -> Result<()> {
        self.step(expected, task, None).await
    }

    async fn step(
        &self,
        expected: &str,
        task: &str,
        slot: Option<&mut Option<Session>>,
    ) -> Result<()> {
        let prompt = format!("登录草稿 {task}");
        let mut reply = Reply::default();
        let mut deltas = String::new();
        let result = chat(
            slot,
            Member {
                home: Some(&self.home),
                expected,
                model: "default-model",
                options: &json!({}),
            },
            false,
            &[json!({"user":true, "body":prompt})],
            "",
            &mut reply,
            |delta| deltas.push_str(delta),
        )
        .await;
        assert_eq!(reply.body, deltas);
        if let Err(error) = &result {
            assert!(deltas.is_empty());
            assert!(!error.is_empty());
            for private in ["mock-secret", ".invalid", "access_token"] {
                assert!(!error.contains(private), "raw Codex error leaked");
            }
        } else {
            assert_eq!(reply.body, format!("用户：{prompt}"));
            assert_eq!(reply.body.matches("登录草稿").count(), 1);
        }
        result
    }

    fn assert_calls(&self, reads: usize, threads: usize, turns: usize) {
        let log = fs::read_to_string(self.home.join("mock-methods")).unwrap();
        let counts = ["account/read", "thread/start", "turn/start"]
            .map(|method| log.lines().filter(|&line| line == method).count());
        assert_eq!(counts, [reads, threads, turns], "{log}");
    }
}

#[tokio::test]
async fn cancelled_account_rpc_releases_only_its_private_working_directory() {
    use tokio::time::{sleep, timeout, Duration};
    let profile = Profile::new("hang");
    let mut session = Session::open(Some(&profile.home)).await.unwrap();
    let cwd = session._process.cwd().to_owned();
    assert!(cwd.is_dir());
    assert!(timeout(Duration::from_millis(100), async move {
        session
            .request("account/read", json!({"refreshToken":false}))
            .await
    })
    .await
    .is_err());
    timeout(Duration::from_secs(5), async {
        while cwd.exists() {
            sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("cancelled client did not release its directory");
    assert!(profile.home.join("mock-session").is_file());
}

#[tokio::test]
async fn turn_events_preserve_the_answer_once_without_replaying_a_turn() {
    for mode in [
        "events-early",
        "events-completed-only",
        "events-snapshot",
        "events-commentary",
        "events-other-turn",
        "events-duplicate",
        "events-retry",
        "events-late-phase",
    ] {
        let profile = Profile::new(mode);
        profile
            .send(EMAIL, mode)
            .await
            .unwrap_or_else(|e| panic!("{mode}: {e}"));
        profile.assert_calls(1, 1, 1);
    }
}

#[tokio::test]
async fn login_completion_can_arrive_before_the_confirmation() {
    let profile = Profile::new("login-early");
    fs::remove_file(profile.home.join("mock-session")).unwrap();
    let (mut session, user) = Session::connect(Some(&profile.home), None).await.unwrap();
    assert!(user.is_null());
    let start = session
        .request("account/login/start", json!({"type":"chatgpt"}))
        .await
        .unwrap();
    let event = tokio::time::timeout(std::time::Duration::from_secs(2), session.read())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(event["method"], "account/login/completed");
    assert_eq!(event["params"]["loginId"], start["loginId"]);
    assert_eq!(event["params"]["success"], true);
    Session::member(Some(&profile.home), Some(session))
        .await
        .unwrap();
    profile.assert_calls(2, 0, 0);
}

#[tokio::test]
async fn final_turn_error_does_not_wait_for_a_missing_completion() {
    let profile = Profile::new("events-final-error");
    let error = tokio::time::timeout(
        std::time::Duration::from_secs(5),
        profile.send(EMAIL, "限额"),
    )
    .await
    .expect("waited after a terminal error")
    .unwrap_err();
    assert!(error.contains("会员额度"));
    profile.assert_calls(1, 1, 1);
}

#[tokio::test]
async fn transient_account_failure_recovers_before_starting_a_single_turn() {
    let profile = Profile::new("transient");
    profile.send(EMAIL, "project").await.unwrap();
    profile.assert_calls(2, 1, 1);
}

#[tokio::test]
async fn persistent_network_failure_stops_after_three_account_reads() {
    let profile = Profile::new("offline");
    profile.send(EMAIL, "offline").await.unwrap_err();
    profile.assert_calls(3, 0, 0);
}

#[tokio::test]
async fn routing_failure_recovers_and_new_steps_reuse_only_the_transport() {
    let profile = Profile::new("routing");
    let mut slot = None;
    profile.step(EMAIL, "one", Some(&mut slot)).await.unwrap();
    let pid = slot.as_ref().unwrap()._process.id().unwrap();
    profile.step(EMAIL, "two", Some(&mut slot)).await.unwrap();
    assert_eq!(slot.as_ref().unwrap()._process.id(), Some(pid));
    profile.assert_calls(3, 2, 2);
    let calls = fs::read_to_string(profile.home.join("mock-methods")).unwrap();
    assert_eq!(
        calls
            .lines()
            .filter(|&line| line == "thread/unsubscribe")
            .count(),
        2
    );
    // A different login in this profile must invalidate the warm process.
    super::login_changed(Some(&profile.home));
    profile.step(EMAIL, "three", Some(&mut slot)).await.unwrap();
    assert_ne!(slot.as_ref().unwrap()._process.id(), Some(pid));
    profile.assert_calls(4, 3, 3);
}

#[tokio::test]
async fn cached_session_still_checks_the_account_before_each_step() {
    let profile = Profile::new("warm");
    let mut slot = None;
    profile.step(EMAIL, "one", Some(&mut slot)).await.unwrap();
    fs::remove_file(profile.home.join("mock-session")).unwrap();
    profile
        .step(EMAIL, "two", Some(&mut slot))
        .await
        .unwrap_err();
    assert!(slot.is_none());
    profile.assert_calls(2, 1, 1);
}

#[tokio::test]
async fn unauthorized_account_is_not_retried() {
    let profile = Profile::new("unauthorized");
    profile.send(EMAIL, "expired").await.unwrap_err();
    profile.assert_calls(1, 0, 0);
}

#[tokio::test]
async fn account_mismatch_blocks_the_turn_even_after_recovery() {
    let profile = Profile::new("transient");
    profile
        .send("other@example.invalid", "mismatch")
        .await
        .unwrap_err();
    profile.assert_calls(2, 0, 0);
}

#[tokio::test]
async fn network_error_starting_a_turn_never_resends_the_request() {
    let profile = Profile::new("turn-failed");
    profile.send(EMAIL, "turn").await.unwrap_err();
    profile.assert_calls(1, 1, 1);
}

#[tokio::test]
async fn unresponsive_startup_stages_are_bounded_and_never_replayed() {
    async fn check(stage: &str, message: &str, threads: usize, turns: usize) {
        let profile = Profile::new(&format!("hang-{stage}"));
        let mut slot = None;
        let error = tokio::time::timeout(
            std::time::Duration::from_secs(8),
            profile.step(EMAIL, "pending", Some(&mut slot)),
        )
        .await
        .expect("startup must fail before the generation deadline")
        .unwrap_err();
        assert!(error.contains(message), "{stage}: {error}");
        assert!(slot.is_none());
        profile.assert_calls(1, threads, turns);
        let log = fs::read_to_string(profile.home.join("mock-methods")).unwrap();
        assert_eq!(log.lines().filter(|&m| m == stage).count(), 1);
    }
    tokio::join!(
        check("model/list", "模型列表超时", 0, 0),
        check("thread/start", "会话超时", 1, 0),
        check("turn/start", "未自动重发", 1, 1),
    );
}

#[tokio::test]
async fn concurrent_children_sharing_one_profile_recover_without_mixing_replies() {
    let profile = Profile::new("transient");
    let (first, second, third) = tokio::join!(
        profile.send(EMAIL, "child-a"),
        profile.send(EMAIL, "child-b"),
        profile.send(EMAIL, "child-c"),
    );
    first.unwrap();
    second.unwrap();
    third.unwrap();
    profile.assert_calls(4, 3, 3);
}

#[tokio::test]
async fn dropping_an_inflight_check_never_submits_a_turn() {
    let profile = Profile::new("hang");
    let mut slot = None;
    {
        let request = profile.step(EMAIL, "cancel", Some(&mut slot));
        tokio::pin!(request);
        let started = async {
            while !fs::read_to_string(profile.home.join("mock-methods"))
                .unwrap_or_default()
                .contains("account/read")
            {
                tokio::time::sleep(std::time::Duration::from_millis(10)).await;
            }
        };
        tokio::select! {
            result = &mut request => panic!("unexpected result {result:?}"),
            check = tokio::time::timeout(std::time::Duration::from_secs(5), started) => check.unwrap(),
        }
    }
    assert!(slot.is_none());
    profile.assert_calls(1, 0, 0);
}
