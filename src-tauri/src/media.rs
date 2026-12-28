use crate::{
    model::{Profile, Reply},
    network::{auth, json_with_limits},
    store::{text, Result},
};
use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::Client;
use serde_json::{json, Value as V};

mod evidence;
mod image;

pub fn picture(bytes: &[u8]) -> Result<V> {
    let (mime, ext) = if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        ("image/png", "png")
    } else if bytes.starts_with(&[255, 216, 255]) {
        ("image/jpeg", "jpg")
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        ("image/webp", "webp")
    } else {
        return Err("无法识别服务返回的图片格式".into());
    };
    if bytes.len() > 20 * 1024 * 1024 {
        return Err("图片超过 20 MB".into());
    }
    Ok(json!({"name":format!("LeysenaAI.{ext}"),"mediaType":mime,"data":STANDARD.encode(bytes)}))
}
pub struct Request<'a> {
    pub history: &'a [V],
    pub system: &'a str,
    pub tool: &'a str,
}

/// Re-evaluate optional generation controls in the protocol that will actually
/// be used. A Chat catalog never authorizes parameters for a Responses request.
pub(crate) fn tool_profile(p: &Profile, tool: &str) -> Result<Profile> {
    crate::tool_providers::check(p, tool)?;
    let service = crate::tool_providers::adapter(p);
    let mut adapter = Profile {
        options: p.options.clone(),
        protocol: p.protocol.clone(),
        url: p.url.clone(),
        model: p.model.clone(),
        key: String::new(),
    };
    if matches!(service, "deepseek" | "openai" | "grok" | "minimax")
        || service == "qwen" && matches!(tool, "compute" | "auto")
    {
        adapter.protocol = "responses".into();
    }
    if p.protocol != adapter.protocol {
        let previous = adapter.options.clone();
        for k in [
            "_catalog",
            "reasoningEffort",
            "serviceTier",
            "gatewayOptions",
        ] {
            if let Some(obj) = adapter.options.as_object_mut() {
                obj.remove(k);
            }
        }
        for k in ["reasoningEffort", "serviceTier"] {
            if !text(&previous, k).is_empty() {
                adapter.options[k] = previous[k].clone();
                if crate::capabilities::validate(&adapter).is_err() {
                    adapter.options[k] = V::Null;
                }
            }
        }
    }
    crate::capabilities::validate(&adapter)?;
    Ok(adapter)
}

pub(crate) fn uses_retrieval(p: &Profile) -> bool {
    p.protocol == "chat" && crate::tool_providers::adapter(p) == "kimi"
}

pub(crate) fn search_query(input: &str) -> Result<&str> {
    let query = input.trim();
    if query.is_empty() || query.chars().count() > 240 {
        return Err("请为 Kimi 搜索填写 1 到 240 个字符的检索词，原问题和附件由主模型处理".into());
    }
    Ok(query)
}

fn tool_body(p: &Profile, request: &Request<'_>) -> Result<(String, V)> {
    let tool = request.tool;
    let compute = tool == "compute";
    let both = tool == "auto";
    let adapter = tool_profile(p, tool)?;
    let protocol = adapter.protocol.as_str();
    let service = crate::tool_providers::adapter(p);
    if uses_retrieval(p) {
        let m = request.history.last().ok_or("缺少搜索内容")?;
        let query = search_query(m["searchQuery"].as_str().unwrap_or_else(|| text(m, "body")))?;
        return Ok((
            "/tools/search_pro".into(),
            json!({"text_query":query,"limit":5,"timeout_seconds":30}),
        ));
    }
    let (mut path, mut body) = adapter.payload(request.history, request.system);
    body.as_object_mut().unwrap().remove("stream");
    let mut tools = vec![];
    if !compute {
        tools.push(match protocol {
            "gemini" => json!({"google_search":{}}),
            "claude" => json!({"type":"web_search_20250305","name":"web_search","max_uses":5}),
            _ if service == "deepseek" && p.model != "deepseek-v4-pro" => {
                json!({"type":"deepseek_web_search"})
            }
            _ => json!({"type":"web_search"}),
        });
    }
    if compute || both {
        tools.push(match protocol {
            "gemini" => json!({"code_execution":{}}),
            "claude" => json!({"type":"code_execution_20250825","name":"code_execution"}),
            _ if matches!(service, "grok" | "qwen" | "mistral") => {
                json!({"type":"code_interpreter"})
            }
            _ => json!({"type":"code_interpreter","container":{"type":"auto"}}),
        });
    }
    match protocol {
        "gemini" => path = path.replace("streamGenerateContent?alt=sse", "generateContent"),
        "responses" if service == "openai" && !both => body["tool_choice"] = "required".into(),
        "chat" => match service {
            "mistral" => {
                // Conversations places system instructions outside its inputs.
                path = "/conversations".into();
                let mut inputs = body["messages"].take();
                let system = inputs.as_array_mut().unwrap().remove(0);
                body = json!({"model":p.model,"instructions":system["content"],"inputs":inputs,"stream":false,"store":false});
            }
            "qwen" => {
                body["enable_search"] = true.into();
                body["search_options"] = json!({"forced_search":true});
                body["include_tool_usage"] = true.into();
                tools.clear();
            }
            "glm" => {
                tools = vec![
                    json!({"type":"web_search","web_search":{"enable":true,"search_result":true}}),
                ]
            }
            "openrouter" => tools = vec![json!({"type":"openrouter:web_search"})],
            _ => {
                tools.clear();
                body["web_search_options"] = if service == "tencent" {
                    json!({"enable":true})
                } else {
                    json!({})
                };
            }
        },
        _ => {}
    }
    if !tools.is_empty() {
        body["tools"] = json!(tools);
    }
    Ok((path, body))
}

