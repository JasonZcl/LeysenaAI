//! Read-only model catalogs for chat settings. Credentials remain native and all
//! API discovery uses the connection's stored endpoint and network configuration.
use crate::capabilities::catalog;
use crate::store::{err, text, Result};
use crate::{acp, capabilities, model, network, openrouter, signin, store, Workspace};
use serde_json::{json, Value as V};
use std::time::Duration;

pub async fn list(ws: &Workspace, id: &str, requested_model: &str) -> Result<V> {
    let (profile, client, member, ticket) = {
        let db = store::connect(&ws.path)?;
        let member = store::pref(&db, "billing")?[id]["mode"] == "member";
        let keys = ws.keys.lock().map_err(err)?;
        let profile = model::load(&db, &keys, id)?;
        let client = if member || profile.protocol == "acp" {
            ws.http.clone()
        } else {
            network::http(ws, &db, &profile.url)?
        };
        let ticket = if member || profile.protocol == "acp" {
            String::new()
        } else {
            catalog::begin(&db, id)?
        };
        (profile, client, member, ticket)
    };
    if member {
        let mut result = signin::model_choices(&ws.path, id).await?;
        result["manualModel"] = false.into();
        return Ok(result);
    }
    if profile.protocol == "acp" {
        let selected = if requested_model.is_empty() {
            &profile.model
        } else {
            requested_model
        };
        let models = tokio::time::timeout(
            Duration::from_secs(45),
            acp::model_choices(text(&profile.options, "access"), selected),
        )
        .await
        .map_err(|_| "读取客户端模型超时")??;
        return Ok(json!({"models":models,"manualModel":false,"refreshOnModelChange":true}));
    }
    let account = text(&profile.options, "access") == "openrouter";
    let catalog = tokio::time::timeout(Duration::from_secs(40), async {
        if profile.url == openrouter::BASE {
            let family = if account {
                text(&profile.options, "family")
            } else {
                "openrouter"
            };
            openrouter::model_entries(&client, &profile.key, family).await
        } else if profile.url == "https://api.openai.com/v1" && profile.key.is_empty() {
            Err("请先在模型中心配置 API 密钥".into())
        } else {
            network::catalog_entries(&profile, &client).await
        }
    })
    .await
    .unwrap_or_else(|_| Err("读取模型目录超时".into()));
    let refreshed = catalog.is_ok();
    let mut result = if account {
        let models: Vec<_> = catalog?
            .iter()
            .map(|entry| capabilities::describe(&profile, text(entry, "id"), entry))
            .collect();
        json!({"models":models,"manualModel":false})
    } else {
        api_choices(&profile, requested_model, catalog)
    };
    let db = store::connect(&ws.path)?;
    catalog::finish(&db, id, &ticket, &profile, &mut result, refreshed)?;
    Ok(result)
}

fn api_choices(profile: &model::Profile, requested: &str, catalog: Result<Vec<V>>) -> V {
    let (entries, failed) = match catalog {
        Ok(entries) => (entries, false),
        Err(_) => (vec![], true),
    };
    let mut models: Vec<V> = entries
        .iter()
        .filter(|entry| text_model(entry))
        .map(|entry| capabilities::describe(profile, text(entry, "id"), entry))
        .collect();
    let mut added = false;
    for id in [profile.model.as_str(), requested] {
        if model::valid_model(id) && !models.iter().any(|choice| text(choice, "model") == id) {
            let mut choice = capabilities::describe(profile, id, &V::Null);
            choice["source"] = if id == profile.model {
                "configured"
            } else {
                "manual"
            }
            .into();
            models.push(choice);
            added = true;
        }
    }
    let notice = if failed {
        "暂未读取到服务的模型目录。可使用已配置或手填的模型 ID；是否可用由服务商决定。"
    } else if added {
        "已配置或手填的模型不一定出现在服务目录中，是否可用由服务商决定。"
    } else {
        ""
    };
    json!({"models":models,"manualModel":true,"notice":notice})
}

