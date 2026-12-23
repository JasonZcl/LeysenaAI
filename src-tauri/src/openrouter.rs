//! OpenRouter's desktop OAuth flow. The verifier and the issued key never enter the WebView.
use crate::store::{text, Result};
#[cfg(any(test, not(feature = "smoke")))]
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use reqwest::Client;
#[cfg(any(test, not(feature = "smoke")))]
use reqwest::Url;
use serde_json::{json, Value};
#[cfg(any(test, not(feature = "smoke")))]
use sha2::{Digest, Sha256};
#[cfg(any(test, not(feature = "smoke")))]
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    time::{timeout, Duration},
};

pub const BASE: &str = "https://openrouter.ai/api/v1";
fn prefix(family: &str) -> Result<&'static str> {
    Ok(match family {
        "openrouter" => "",
        "openai" => "openai/",
        "gemini" => "google/gemini",
        "claude" => "anthropic/claude",
        "qwen" => "qwen/",
        "kimi" => "moonshotai/",
        "deepseek" => "deepseek/",
        "tencent" => "tencent/",
        "glm" => "z-ai/",
        "bytedance" => "bytedance-seed/",
        "minimax" => "minimax/",
        "mistral" => "mistralai/",
        "grok" => "x-ai/",
        _ => return Err("该服务不能通过 OpenRouter 授权".into()),
    })
}
#[cfg(test)]
fn catalog(data: &Value, family: &str) -> Result<Vec<String>> {
    Ok(catalog_entries(data, family)?
        .iter()
        .map(|entry| text(entry, "id").to_owned())
        .collect())
}
fn catalog_entries(data: &Value, family: &str) -> Result<Vec<Value>> {
    let prefix = prefix(family)?;
    let mut models = std::collections::BTreeMap::new();
    for row in data["data"].as_array().ok_or("无法读取 OpenRouter 目录")? {
        let model = text(row, "id");
        if model.starts_with(prefix)
            && crate::model::valid_model(model)
            && !model.starts_with('~')
            && row["architecture"]["output_modalities"]
                .as_array()
                .is_none_or(|v| v.iter().any(|t| t == "text"))
        {
            models
                .entry(model.to_owned())
                .or_insert_with(|| row.clone());
        }
    }
    if models.is_empty() {
        return Err("此账号没有匹配的文字模型，请更换服务商或检查 OpenRouter 权限".into());
    }
    Ok(models.into_values().collect())
}
#[cfg(not(feature = "smoke"))]
pub async fn models(c: &Client, key: &str, family: &str) -> Result<Vec<String>> {
    Ok(model_entries(c, key, family)
        .await?
        .iter()
        .map(|entry| text(entry, "id").to_owned())
        .collect())
}
#[cfg(not(feature = "smoke"))]
pub async fn model_entries(c: &Client, key: &str, family: &str) -> Result<Vec<Value>> {
    if key.is_empty() {
        return Err("OpenRouter 授权已失效，请重新登录".into());
    }
    let data =
        crate::network::json_req(c.get(format!("{BASE}/models/user")).bearer_auth(key)).await?;
    catalog_entries(&data, family)
}
#[cfg(any(test, not(feature = "smoke")))]
fn challenge(verifier: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}
#[cfg(any(test, not(feature = "smoke")))]
fn login_url(port: u16, state: &str, verifier: &str) -> Url {
    let mut url = Url::parse("https://openrouter.ai/auth").unwrap();
    url.query_pairs_mut()
        .append_pair("callback_url", &format!("http://localhost:{port}/callback"))
        .append_pair("key_label", "LeysenaAI")
        .append_pair("state", state)
        .append_pair("code_challenge_method", "S256")
        .append_pair("code_challenge", &challenge(verifier));
    url
}
#[cfg(any(test, not(feature = "smoke")))]
fn callback(request: &str, port: u16, state: &str) -> Option<String> {
    let mut lines = request.split("\r\n");
    let target = lines
        .next()?
        .strip_prefix("GET ")?
        .strip_suffix(" HTTP/1.1")?;
    let query = target.strip_prefix("/callback?")?;
    let mut hosts = lines
        .take_while(|l| !l.is_empty())
        .filter_map(|l| l.split_once(':'))
        .filter(|(name, _)| name.eq_ignore_ascii_case("host"));
    if hosts.next()?.1.trim() != format!("localhost:{port}") || hosts.next().is_some() {
        return None;
    }
    let url = Url::parse(&format!("http://localhost/callback?{query}")).ok()?;
    let mut proof = None;
    let mut code = None;
    for (k, v) in url.query_pairs() {
        match k.as_ref() {
            "state" if proof.is_none() => proof = Some(v),
            "code" if code.is_none() => code = Some(v),
            "code" | "state" | "error" => return None,
            _ => (),
        }
    }
    let code = code?;
    (proof.as_deref() == Some(state)
        && !code.is_empty()
        && code.len() <= 2048
        && code.bytes().all(|c| c.is_ascii_graphic()))
    .then(|| code.into_owned())
}
#[cfg(any(test, not(feature = "smoke")))]
async fn receive(mut s: TcpStream, port: u16, state: &str) -> Option<String> {
    let mut buf = [0; 8192];
    let mut size = 0;
    loop {
        let n = s.read(&mut buf[size..]).await.ok()?;
        if n == 0 {
            return None;
        }
        size += n;
        if buf[..size].windows(4).any(|x| x == b"\r\n\r\n") {
            break;
        }
    }
    let code = callback(std::str::from_utf8(&buf[..size]).ok()?, port, state);
    let (status, body) = if code.is_some() {
        ("200 OK", "已收到授权码。请返回 LeysenaAI 选择模型并保存。")
    } else {
        (
            "400 Bad Request",
            "授权未完成。可返回 LeysenaAI 取消或重试。",
        )
    };
    let response=format!("HTTP/1.1 {status}\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nContent-Security-Policy: default-src 'none'\r\nConnection: close\r\n\r\n{body}",body.len());
    let _ = s.write_all(response.as_bytes()).await;
    code
}
#[cfg(not(feature = "smoke"))]
pub async fn login(c: &Client, family: &str) -> Result<(String, Vec<String>)> {
    use crate::store::id;
    prefix(family)?;
    let listener = TcpListener::bind(("127.0.0.1", 0))
        .await
        .map_err(|_| "无法启动本机授权回调")?;
    let port = listener
        .local_addr()
        .map_err(|_| "读取回调端口失败")?
        .port();
    let state = id();
    let verifier = format!(
        "{}{}{}",
        id().replace('-', ""),
        id().replace('-', ""),
        id().replace('-', "")
    );
    open::that_detached(login_url(port, &state, &verifier).as_str())
        .map_err(|_| "无法打开浏览器")?;
    let code = loop {
        let (stream, _) = listener.accept().await.map_err(|_| "未能接收浏览器授权")?;
        if let Ok(Some(code)) = timeout(Duration::from_secs(3), receive(stream, port, &state)).await
        {
            break code;
        }
    };
    drop(listener);
    let response = crate::network::json_req(
        c.post(format!("{BASE}/auth/keys"))
            .json(&json!({"code":code,"code_verifier":verifier,"code_challenge_method":"S256"})),
    )
    .await?;
    let key = text(&response, "key");
    if !key.starts_with("sk-or-") || key.len() > 1500 || !key.bytes().all(|b| b.is_ascii_graphic())
    {
        return Err("OpenRouter 未返回有效的授权凭据".into());
    }
    let models = models(c, key, family).await?;
    Ok((key.to_string(), models))
}

