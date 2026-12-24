//! Read-only model catalogs for chat settings. Credentials remain native and all
//! API discovery uses the connection's stored endpoint and network configuration.
use crate::store::{err, text, Result};
use crate::{acp, capabilities, model, network, openrouter, signin, store, Workspace};
use serde_json::{json, Value as V};
use std::time::Duration;

pub async fn list(ws: &Workspace, id: &str, requested_model: &str) -> Result<V> {
    let (profile, client, member) = {
        let db = store::connect(&ws.path)?;
        let member = store::pref(&db, "billing")?[id]["mode"] == "member";
        let keys = ws.keys.lock().map_err(err)?;
        let profile = model::load(&db, &keys, id)?;
        let client = if member || profile.protocol == "acp" {
            ws.http.clone()
        } else {
            network::http(ws, &db, &profile.url)?
        };
        (profile, client, member)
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
    if account {
        let models: Vec<_> = catalog?
            .iter()
            .map(|entry| capabilities::describe(&profile, text(entry, "id"), entry))
            .collect();
        return Ok(json!({"models":models,"manualModel":false}));
    }
    Ok(api_choices(&profile, requested_model, catalog))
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
            assert_eq!(
                choice["compatibility"]["supportedReasoningEfforts"][4]["reasoningEffort"],
                "max"
            );
            assert!(!catalog.to_string().contains("private error"));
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
