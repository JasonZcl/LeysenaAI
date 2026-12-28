use super::picture;
use crate::{
    model::{Profile, Reply},
    network::{auth, fetch, read_json},
    store::{err, text, Result},
    tool_providers,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::{
    multipart::{Form, Part},
    Client, RequestBuilder,
};
use serde_json::{json, Value as V};
use std::time::Duration;

fn timeout(service: &str) -> Duration {
    // The provider can keep processing a MiniMax H3 request for 600 seconds.
    Duration::from_secs(if service == "minimax" { 630 } else { 240 })
}

fn silicon(model: &str, refs: &[String], data: &mut V) -> Result<()> {
    if let Some(size) = tool_providers::image_size("siliconflow", model, refs.len())? {
        data["image_size"] = size.into();
    }
    if !refs.is_empty() {
        data["images"] = V::Array(refs.iter().map(|u| json!({"url":u})).collect());
    }
    Ok(())
}

fn hunyuan(model: &str, prompt: &str, refs: &[String]) -> Result<(&'static str, V)> {
    if prompt.trim().is_empty() {
        return Err("混元图片生成和编辑都需要文字提示".into());
    }
    if model == "hy-image-v3" {
        tool_providers::image_size("tencent", model, refs.len())?;
        if prompt.chars().count() > 8192 {
            return Err("Hy-Image 3.0 最多接收 3 张参考图和 8192 个字符".into());
        }
        let mut body = json!({"model":model,"prompt":prompt});
        if !refs.is_empty() {
            body["images"] = json!(refs);
        }
        return Ok(("/wand/hunyuan-image/v3-generation", body));
    }
    let mut content = vec![json!({"type":"text","text":prompt})];
    content.extend(
        refs.iter()
            .map(|url| json!({"type":"image_url","image_url":{"url":url}})),
    );
    let mut data = json!({"model":model,"messages":[{"role":"user","content":content}]});
    let path = match model {
        "hy-image-v3.5" => {
            data["task_type"] = if refs.is_empty() {
                "text2image"
            } else {
                "image2image"
            }
            .into();
            "/wand/hunyuan-image/generation"
        }
        "hy-image-v3.5-preview" => "/wand/hunyuan-image/v35-generation",
        _ => {
            return Err("混元绘图请选择 hy-image-v3、hy-image-v3.5 或 hy-image-v3.5-preview".into())
        }
    };
    Ok((path, data))
}

fn build(p: &Profile, c: &Client, last: &V, service: &str) -> Result<RequestBuilder> {
    // The confirmation covers only the current prompt and source pictures.
    // Never pass an unfiltered message into a chat serializer that embeds files.
    let images = last["images"].as_array().map_or(&[][..], |x| x.as_slice());
    let prompt = text(last, "body");
    if prompt.trim().is_empty() && images.is_empty() {
        return Err("绘图需要提示词或参考图，文字附件不会发给绘图服务".into());
    }
    tool_providers::image_size(service, &p.model, images.len())?;
    let model = &p.model;
    let base = &p.url;
    if p.protocol == "gemini" {
        let input = json!({"user":true,"body":prompt,"images":images});
        let (path, mut payload) = p.payload(&[input], "");
        payload.as_object_mut().unwrap().remove("systemInstruction");
        payload["generationConfig"] = json!({"responseModalities":["TEXT","IMAGE"]});
        let path = path.replace("streamGenerateContent?alt=sse", "generateContent");
        return Ok(c.post(format!("{base}{path}")).json(&payload));
    }
    if service == "mistral" {
        return Ok(c.post(format!("{base}/conversations")).json(&json!({
            "model":model,"inputs":prompt,"instructions":"Generate an image for the user's prompt using the image_generation tool.",
            "tools":[{"type":"image_generation"}],"stream":false,"store":false,
        })));
    }
    if !matches!(
        service,
        "qwen"
            | "bytedance"
            | "siliconflow"
            | "glm"
            | "minimax"
            | "grok"
            | "openrouter"
            | "tencent"
    ) {
        if images.is_empty() {
            return Ok(c
                .post(format!("{base}/images/generations"))
                .json(&json!({"prompt":prompt,"model":model,"n":1})));
        }
        let mut form = Form::new()
            .text("model", model.clone())
            .text("prompt", prompt.to_owned());
        for (j, i) in images.iter().enumerate() {
            let mime = text(i, "mediaType");
            let ext = if mime == "image/jpeg" { "jpg" } else { "png" };
            form = form.part(
                "image[]",
                Part::bytes(STANDARD.decode(text(i, "data")).map_err(err)?)
                    .file_name(format!("source-{j}.{ext}"))
                    .mime_str(mime)
                    .map_err(err)?,
            );
        }
        return Ok(c.post(format!("{base}/images/edits")).multipart(form));
    }

    let refs: Vec<_> = images
        .iter()
        .map(|i| format!("data:{};base64,{}", text(i, "mediaType"), text(i, "data")))
        .collect();
    let mut data = json!({"prompt":prompt,"model":model});
    let mut path = "/images/generations";
    match service {
        "tencent" => (path, data) = hunyuan(model, prompt, &refs)?,
        "siliconflow" => silicon(model, &refs, &mut data)?,
        "glm" => {}
        _ => {
            data["response_format"] = "b64_json".into();
            if service == "openrouter" {
                path = "/images";
                if !refs.is_empty() {
                    data["input_references"] = V::Array(
                        refs.iter()
                            .map(|u| json!({"type":"image_url","image_url":{"url":u}}))
                            .collect(),
                    );
                }
            } else if let Some(first) = refs.first() {
                match service {
                    "grok" => {
                        path = "/images/edits";
                        if refs.len() == 1 {
                            data["image"] = json!({"type":"image_url","url":first});
                        } else {
                            data["images"] = V::Array(
                                refs.iter()
                                    .map(|u| json!({"type":"image_url","url":u}))
                                    .collect(),
                            );
                        }
                    }
                    "minimax" => {
                        path = "/images/edits";
                        data["images"] =
                            V::Array(refs.iter().map(|u| json!({"image_url":u})).collect());
                    }
                    _ => {
                        data["image"] = if refs.len() == 1 {
                            json!(first)
                        } else {
                            json!(refs)
                        }
                    }
                }
            }
        }
    }
    Ok(c.post(format!("{base}{path}")).json(&data))
}

fn image_source(v: &V) -> Option<(&str, bool)> {
    if let Some(data) = v["data"][0]["b64_json"].as_str().or_else(|| {
        v["candidates"][0]["content"]["parts"]
            .as_array()?
            .iter()
            .find_map(|x| {
                x["inlineData"]["data"]
                    .as_str()
                    .or(x["inline_data"]["data"].as_str())
            })
    }) {
        return Some((data, true));
    }
    // Only final outputs are eligible. In particular, do not fetch an input,
    // thumbnail or unmoderated intermediate frame from assembled_history.
    let url = v["choices"][0]["delta"]["image"]["url"]
        .as_str()
        .or(v["data"][0]["url"].as_str())
        .or(v["images"][0]["url"].as_str())
        .or(v["output"]["choices"][0]["message"]["content"][0]["image"].as_str())?;
    if let Some(b) = url
        .strip_prefix("data:image/")
        .and_then(|s| s.split_once(";base64,"))
        .map(|(_, data)| data)
    {
        Some((b, true))
    } else {
        Some((url, false))
    }
}

// The Conversations API can return a generated file or a signed URL
// on a completed image tool. Never attach credentials to a returned URL.
async fn mistral_image(
    workspace: &std::path::Path,
    p: &Profile,
    c: &Client,
    v: &V,
) -> Result<Vec<u8>> {
    let entries = v["outputs"].as_array().ok_or("没有收到绘图记录")?;
    let mut generated = false;
    let mut url = None;
    for item in entries
        .iter()
        .filter(|i| i["type"] == "tool.execution" && i["name"] == "image_generation")
    {
        if !super::evidence::execution_completed(item) {
            return Err("服务未成功完成图片生成".into());
        }
        generated = true;
        let result = &item["info"]["result"];
        let parsed = result
            .as_str()
            .and_then(|s| serde_json::from_str::<V>(s).ok());
        if let Some(found) = parsed.as_ref().unwrap_or(result)["url"]
            .as_str()
            .filter(|s| s.starts_with("https://"))
        {
            url = Some(found.to_owned());
        }
    }
    if !generated {
        return Err("未收到成功的绘图工具记录，请确认模型支持图像生成".into());
    }
    let file = entries
        .iter()
        .filter(|item| item["type"] == "message.output")
        .flat_map(|item| item["content"].as_array().into_iter().flatten())
        .find(|part| part["type"] == "tool_file" && part["tool"] == "image_generation");
    if let Some(part) = file {
        let id = crate::network::mistral_file_id(part).ok_or("无效的图片文件编号")?;
        let response = auth(p, c.get(format!("{}/files/{id}/content", p.url)))
            .timeout(Duration::from_secs(60))
            .send()
            .await
            .map_err(|_| "图片已生成，下载中断，请核对服务记录后再决定是否重新生成")?;
        return crate::network::bounded(response, 20 * 1024 * 1024)
            .await
            .map_err(|e| format!("图片已生成，但下载失败，{e}"));
    }
    fetch(&url.ok_or("绘图工具未返回可用图片")?, true, workspace).await
}

pub(super) async fn request(
    workspace: &std::path::Path,
    p: &Profile,
    c: &Client,
    last: &V,
    out: &mut Reply,
) -> Result<()> {
    let service = tool_providers::adapter(p);
    let req = build(p, c, last, service)?;
    out.tool_requested = true;
    let v = read_json(auth(p, req), &mut out.limits, Some(timeout(service))).await?;
    out.consume(&v.to_string(), &mut |_| {})?;
    if out.action_blocked() || super::evidence::rejected_result(&v) {
        return Err("服务未完成图片生成，请检查提示词与模型限制".into());
    }
    let bytes = if service == "mistral" {
        mistral_image(workspace, p, c, &v).await?
    } else {
        let (source, inline) = image_source(&v).ok_or("没有收到图片，请检查所选图片模型")?;
        if inline {
            STANDARD.decode(source).map_err(|_| "图片编码错误")?
        } else {
            fetch(source, true, workspace).await?
        }
    };
    out.media.push(picture(&bytes)?);
    if out.body.trim().is_empty() {
        out.body = "已生成图片".into();
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn silicon_edit_bounds_and_shape() {
        for (model, max) in [
            ("Qwen/Qwen-Image", 0),
            ("Qwen/Qwen-Image-Edit-2509", 3),
            ("Qwen/Qwen-Image-Edit", 1),
            ("Kwai-Kolors/Kolors", 1),
        ] {
            let mut body = json!({});
            let mut refs = vec!["data:image/png;base64,a".to_owned(); max];
            silicon(model, &refs, &mut body).unwrap();
            assert_eq!(body["image_size"].is_null(), model.contains("-Edit"));
            if max > 0 {
                assert_eq!(body["images"][0], json!({"url":refs[0]}));
                assert_eq!(body["images"].as_array().unwrap().len(), max);
            }
            refs.push("overflow".into());
            assert!(silicon(model, &refs, &mut json!({})).is_err());
        }
        assert!(silicon("Qwen/Qwen-Image-Edit", &[], &mut json!({})).is_err());
        let mut body = json!({});
        silicon(
            "sensenova/SenseNova-U1.6-8B-MoT",
            &vec!["img".into(); 4],
            &mut body,
        )
        .unwrap();
        assert_eq!(body["image_size"], "2048x2048");
    }

    #[test]
    fn hunyuan_generation_and_edit_are_versioned() {
        let refs = ["data:image/png;base64,a".into()];
        for (model, endpoint) in [
            ("hy-image-v3", "v3-generation"),
            ("hy-image-v3.5", "generation"),
            ("hy-image-v3.5-preview", "v35-generation"),
        ] {
            let (path, body) = hunyuan(model, "paint", &refs).unwrap();
            let (_, draw) = hunyuan(model, "paint", &[]).unwrap();
            assert_eq!(path, format!("/wand/hunyuan-image/{endpoint}"));
            if model == "hy-image-v3" {
                assert_eq!(body["images"], json!(refs));
                assert_eq!(draw["prompt"], "paint");
                assert!(draw["images"].is_null());
            } else {
                assert_eq!(
                    body["messages"][0]["content"][1]["image_url"]["url"],
                    refs[0]
                );
                if model == "hy-image-v3.5" {
                    assert_eq!(draw["task_type"], "text2image");
                    assert_eq!(body["task_type"], "image2image");
                } else {
                    assert!(body["task_type"].is_null());
                }
            }
        }
        assert!(hunyuan("text-model", "test", &[]).is_err());
        assert!(hunyuan("hy-image-v3", "test", &vec!["url".to_owned(); 4]).is_err());
    }

    #[test]
    fn only_collect_final_images() {
        let mut response =
            json!({"choices":[{"delta":{"assembled_history":[{"image":{"url":"unmoderated"}}]}}]});
        assert_eq!(image_source(&response), None);
        response["choices"][0]["delta"]["image"] = json!({"url":"https://example.org/final"});
        assert_eq!(
            image_source(&response),
            Some(("https://example.org/final", false))
        );
        assert_eq!(
            image_source(&json!({"data":[{"url":"data:image/png;base64,AAAA"}]})),
            Some(("AAAA", true))
        );
        assert_eq!(
            image_source(
                &json!({"candidates":[{"content":{"parts":[{"text":"x"},{"inline_data":{"data":"AB"}}]}}]})
            ),
            Some(("AB", true))
        );
        assert!(timeout("minimax").as_secs() > 600);
        assert_eq!(timeout("openai").as_secs(), 240);
    }
}