#[cfg(feature = "smoke")]
pub async fn models(c: &Client, key: &str, family: &str) -> Result<Vec<String>> {
    Ok(model_entries(c, key, family)
        .await?
        .iter()
        .map(|entry| text(entry, "id").to_owned())
        .collect())
}
#[cfg(feature = "smoke")]
pub async fn model_entries(_: &Client, key: &str, family: &str) -> Result<Vec<Value>> {
    if key != "mock-router-grant" {
        return Err("mock session missing".into());
    }
    catalog_entries(
        &json!({"data":[{"id":"deepseek/mock","supported_parameters":["reasoning"]},{"id":"anthropic/claude-test","supported_parameters":["reasoning"]},{"id":"google/gemini-test","supported_parameters":["reasoning"]},{"id":"moonshotai/kimi-test"},{"id":"qwen/one"}]}),
        family,
    )
}
#[cfg(feature = "smoke")]
pub async fn login(c: &Client, family: &str) -> Result<(String, Vec<String>)> {
    Ok((
        "mock-router-grant".into(),
        models(c, "mock-router-grant", family).await?,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn pkce_uses_s256_and_only_sends_the_challenge() {
        let v = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
        assert_eq!(challenge(v), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
        let url = login_url(10000, "one", v);
        assert!(!url.as_str().contains(v));
        assert_eq!(url.host_str(), Some("openrouter.ai"));
        assert!(url
            .query_pairs()
            .any(|(k, v)| k == "callback_url" && v == "http://localhost:10000/callback"));
    }
    #[test]
    fn callback_is_bound_to_state_host_and_path() {
        let r = "GET /callback?code=ok&state=nonce HTTP/1.1\r\nHost: localhost:4321\r\n\r\n";
        assert_eq!(callback(r, 4321, "nonce").as_deref(), Some("ok"));
        for bad in [
            r.replace("nonce", "stale"),
            r.replace("localhost", "other"),
            r.replace("ok", "ok&code=two"),
            r.replace("/callback", "/other"),
            r.replace("nonce", "nonce&state=e"),
            r.replace("GET", "POST"),
        ] {
            assert!(callback(&bad, 4321, "nonce").is_none());
        }
    }
    #[tokio::test]
    async fn loopback_accepts_split_requests_without_echoing_the_code() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            receive(listener.accept().await.unwrap().0, addr.port(), "s").await
        });
        let mut client = TcpStream::connect(addr).await.unwrap();
        client
            .write_all(b"GET /callback?code=test-secret&state=s HTTP/1.1\r\n")
            .await
            .unwrap();
        client
            .write_all(format!("Host: localhost:{}\r\n\r\n", addr.port()).as_bytes())
            .await
            .unwrap();
        let mut page = String::new();
        timeout(Duration::from_secs(2), client.read_to_string(&mut page))
            .await
            .unwrap()
            .unwrap();
        assert!(page.starts_with("HTTP/1.1 200") && !page.contains("test-secret"));
        assert_eq!(server.await.unwrap().as_deref(), Some("test-secret"));
    }
    #[test]
    fn filter_to_selected_family_and_text() {
        let data = json!({"data":[{"id":"google/gemini-a"},{"id":"google/gemini-a"},{"id":"google/gemini-b","architecture":{"output_modalities":["image"]}},{"id":"deepseek/b"},{"id":"google/gemma"}]});
        assert_eq!(catalog(&data, "gemini").unwrap(), ["google/gemini-a"]);
        assert!(catalog(&data, "unknown").is_err());
        assert!(catalog(&data, "claude").is_err());
    }
    #[test]
    fn account_catalog_preserves_declared_parameters() {
        let data = json!({"data":[
            {"id":"anthropic/claude-test","name":"Claude Test","supported_parameters":["reasoning"],"architecture":{"output_modalities":["text"]}},
            {"id":"google/gemini-test","supported_parameters":["temperature"]}
        ]});
        let models = catalog_entries(&data, "claude").unwrap();
        assert_eq!(models.len(), 1);
        assert_eq!(models[0]["id"], "anthropic/claude-test");
        assert_eq!(models[0]["name"], "Claude Test");
        assert_eq!(models[0]["supported_parameters"], json!(["reasoning"]));
    }
}