// Public model discovery also serves image tools. Filter known non-chat models
// only here; missing modality metadata is not proof that a model cannot chat.
fn text_model(entry: &V) -> bool {
    entry["supportedGenerationMethods"]
        .as_array()
        .is_none_or(|methods| {
            methods.iter().any(|method| {
                matches!(
                    method.as_str(),
                    Some("generateContent" | "streamGenerateContent" | "generateMessage")
                )
            })
        })
        && entry["architecture"]["output_modalities"]
            .as_array()
            .is_none_or(|outputs| outputs.iter().any(|output| output == "text"))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn profile() -> model::Profile {
        model::Profile {
            model: "configured-model".into(),
            url: "https://custom.example/v1".into(),
            protocol: "chat".into(),
            key: "never-return-this-key".into(),
            options: json!({}),
        }
    }
    fn register(db: &rusqlite::Connection, id: &str, p: &model::Profile) {
        db.execute(
            "INSERT INTO profiles VALUES(?1,?1,?2,?3,?4,0)",
            [id, &p.protocol, &p.url, &p.model],
        )
        .unwrap();
    }
    fn refresh(db: &rusqlite::Connection, id: &str, p: &model::Profile, meta: V) -> V {
        let ticket = catalog::begin(db, id).unwrap();
        let mut result = api_choices(p, &p.model, Ok(vec![meta]));
        catalog::finish(db, id, &ticket, p, &mut result, true).unwrap();
        result
    }

    #[test]
    fn custom_effort_survives_restart_but_not_withdrawal_or_connection_change() {
        let workspace = tempfile::tempdir().unwrap();
        let path = workspace.path().join("test.db");
        let db = store::connect(&path).unwrap();
        store::setup(&db).unwrap();
        let mut p = profile();
        p.model = "gpt-6.3-astra".into();
        p.protocol = "responses".into();
        register(&db, "a", &p);
        register(&db, "b", &p);
        refresh(
            &db,
            "b",
            &p,
            json!({"id":p.model, "supported_reasoning_efforts":["max"]}),
        );
        let old = catalog::begin(&db, "a").unwrap();
        let mut result = refresh(
            &db,
            "a",
            &p,
            json!({
                "id":p.model, "supported_reasoning_efforts":["max","ultra"],
                "description":"do not persist", "supported_parameters":["reasoning","service_tier"]
            }),
        );
        assert_eq!(
            result["models"][0]["compatibility"]["supportedReasoningEfforts"][1]["reasoningEffort"],
            "ultra"
        );
        assert!(catalog::finish(&db, "a", &old, &p, &mut result, true).is_err());
        let saved: String = db
            .query_row(
                "SELECT controls FROM model_capabilities WHERE profile='a'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(!saved.contains("do not persist") && !saved.contains(&p.key));
        drop(db);
        let db = store::connect(&path).unwrap();
        store::setup(&db).unwrap();
        let selection = model::selection(&json!({"model":p.model,"reasoningEffort":"ultra","gatewayOptions":true,"serviceTier":"fast","_catalog":{"levels":["forged"]}})).unwrap();
        assert!(selection.get("_catalog").is_none());
        p.select("", &selection).unwrap();
        catalog::bind(&db, "b", &mut p).unwrap();
        assert!(capabilities::validate(&p).is_err());
        catalog::bind(&db, "a", &mut p).unwrap();
        capabilities::validate(&p).unwrap();
        let body = p.payload(&[], "").1;
        assert_eq!(body["reasoning"], json!({"effort":"ultra"}));
        assert_eq!(body["service_tier"], "fast");
        assert!(body.get("_catalog").is_none() && body.get("gatewayOptions").is_none());
        assert!(model::chat_selection(&p.model, &p.options)
            .unwrap()
            .get("_catalog")
            .is_none());
        p.options["gatewayOptions"] = false.into();
        assert!(capabilities::validate(&p).is_err());
        p.options["gatewayOptions"] = true.into();
        p.protocol = "chat".into();
        assert!(capabilities::validate(&p).is_err());
        p.protocol = "responses".into();
        let ticket = catalog::begin(&db, "a").unwrap();
        let mut offline = api_choices(&p, &p.model, Err("private".into()));
        catalog::finish(&db, "a", &ticket, &p, &mut offline, false).unwrap();
        assert_eq!(
            offline["models"][0]["compatibility"],
            result["models"][0]["compatibility"]
        );
        refresh(
            &db,
            "a",
            &p,
            json!({"id":p.model,"supported_reasoning_efforts":["high"]}),
        );
        catalog::bind(&db, "a", &mut p).unwrap();
        for effort in ["ultra", "max"] {
            p.options["reasoningEffort"] = effort.into();
            assert!(capabilities::validate(&p).is_err());
            assert!(p.payload(&[], "").1.get("reasoning").is_none());
        }
        p.options["reasoningEffort"] = "high".into();
        capabilities::validate(&p).unwrap();
        let pending = catalog::begin(&db, "a").unwrap();
        db.execute(
            "INSERT OR REPLACE INTO profile_options VALUES('a','{}')",
            [],
        )
        .unwrap();
        assert!(catalog::finish(&db, "a", &pending, &p, &mut result, true).is_err());
        catalog::bind(&db, "a", &mut p).unwrap();
        assert!(p.options.get("_catalog").is_none());
    }

    #[test]
    fn changing_the_scheduled_connection_drops_the_previous_gateway_choice() {
        let mut db = rusqlite::Connection::open_in_memory().unwrap();
        store::setup(&db).unwrap();
        let p = profile();
        register(&db, "a", &p);
        register(&db, "b", &p);
        db.execute("INSERT INTO chats(id,profile) VALUES('chat','a')", [])
            .unwrap();
        let options = json!({"model":p.model,"reasoningEffort":"ultra","gatewayOptions":true});
        db.execute(
            "INSERT INTO chat_options VALUES('chat',?)",
            [options.to_string()],
        )
        .unwrap();
        let mut job = json!({"op":"job","id":"job","name":"test","prompt":"test",
            "originChat":"chat","fixedModel":p.model,"at":store::now()+60000,"repeat":"daily","profile":"a"});
        for profile in ["a", "a", "b"] {
            job["profile"] = profile.into();
            store::query(&mut db, &job).unwrap();
            let saved: Option<String> = db
                .query_row(
                    "SELECT options FROM job_context WHERE job='job'",
                    [],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(saved, (profile == "a").then(|| options.to_string()));
            job["originChat"] = V::Null;
        }
    }

    #[test]
    fn reported_effort_reaches_the_native_request_field_for_each_protocol() {
        let db = rusqlite::Connection::open_in_memory().unwrap();
        store::setup(&db).unwrap();
        for (index, (url, protocol, field, expected)) in [
            (
                "https://custom.example/v1",
                "chat",
                "/reasoning_effort",
                "ultra",
            ),
            (
                "https://custom.example/v1",
                "responses",
                "/reasoning/effort",
                "ultra",
            ),
            (
                "https://api.openai.com/v1",
                "responses",
                "/reasoning/effort",
                "ultra",
            ),
            (
                "https://api.anthropic.com/v1",
                "claude",
                "/output_config/effort",
                "ultra",
            ),
            (
                "https://generativelanguage.googleapis.com/v1beta",
                "gemini",
                "/generationConfig/thinkingConfig/thinkingLevel",
                "ULTRA",
            ),
            (
                "https://openrouter.ai/api/v1",
                "chat",
                "/reasoning/effort",
                "ultra",
            ),
            (
                "https://api.deepseek.com",
                "chat",
                "/reasoning_effort",
                "ultra",
            ),
            (
                "https://api.siliconflow.cn/v1",
                "chat",
                "/reasoning_effort",
                "ultra",
            ),
            (
                "https://open.bigmodel.cn/api/paas/v4",
                "chat",
                "/reasoning_effort",
                "ultra",
            ),
            (
                "https://ark.cn-beijing.volces.com/api/v3",
                "chat",
                "/reasoning_effort",
                "ultra",
            ),
            (
                "https://api.moonshot.cn/v1",
                "chat",
                "/reasoning_effort",
                "ultra",
            ),
            (
                "https://api.x.ai/v1",
                "responses",
                "/reasoning/effort",
                "ultra",
            ),
            (
                "https://api.minimax.cn/v1",
                "chat",
                "/reasoning_effort",
                "ultra",
            ),
            (
                "https://api.mistral.ai/v1",
                "chat",
                "/reasoning_effort",
                "ultra",
            ),
            (
                "https://tokenhub.tencentmaas.com/v1",
                "chat",
                "/reasoning_effort",
                "ultra",
            ),
            (
                "https://dashscope.aliyuncs.com/compatible-mode/v1",
                "chat",
                "/reasoning_effort",
                "ultra",
            ),
        ]
        .iter()
        .copied()
        .enumerate()
        {
            let mut p = profile();
            p.model = "vendor/next.model".into();
            p.protocol = protocol.into();
            p.url = url.into();
            let id = index.to_string();
            register(&db, &id, &p);
            let mut metadata =
                json!({"id":p.model,"supportedReasoningEfforts":[{"reasoningEffort":"ultra"}]});
            if url.contains("dashscope") {
                metadata["supported_parameters"] = json!(["reasoning_effort"]);
            }
            let result = refresh(&db, &id, &p, metadata);
            let gateway = result["models"][0]["compatibility"].is_object();
            p.select(
                "",
                &json!({"gatewayOptions":gateway,"reasoningEffort":"ultra"}),
            )
            .unwrap();
            catalog::bind(&db, &id, &mut p).unwrap();
            capabilities::validate(&p).unwrap();
            let body = p.payload(&[], "").1;
            assert_eq!(
                body.pointer(field).and_then(V::as_str),
                Some(expected),
                "{url} {protocol}"
            );
            assert!(body.get("service_tier").is_none());
            p.select("unrelated", &V::Null).unwrap();
            assert!(p.payload(&[], "").1.pointer(field).is_none());
        }
    }
    #[test]
    fn unavailable_api_catalog_preserves_only_user_selected_model_ids() {
        let profile = profile();
        let result = api_choices(
            &profile,
            "manually-entered",
            Err("secret server body".into()),
        );
        assert_eq!(result["manualModel"], true);
        assert_eq!(result["models"].as_array().unwrap().len(), 2);
        assert_eq!(result["models"][0]["model"], "configured-model");
        assert_eq!(result["models"][1]["model"], "manually-entered");
        assert_eq!(result["models"][1]["source"], "manual");
        assert_eq!(result["models"][1]["supportedReasoningEfforts"], json!([]));
        assert_eq!(result["models"][1]["serviceTiers"], json!([]));
        assert!(!result.to_string().contains("never-return-this-key"));
        assert!(!result.to_string().contains("secret server body"));
        assert_eq!(
            api_choices(&profile, "bad id", Err("".into()))["models"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
    }
    #[test]
    fn custom_responses_model_keeps_optional_controls_when_discovery_is_unavailable() {
        let mut profile = profile();
        profile.protocol = "responses".into();
        profile.model = "gpt-6.3-astra".into();
        for result in [
            Err("private error".into()),
            Ok(vec![json!({"id":"gpt-6.3-astra","name":"GPT-6.3 Astra"})]),
        ] {
            let catalog = api_choices(&profile, &profile.model, result);
            let choice = &catalog["models"][0];
            assert_eq!(choice["model"], profile.model);
            assert_eq!(choice["supportedReasoningEfforts"], json!([]));
            assert_eq!(choice["compatibility"]["serviceTiers"][0]["id"], "fast");
            assert_eq!(choice["compatibility"]["effortSource"], "fallback");
            assert_eq!(
                choice["compatibility"]["supportedReasoningEfforts"][4]["reasoningEffort"],
                "max"
            );
            assert_eq!(
                choice["compatibility"]["supportedReasoningEfforts"]
                    .as_array()
                    .unwrap()
                    .len(),
                5
            );
            assert!(!catalog.to_string().contains("private error"));
        }
    }

    #[test]
    fn upgrade_repairs_only_speculative_ultra_in_chats_and_schedules() {
        let db = rusqlite::Connection::open_in_memory().unwrap();
        store::setup(&db).unwrap();
        let mut p = profile();
        p.protocol = "responses".into();
        p.model = "gpt-6.3-astra".into();
        for (id, declared, effort) in [
            ("old", false, "ultra"),
            ("supported", true, "ultra"),
            ("selected", false, "high"),
        ] {
            register(&db, id, &p);
            let data = json!({"gpt-6.3-astra":{"declared":declared,"levels":["low","medium","high","xhigh","max","ultra"],"fast":true}});
            let options=json!({"model":p.model,"gatewayOptions":true,"reasoningEffort":effort,"serviceTier":"fast"}).to_string();
            db.execute(
                "INSERT INTO model_capabilities VALUES(?1,'t',?2)",
                [id, &data.to_string()],
            )
            .unwrap();
            db.execute("INSERT INTO chats(id,profile) VALUES(?1,?1)", [id])
                .unwrap();
            db.execute("INSERT INTO jobs(id,profile) VALUES(?1,?1)", [id])
                .unwrap();
            db.execute("INSERT INTO chat_options VALUES(?1,?2)", [id, &options])
                .unwrap();
            db.execute(
                "INSERT INTO job_context(job,options) VALUES(?1,?2)",
                [id, &options],
            )
            .unwrap();
        }
        store::setup(&db).unwrap();
        store::setup(&db).unwrap();
        for (id, level) in [("old", "max"), ("supported", "ultra"), ("selected", "high")] {
            for sql in [
                "SELECT options FROM chat_options WHERE chat=?",
                "SELECT options FROM job_context WHERE job=?",
            ] {
                let raw: String = db.query_row(sql, [id], |row| row.get(0)).unwrap();
                assert_eq!(
                    serde_json::from_str::<V>(&raw).unwrap(),
                    json!({"model":p.model,"gatewayOptions":true,"reasoningEffort":level,"serviceTier":"fast"})
                );
            }
        }
    }

    #[test]
    fn offline_gateway_only_keeps_ultra_if_explicitly_advertised() {
        let db = rusqlite::Connection::open_in_memory().unwrap();
        store::setup(&db).unwrap();
        let mut p = profile();
        p.protocol = "responses".into();
        p.model = "gpt-6.3-astra".into();
        register(&db, "gateway", &p);
        for (declared, levels, allowed) in [
            (
                false,
                json!(["low", "medium", "high", "xhigh", "max", "ultra"]),
                false,
            ),
            (true, json!(["max", "ultra"]), true),
            (
                true,
                json!(["low", "medium", "high", "xhigh", "max"]),
                false,
            ),
            (false, json!([]), false),
        ] {
            let ticket = catalog::begin(&db, "gateway").unwrap();
            let old = json!({"gpt-6.3-astra":{"declared":declared,"default":null,"fast":true,"levels":levels}});
            db.execute(
                "UPDATE model_capabilities SET controls=?1 WHERE profile='gateway'",
                [old.to_string()],
            )
            .unwrap();
            let mut result = api_choices(&p, &p.model, Err("unavailable".into()));
            catalog::finish(&db, "gateway", &ticket, &p, &mut result, false).unwrap();
            let options = &result["models"][0]["compatibility"]["supportedReasoningEfforts"];
            assert_eq!(
                options
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|o| o["reasoningEffort"] == "ultra"),
                allowed
            );
            p.select(
                "",
                &json!({"gatewayOptions":true,"reasoningEffort":"ultra","serviceTier":"fast"}),
            )
            .unwrap();
            catalog::bind(&db, "gateway", &mut p).unwrap();
            assert_eq!(capabilities::validate(&p).is_ok(), allowed);
            let request = p.payload(&[], "").1;
            assert_eq!(request["reasoning"]["effort"] == "ultra", allowed);
            assert_eq!(request["service_tier"], "fast");
        }
    }

    #[test]
    fn successful_api_catalog_does_not_duplicate_requested_model() {
        let result = api_choices(
            &profile(),
            "configured-model",
            Ok(vec![json!({"id":"configured-model"})]),
        );
        assert_eq!(result["models"].as_array().unwrap().len(), 1);
        assert_eq!(result["notice"], "");
    }

    #[test]
    fn chat_choices_filter_only_explicit_non_chat_metadata() {
        let result = api_choices(
            &profile(),
            "",
            Ok(vec![
                json!({"id":"configured-model"}),
                json!({"id":"image","architecture":{"output_modalities":["image"]}}),
                json!({"id":"embedding","supportedGenerationMethods":["embedContent"]}),
                json!({"id":"text-image","architecture":{"output_modalities":["image","text"]}}),
                json!({"id":"gemini-text","supportedGenerationMethods":["generateContent"]}),
            ]),
        );
        let names: Vec<_> = result["models"]
            .as_array()
            .unwrap()
            .iter()
            .map(|row| text(row, "model"))
            .collect();
        assert_eq!(names, ["configured-model", "text-image", "gemini-text"]);
    }
}
