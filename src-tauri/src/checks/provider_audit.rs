//! Run with node tests/provider-audit.mjs. The proxy is a loopback fixture
//! server, not a forwarder. Nothing here loads saved connections or credentials.
use crate::{
    capabilities, media,
    model::{Profile, Reply},
    network,
    store::{self, text},
};
use reqwest::{Client, Proxy};
use serde_json::{json, Value};
use std::{path::Path, time::Duration};

// Validate persistence only. This database never has a runner, credentials,
// a keyring entry or a path on disk.
fn schedule_matrix() {
    let profiles: Value =
        serde_json::from_str(&std::env::var("LEYSENA_AUDIT_PROFILES").unwrap()).unwrap();
    let mut db = rusqlite::Connection::open_in_memory().unwrap();
    store::setup(&db).unwrap();
    store::save_pref(&db, "billing", &json!({"login-chatgpt":{"mode":"member"}})).unwrap();
    for profile in profiles.as_array().unwrap() {
        db.execute(
            "INSERT INTO profiles VALUES(?1,?1,?2,?3,'base',0)",
            rusqlite::params![
                text(profile, "id"),
                text(profile, "protocol"),
                text(profile, "url")
            ],
        )
        .unwrap();
    }
    let mut results = Vec::new();
    for profile in profiles.as_array().unwrap() {
        let main = text(profile, "id");
        let services = profiles.as_array().unwrap().iter().map(|p| text(p, "id"));
        for search in std::iter::once("").chain(services) {
            let job = format!("trial-{}", results.len());
            let input = json!({"op":"job","name":"fixture","id":job,"at":store::now()+3600000,
                "prompt":"test","repeat":"once","profile":main,"tool":if search.is_empty(){""}else{"search"},"service":search});
            let error = store::query(&mut db, &input).err();
            let saved: bool = db.query_row("SELECT EXISTS(SELECT 1 FROM jobs j JOIN bindings b ON b.job=j.id WHERE j.id=? AND j.profile=? AND b.service=?)",
                rusqlite::params![job,main,if search.is_empty(){main}else{search}], |r|r.get(0)).unwrap();
            assert_eq!(saved, error.is_none(), "{job}");
            results.push(json!({"id":main,"service":search,"error":error}));
        }
    }
    println!("LEY_PLANS {}", json!(results));
}

#[tokio::test]
#[ignore = "Requires the loopback fixtures started by node tests/provider-audit.mjs"]
async fn wire() {
    schedule_matrix();
    let port: u16 = std::env::var("LEYSENA_AUDIT_PORT")
        .unwrap()
        .parse()
        .unwrap();
    let cases: Value =
        serde_json::from_str(&std::env::var("LEYSENA_AUDIT_CASES").unwrap()).unwrap();
    let endpoint = format!("http://127.0.0.1:{port}");
    let input = json!({
        "user":true, "body":"审查本轮",
        "files":[{"name":"readme.txt","text":"file-marker"}],
    });
    let image = json!({"name":"sample.png","mediaType":"image/png","data":"iVBORw0KGgo="});
    for group in cases.as_array().unwrap() {
        let base = text(group, "url");
        let mut p = Profile {
            // Preserve the hostname for provider dispatch. Only the mock process
            // accepts these HTTP requests, including those with localhost names.
            url: base.replacen("https://", "http://", 1),
            protocol: text(group, "protocol").into(),
            model: text(group, "model").into(),
            key: if base.starts_with("http://localhost:") {
                String::new()
            } else {
                "synthetic".into()
            },
            options: json!({"requestStreamUsage":true}),
        };
        for case in group["cases"].as_array().unwrap() {
            let tag = text(case, "tag");
            let tool = text(case, "tool");
            p.model = case["model"]
                .as_str()
                .unwrap_or_else(|| text(group, "model"))
                .into();
            let client = Client::builder()
                .no_proxy()
                .proxy(Proxy::all(&endpoint).unwrap())
                .redirect(reqwest::redirect::Policy::none())
                .timeout(Duration::from_secs(5))
                .default_headers(
                    [(
                        reqwest::header::HeaderName::from_static("x-ley-probe"),
                        tag.parse().unwrap(),
                    )]
                    .into_iter()
                    .collect(),
                )
                .build()
                .unwrap();
            let mut message = input.clone();
            if case["query"].is_string() {
                message["searchQuery"] = case["query"].clone();
            }
            if let Some(n) = case["images"].as_u64() {
                message["images"] = json!(vec![&image; n as usize]);
            }
            let history = [
                json!({"user":true,"body":"earlier-marker"}),
                json!({"user":false,"body":"ack"}),
                message,
            ];
            let mut out = Reply::default();
            let mut streamed = String::new();
            let result = match tool {
                "validate-responses" => {
                    let (model, effort) = match text(group, "id") {
                        "qwen" => ("qwen-plus", "enabled"),
                        "grok" => ("fixture", "high"),
                        "deepseek" => ("deepseek-v4-pro", "high"),
                        _ => unreachable!(),
                    };
                    let mut original = Profile {
                        url: base.into(),
                        model: model.into(),
                        protocol: p.protocol.clone(),
                        key: String::new(),
                        options: json!({"reasoningEffort":effort}),
                    };
                    if text(group, "id") == "grok" {
                        original.options["_catalog"] = json!({"url":base,"model":model,"protocol":"chat",
                            "controls":{"levels":[effort],"declared":true}});
                    }
                    capabilities::validate(&original).unwrap();
                    let operation = if text(group, "id") == "deepseek" {
                        "search"
                    } else {
                        "compute"
                    };
                    media::tool_profile(&original, operation).and_then(|selected| {
                        assert_eq!(selected.protocol, "responses");
                        let (_, body) = selected.payload(&history, "test");
                        if operation == "search" {
                            assert_eq!(body["reasoning"]["effort"], "high");
                        } else {
                            assert!(
                                body["reasoning"].is_null()
                                    && body["reasoning_effort"].is_null()
                                    && body["enable_thinking"].is_null()
                            );
                        }
                        assert_eq!(original.options["reasoningEffort"], effort);
                        capabilities::validate(&selected)
                    })
                }
                "catalog" => network::catalog_entries(&p, &client).await.map(|entries| {
                    out.body = entries
                        .iter()
                        .map(|v| text(v, "id"))
                        .collect::<Vec<_>>()
                        .join(",");
                }),
                "text" => {
                    p.request(&client, &history, "system-marker", &mut out, |s| {
                        streamed.push_str(s)
                    })
                    .await
                }
                _ => {
                    media::request(
                        Path::new("."),
                        &p,
                        &client,
                        media::Request {
                            history: &history,
                            system: "system-marker",
                            tool,
                        },
                        &mut out,
                        |_| {},
                    )
                    .await
                }
            };
            let report = json!({"tag":tag,"error":result.err(),"body":out.body,"complete":out.action_complete(),
                "stream":streamed,"input":out.input,"output":out.output,"pictures":out.media.len(),"downloads":out.downloads.len()});
            println!("LEY_PROBE {report}");
        }
    }
}