fn retrieval_summary(v: &V) -> String {
    let mut hits = Vec::new();
    for r in v["search_results"].as_array().into_iter().flatten().take(5) {
        let mut paragraphs = vec![text(r, "title"), text(r, "snippet")];
        paragraphs.extend(
            r["chunks"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|x| text(x, "text")),
        );
        paragraphs.retain(|s| !s.trim().is_empty());
        if !paragraphs.is_empty() {
            hits.push(paragraphs.join("\n").chars().take(4000).collect::<String>());
        }
    }
    hits.join("\n\n")
}

pub async fn request(
    workspace: &std::path::Path,
    p: &Profile,
    c: &Client,
    request: Request<'_>,
    out: &mut Reply,
    mut update: impl FnMut(&str),
) -> Result<()> {
    let tool = request.tool;
    if tool == "image" {
        crate::tool_providers::check(p, tool)?;
        return image::request(
            workspace,
            p,
            c,
            request.history.last().ok_or("无提示词")?,
            out,
        )
        .await;
    }
    if !matches!(tool, "search" | "compute" | "auto") {
        return Err("未知的远程工具".into());
    }
    let (path, body) = tool_body(p, &request)?;
    out.tool_requested = true;
    let v = json_with_limits(
        auth(p, c.post(format!("{}{path}", p.url)).json(&body)),
        &mut out.limits,
    )
    .await?;
    let evidence = evidence::Evidence::read(&v);
    out.tool_cost = tool_fee(&p.url, &v);
    out.consume(&v.to_string(), &mut |_| {})?;
    for o in v["outputs"].as_array().into_iter().flatten() {
        if let Some(s) = o["content"].as_str() {
            out.body.push_str(s)
        }
        for part in o["content"].as_array().into_iter().flatten() {
            out.body.push_str(text(part, "text"))
        }
    }
    if out.body.trim().is_empty() && !v["search_results"].is_null() {
        out.body = retrieval_summary(&v)
    }
    // Keep any partial explanation, but do not publish files, links or a
    // successful terminal state until the requested tool has been verified.
    let used = evidence.verify(tool)?;
    if out.action_blocked() || evidence::rejected_result(&v) {
        return Err("工具回复未完成或已被服务拦截，正文仅供参考".into());
    }
    if out.body.trim().is_empty() {
        return Err("工具没有返回正文".into());
    }
    let (sources, files) = evidence.verified_outputs(tool);
    let links: Vec<_> = sources
        .into_iter()
        .map(|u| u.replace(['<', '>', '\n', '\r'], ""))
        .collect();
    out.downloads.extend(files);
    if !used {
        out.direct_tool_answer = true;
        append_direct_notice(&mut out.body);
    }
    append_sources(&mut out.body, &links);
    out.sources = links;
    update(&out.body);
    Ok(())
}
// Counting starts only after the official API returns a completed call.
// A shared container may serve several code executions in the same response.
fn tool_fee(base: &str, v: &V) -> f64 {
    if base != "https://api.openai.com/v1" {
        return 0.;
    }
    let calls = v["output"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|c| evidence::completed(c));
    let searches = calls
        .clone()
        .filter(|c| c["type"] == "web_search_call")
        .count();
    let containers = calls
        .filter(|c| c["type"] == "code_interpreter_call")
        .filter_map(|c| c["container_id"].as_str())
        .filter(|id| !id.trim().is_empty())
        .collect::<std::collections::HashSet<_>>();
    searches as f64 * 0.01 + containers.len() as f64 * 0.03
}

pub(crate) fn append_direct_notice(body: &mut String) {
    const NOTICE: &str = "本轮未收到工具执行记录，以上是模型直接回答。";
    if !body.contains(NOTICE) {
        body.push_str("\n\n> ");
        body.push_str(NOTICE);
    }
}

pub(crate) fn append_sources(body: &mut String, links: &[String]) {
    let mut heading = false;
    for u in links {
        if body.contains(u) {
            continue;
        }
        if !heading {
            body.push_str("\n\n### 来源\n");
            heading = true;
        }
        body.push_str(&format!("\n- <{u}>"));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn estimate_official_completed_searches_and_distinct_containers_only() {
        let response = json!({"output":[
            {"type":"web_search_call","status":"completed"},
            {"type":"web_search_call","status":"completed"},
            {"type":"web_search_call","status":"failed"},
            {"type":"code_interpreter_call","status":"completed","container_id":"one"},
            {"type":"code_interpreter_call","status":"completed","container_id":"one"},
            {"type":"code_interpreter_call","status":"completed","container_id":"two"},
            {"type":"code_interpreter_call","status":"completed","container_id":""},
            {"type":"code_interpreter_call","status":"in_progress","container_id":"three"}
        ]});
        assert!((tool_fee("https://api.openai.com/v1", &response) - 0.08).abs() < 1e-9);
        assert_eq!(tool_fee("https://example.org/v1", &response), 0.);
        let mut body = String::from("直接回答");
        append_direct_notice(&mut body);
        append_direct_notice(&mut body);
        assert_eq!(body.matches("本轮未收到工具执行记录").count(), 1);
    }

    #[test]
    fn sources_and_files() {
        let v = json!({"output":[{"type":"web_search_call","status":"completed"},{"content":[{"annotations":[{"type":"url_citation","url":"https://example.org"},{"type":"container_file_citation","filename":"a.csv","file_id":"f","container_id":"c"}]}]}]});
        let e = evidence::Evidence::read(&v);
        assert_eq!(e.verify("search"), Ok(true));
        assert_eq!(e.links.len(), 1);
        assert_eq!(e.files[0]["file"], "f");
        assert!(picture(b"not an image").is_err());
    }
}
