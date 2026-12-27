use crate::{
    model::{Profile, Reply},
    network::{auth, fetch, json_with_limits},
    store::{err, text, Result},
};
use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::{
    multipart::{Form, Part},
    Client,
};
use serde_json::{json, Value as V};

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
fn at(p: &Profile, host: &str) -> bool {
    reqwest::Url::parse(&p.url)
        .ok()
        .is_some_and(|u| u.host_str() == Some(host))
}
async fn image(
    workspace: &std::path::Path,
    p: &Profile,
    c: &Client,
    last: &V,
    out: &mut Reply,
) -> Result<()> {
    let images = last["images"].as_array().map_or(&[][..], |x| x.as_slice());
    let prompt = text(last, "body");
    let model = &p.model;
    let base = &p.url;
    let req = if p.protocol == "gemini" {
        let (path, mut payload) = p.payload(std::slice::from_ref(last), "");
        payload.as_object_mut().unwrap().remove("systemInstruction");
        payload["generationConfig"] = json!({"responseModalities":["TEXT","IMAGE"]});
        c.post(format!(
            "{base}{}",
            path.replace("streamGenerateContent?alt=sse", "generateContent")
        ))
        .json(&payload)
    } else if [
        "dashscope.aliyuncs.com",
        "ark.cn-beijing.volces.com",
        "api.siliconflow.cn",
        "open.bigmodel.cn",
        "api.minimax.cn",
        "api.minimax.io",
        "api.x.ai",
        "openrouter.ai",
    ]
    .iter()
    .any(|h| at(p, h))
    {
        let refs: Vec<_> = images
            .iter()
            .map(|i| format!("data:{};base64,{}", text(i, "mediaType"), text(i, "data")))
            .collect();
        let mut data = json!({"prompt":prompt,"model":model});
        let mut path = "/images/generations";
        if at(p, "api.siliconflow.cn") {
            if refs.len() > 3 {
                return Err("此服务最多接受 3 张参考图".into());
            }
            data["image_size"] = if model == "Qwen/Qwen-Image" {
                "1328x1328"
            } else {
                "1024x1024"
            }
            .into();
            for (i, img) in refs.iter().enumerate() {
                let key = if i == 0 {
                    "image".into()
                } else {
                    format!("image{}", i + 1)
                };
                data[key] = json!(img)
            }
        } else if at(p, "open.bigmodel.cn") {
            if !refs.is_empty() {
                return Err("GLM-Image 仅支持文生图".into());
            }
        } else {
            data["response_format"] = "b64_json".into();
            if at(p, "openrouter.ai") {
                path = "/images";
                if !refs.is_empty() {
                    data["input_references"] = json!(refs
                        .iter()
                        .map(|u| json!({"type":"image_url","image_url":{"url":u}}))
                        .collect::<Vec<_>>())
                }
            } else if let Some(first) = refs.first() {
                if at(p, "api.x.ai") {
                    if refs.len() > 1 {
                        return Err("Grok 图片编辑仅支持一张参考图".into());
                    }
                    path = "/images/edits";
                    data["image"] = json!({"type":"image_url","url":first})
                } else if at(p, "api.minimax.cn") || at(p, "api.minimax.io") {
                    path = "/images/edits";
                    data["images"] = json!(refs
                        .iter()
                        .map(|u| json!({"image_url":u}))
                        .collect::<Vec<_>>())
                } else {
                    data["image"] = if refs.len() == 1 {
                        json!(first)
                    } else {
                        json!(refs)
                    }
                }
            }
        }
        c.post(format!("{base}{path}")).json(&data)
    } else if images.is_empty() {
        c.post(format!("{base}/images/generations"))
            .json(&json!({"prompt":prompt,"model":model,"n":1}))
    } else {
        let mut form = Form::new()
            .text("model", model.clone())
            .text("prompt", prompt.to_string());
        for (j, i) in images.iter().enumerate() {
            let mime = text(i, "mediaType");
            let ext = if mime == "image/jpeg" { "jpg" } else { "png" };
            form = form.part(
                "image[]",
                Part::bytes(STANDARD.decode(text(i, "data")).map_err(err)?)
                    .file_name(format!("source-{j}.{ext}"))
                    .mime_str(mime)
                    .map_err(err)?,
            )
        }
        c.post(format!("{base}/images/edits")).multipart(form)
    };
    let v = json_with_limits(auth(p, req), &mut out.limits).await?;
    out.consume(&v.to_string(), &mut |_| {})?;
    let parts = v["candidates"][0]["content"]["parts"].as_array();
    let data = v["data"][0]["b64_json"]
        .as_str()
        .or_else(|| parts?.iter().find_map(|x| x["inlineData"]["data"].as_str()));
    let bytes = if let Some(b) = data {
        STANDARD.decode(b).map_err(|_| "图片编码错误")?
    } else {
        let url = v["data"][0]["url"]
            .as_str()
            .or(v["images"][0]["url"].as_str())
            .or(v["output"]["choices"][0]["message"]["content"][0]["image"].as_str())
            .ok_or("没有收到图片，请检查所选图片模型")?;
        fetch(url, true, workspace).await?
    };
    out.media.push(picture(&bytes)?);
    if out.body.trim().is_empty() {
        out.body = "已生成图片".into()
    }
    Ok(())
}
fn inspect(v: &V, links: &mut Vec<String>, files: &mut Vec<V>, used: &mut bool) {
    match v {
        V::Object(obj) => {
            let ty = text(v, "type");
            if [
                "web_search_call",
                "deepseek_web_search_call",
                "code_execution_call",
                "code_interpreter_call",
                "web_search_tool_result",
                "code_execution_tool_result",
                "bash_code_execution_tool_result",
                "web_search_result",
                "url_citation",
                "tool.execution",
                "web_search",
            ]
            .contains(&ty)
                && v["status"] != "failed"
            {
                *used = true
            }
            if ty == "container_file_citation" {
                files.push(
                    json!({"container":v["container_id"],"file":v["file_id"],"name":v["filename"]}),
                )
            }
            if let Some(url) = v["url"]
                .as_str()
                .or(v["uri"].as_str())
                .or(v["link"].as_str())
                .filter(|u| u.starts_with("https://") || u.starts_with("http://"))
            {
                if !links.iter().any(|x| x == url) && links.len() < 20 {
                    links.push(url.into())
                }
            }
            for (k, item) in obj {
                if [
                    "groundingChunks",
                    "codeExecutionResult",
                    "web_search",
                    "search_results",
                    "search_info",
                    "web_search_results",
                    "searchResult",
                    "web_search_count",
                    "search_usage",
                    "search_result",
                ]
                .contains(&k.as_str())
                    && !item.is_null()
                    && item != 0
                    && item != false
                    && item.as_array().is_none_or(|a| !a.is_empty())
                {
                    *used = true
                }
                inspect(item, links, files, used)
            }
        }
        V::Array(ar) => {
            for item in ar {
                inspect(item, links, files, used)
            }
        }
        _ => (),
    }
}
pub struct Request<'a> {
    pub history: &'a [V],
    pub system: &'a str,
    pub tool: &'a str,
}

pub async fn request(
    workspace: &std::path::Path,
    p: &Profile,
    c: &Client,
    request: Request<'_>,
    out: &mut Reply,
    mut update: impl FnMut(&str),
) -> Result<()> {
    let Request {
        history,
        system: sys,
        tool,
    } = request;
    if tool == "image" {
        return image(workspace, p, c, history.last().ok_or("无提示词")?, out).await;
    }
    let compute = tool == "compute";
    let both = tool == "auto";
    let mut protocol = p.protocol.as_str();
    if at(p, "api.deepseek.com")
        || at(p, "api.openai.com")
        || at(p, "api.x.ai")
        || compute && at(p, "dashscope.aliyuncs.com")
    {
        protocol = "responses"
    }
    let adapter = Profile {
        options: p.options.clone(),
        model: p.model.clone(),
        protocol: protocol.into(),
        url: p.url.clone(),
        key: String::new(),
    };
    crate::capabilities::validate(&adapter)?;
    let (mut path, mut body) = adapter.payload(history, sys);
    if let Some(o) = body.as_object_mut() {
        o.remove("stream");
    }
    let mut tools = vec![];
    if !compute {
        tools.push(match protocol {
            "gemini" => json!({"google_search":{}}),
            "claude" => json!({"type":"web_search_20250305","name":"web_search","max_uses":5}),
            _ if at(p, "api.deepseek.com") && p.model != "deepseek-v4-pro" => {
                json!({"type":"deepseek_web_search"})
            }
            _ => json!({"type":"web_search"}),
        })
    }
    if compute || both {
        tools.push(match protocol {
            "gemini" => json!({"code_execution":{}}),
            "claude" => json!({"type":"code_execution_20250825","name":"code_execution"}),
            _ if at(p, "api.x.ai") || at(p, "dashscope.aliyuncs.com") => {
                json!({"type":"code_interpreter"})
            }
            _ => json!({"type":"code_interpreter","container":{"type":"auto"}}),
        })
    }
    if protocol == "gemini" {
        path = path.replace("streamGenerateContent?alt=sse", "generateContent")
    }
    if protocol == "responses" && at(p, "api.openai.com") && !both {
        body["tool_choice"] = "required".into()
    }
    body["tools"] = json!(tools);
    if protocol == "chat" {
        if at(p, "api.moonshot.cn") && !compute {
            path = "/tools/search_pro".into();
            body = json!({"text_query":history.last().map(|m|text(m,"body")).unwrap_or_default().chars().take(240).collect::<String>(),"limit":5,"timeout_seconds":30})
        } else if at(p, "api.mistral.ai") {
            path = "/conversations".into();
            body = json!({"model":p.model,"inputs":body["messages"],"tools":[{"type":if compute{"code_interpreter"}else{"web_search"}}]})
        } else if compute {
            return Err("请在工具与计价中指定支持代码执行的连接".into());
        } else if at(p, "dashscope.aliyuncs.com") {
            body.as_object_mut().unwrap().remove("tools");
            body["enable_search"] = true.into();
            body["search_options"] = json!({"forced_search":true});
            body["include_tool_usage"] = true.into()
        } else if at(p, "open.bigmodel.cn") {
            body["tools"] =
                json!([{"type":"web_search","web_search":{"enable":true,"search_result":true}}])
        } else if at(p, "openrouter.ai") {
            body["tools"] = json!([{"type":"openrouter:web_search"}])
        } else {
            body.as_object_mut().unwrap().remove("tools");
            body["web_search_options"] = if at(p, "tokenhub.tencentmaas.com") {
                json!({"enable":true})
            } else {
                json!({})
            }
        }
    }
    let v = json_with_limits(
        auth(p, c.post(format!("{}{path}", p.url)).json(&body)),
        &mut out.limits,
    )
    .await?;
    let mut links = vec![];
    let mut used = false;
    inspect(&v, &mut links, &mut out.downloads, &mut used);
    if p.url == "https://api.openai.com/v1" {
        let calls = v["output"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|c| c["status"] != "failed");
        let searches = calls
            .clone()
            .filter(|c| c["type"] == "web_search_call")
            .count();
        let containers = calls
            .filter(|c| c["type"] == "code_interpreter_call")
            .filter_map(|c| c["container_id"].as_str())
            .collect::<std::collections::HashSet<_>>();
        out.tool_cost = searches as f64 * 0.01 + containers.len() as f64 * 0.03;
    }
    if !both && !used {
        return Err("服务未返回工具执行记录，未将普通回答当作工具结果".into());
    }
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
        out.body = v["search_results"].to_string()
    }
    if out.body.trim().is_empty() {
        return Err("工具没有返回正文".into());
    }
    if !links.is_empty() {
        out.body.push_str("\n\n### 来源\n");
        for u in links {
            out.body
                .push_str(&format!("\n- <{}>", u.replace(['<', '>', '\n'], "")))
        }
    }
    update(&out.body);
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn sources_and_files() {
        let v = json!({"output":[{"type":"web_search_call"},{"content":[{"annotations":[{"type":"url_citation","url":"https://example.org"},{"type":"container_file_citation","filename":"a.csv","file_id":"f","container_id":"c"}]}]}]});
        let (mut links, mut files, mut ok) = (vec![], vec![], false);
        inspect(&v, &mut links, &mut files, &mut ok);
        assert!(ok);
        assert_eq!(links.len(), 1);
        assert_eq!(files[0]["file"], "f");
        assert!(picture(b"not an image").is_err());
    }
}
