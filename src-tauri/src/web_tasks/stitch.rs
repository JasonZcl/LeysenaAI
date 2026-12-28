//! Read-only Stitch connector. The workspace user selects this path explicitly.
//! No model arguments, arbitrary MCP endpoints, tool names or download URLs.
use crate::{
    network,
    store::{err, text, Result},
    Workspace,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::{header::HeaderValue, Client};
use rusqlite::{Connection, OptionalExtension};
use serde_json::{json, Value as V};
use std::{collections::HashSet, fs::File, io::Write, path::Path, sync::LazyLock, time::Duration};
use tokio_util::sync::CancellationToken;
use zip::{write::SimpleFileOptions, ZipWriter};

#[cfg(not(feature = "smoke"))]
const ENDPOINT: &str = "https://stitch.googleapis.com/mcp";
#[cfg(feature = "smoke")]
const ENDPOINT: &str = "http://127.0.0.1:42971/local-stitch/mcp";
const INVALID: &str = "未能识别 Stitch 返回的项目数据，请改用网站原生 ZIP";
const BROKEN: &str = "连接 Stitch 失败，请检查连接和代理设置";
const MISSING: &str = "项目没有可读取的 HTML 页面，请检查项目权限或改用网站原生 ZIP";
const TOO_LARGE: &str = "此项目超出单次导出范围，请在网站分批导出 ZIP";
const MAX_RESPONSE: usize = 16 * 1024 * 1024;
const STOPPED: &str = "已停止 Stitch 导出";

pub(crate) fn project_in(body: &str) -> Option<String> {
    static LINK: LazyLock<regex::Regex> = LazyLock::new(|| {
        regex::Regex::new(r"(?i)https://stitch\.(?:google|withgoogle)\.com/projects/([0-9]{1,32})")
            .unwrap()
    });
    let mut ids = HashSet::new();
    for cap in LINK.captures_iter(body) {
        let m = cap.get(0)?;
        // Allow one trailing slash, query strings, Markdown punctuation and
        // adjoining Chinese requests, but never accept a different subpath.
        let suffix = &body[m.end()..];
        let tail = suffix.strip_prefix('/').unwrap_or(suffix);
        if body[..m.start()].ends_with(|c: char| c.is_ascii_alphanumeric() || "_/=@.\\".contains(c))
            || tail.starts_with(|c: char| c.is_ascii_alphanumeric() || "_-%@/\\".contains(c))
            || tail.strip_prefix('.').is_some_and(|s| {
                s.starts_with(|c: char| c.is_ascii_alphanumeric() || "./\\".contains(c))
            })
        {
            continue;
        }
        ids.insert(cap[1].to_string());
    }
    if ids.len() == 1 {
        ids.into_iter().next()
    } else {
        None
    }
}

pub(crate) fn project(db: &Connection, mid: i64) -> Result<Option<String>> {
    let original:Option<String>=db.query_row("SELECT u.body FROM agent_runs a JOIN messages m ON m.id=a.mid
        JOIN messages u ON u.id=m.id-1 AND u.chat=m.chat AND u.user=1 WHERE a.mode='web' AND a.mid=?1",
        [mid],|r|r.get(0)).optional().map_err(err)?;
    Ok(original.as_deref().and_then(project_in))
}

pub(crate) struct Access {
    project: String,
    key: HeaderValue,
}

pub(super) fn bound_project(db: &Connection, mid: i64, a: &V) -> Result<String> {
    project(db, mid)?
        .filter(|id| id == text(a, "projectId"))
        .ok_or_else(|| "仅支持本轮用户提供的单个 Stitch 项目".into())
}

pub(crate) fn access(db: &Connection, mid: i64, a: &V) -> Result<Access> {
    let project = bound_project(db, mid, a)?;
    let raw = text(a, "stitchKey").trim();
    if !(8..=512).contains(&raw.len()) || !raw.bytes().all(|b| b.is_ascii_graphic()) {
        return Err("请在密钥框输入有效的 Stitch API Key".into());
    }
    #[cfg(feature = "smoke")]
    if raw != "fixture-stitch-key" {
        return Err("桌面测试仅可使用模拟密钥".into());
    }
    let mut key = HeaderValue::from_str(raw).map_err(|_| "无效的 Stitch 密钥")?;
    key.set_sensitive(true);
    Ok(Access { project, key })
}

// Only these safe, read-only primitives are reachable. Never send model text,
// follow an asset URL, or forward HTML to a tool as an instruction.
#[derive(Clone, Copy)]
enum Read {
    Canvas,
    Files,
    Screens,
    Screen,
    Download,
}
impl Read {
    fn name(self) -> &'static str {
        match self {
            Read::Canvas => "canvas_list",
            Read::Files => "file_get",
            Read::Screens => "list_screens",
            Read::Screen => "get_screen",
            Read::Download => "download_file",
        }
    }
}

fn envelope(raw: &[u8], id: u64) -> Result<Option<V>> {
    let mut msg: V = serde_json::from_slice(raw).map_err(|_| INVALID)?;
    if msg["jsonrpc"] != "2.0" {
        return Err(INVALID.into());
    }
    if msg.get("id").is_none() && msg["method"].is_string() {
        return Ok(None);
    }
    if msg["id"] != id || msg.get("error").is_some() || !msg["result"].is_object() {
        return Err(INVALID.into());
    }
    Ok(Some(msg["result"].take()))
}

fn event(data: &[u8], id: u64) -> Result<Option<V>> {
    let text = std::str::from_utf8(data).map_err(|_| INVALID)?;
    let content = text
        .lines()
        .filter_map(|l| l.strip_prefix("data:"))
        .map(|s| s.strip_prefix(' ').unwrap_or(s))
        .collect::<Vec<_>>()
        .join("\n");
    if content.is_empty() {
        Ok(None)
    } else {
        envelope(content.as_bytes(), id)
    }
}

async fn response(mut res: reqwest::Response, id: u64) -> Result<V> {
    let stream = res
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.starts_with("text/event-stream"));
    let mut data = Vec::new();
    let mut line = 0;
    let mut start = 0;
    while let Some(chunk) = res.chunk().await.map_err(|_| BROKEN)? {
        if data.len() + chunk.len() > MAX_RESPONSE {
            return Err(TOO_LARGE.into());
        }
        let old = data.len();
        data.extend_from_slice(&chunk);
        if stream {
            for i in old..data.len() {
                if data[i] != b'\n' {
                    continue;
                }
                if i == line || &data[line..i] == b"\r" {
                    if let Some(value) = event(&data[start..line], id)? {
                        return Ok(value);
                    }
                    start = i + 1;
                }
                line = i + 1;
            }
        }
    }
    if stream {
        event(&data[start..], id)?
    } else {
        envelope(&data, id)?
    }
    .ok_or_else(|| INVALID.into())
}

fn unpack(mut result: V) -> Result<V> {
    if result["isError"] == true {
        return Err("Stitch 拒绝了读取请求，请核对项目访问权限和密钥".into());
    }
    if result["structuredContent"].is_object() || result["structuredContent"].is_array() {
        return Ok(result["structuredContent"].take());
    }
    for item in result["content"].as_array().ok_or(INVALID)? {
        if item["type"] == "text" {
            let raw = text(item, "text");
            if let Ok(value) = serde_json::from_str::<V>(raw) {
                if value.is_array() || value.is_object() {
                    return Ok(value);
                }
            }
            if raw.trim_start().starts_with('<') {
                return Ok(json!({"html":raw}));
            }
        }
        if item["type"] == "image" && item["mimeType"] == "image/png" {
            return Ok(json!({"image":item["data"]}));
        }
    }
    Err(INVALID.into())
}

struct ConnectionState<'a> {
    client: Client,
    access: Access,
    session: Option<HeaderValue>,
    version: &'static str,
    id: u64,
    stop: &'a CancellationToken,
}
impl ConnectionState<'_> {
    async fn rpc(&mut self, method: &str, params: V) -> Result<V> {
        self.id += 1;
        let mut payload = json!({"jsonrpc":"2.0","method":method,"params":params});
        let notification = method == "notifications/initialized";
        if !notification {
            payload["id"] = self.id.into();
        }
        let mut request = self
            .client
            .post(ENDPOINT)
            .header("X-Goog-Api-Key", self.access.key.clone())
            .header("Accept", "application/json, text/event-stream")
            .timeout(Duration::from_secs(45))
            .json(&payload);
        if method != "initialize" {
            request = request.header("MCP-Protocol-Version", self.version);
        }
        if let Some(session) = &self.session {
            request = request.header("Mcp-Session-Id", session.clone());
        }
        let res = tokio::select! {
            biased;
            _=self.stop.cancelled()=>return Err(STOPPED.into()),
            response=request.send()=>response.map_err(|_| BROKEN)?,
        };
        match res.status().as_u16() {
            200..=299 => {}
            401 | 403 => return Err("Stitch 拒绝访问，请核对密钥及该项目权限".into()),
            429 => return Err("Stitch 当前请求过多，请稍后再试".into()),
            _ => return Err("Stitch 读取失败，未跟随重定向，请检查服务状态或改用 ZIP".into()),
        }
        if notification {
            return Ok(V::Null);
        }
        if method == "initialize" {
            if let Some(s) = res.headers().get("Mcp-Session-Id") {
                if s.len() > 512 {
                    return Err(INVALID.into());
                }
                let mut s = s.clone();
                s.set_sensitive(true);
                self.session = Some(s);
            }
        }
        tokio::select! {
            biased;
            _=self.stop.cancelled()=>Err(STOPPED.into()),
            parsed=response(res,self.id)=>parsed,
        }
    }

    async fn init(&mut self) -> Result<bool> {
        let hello = self
            .rpc(
                "initialize",
                json!({"protocolVersion":self.version,"capabilities":{},
            "clientInfo":{"name":"LeysenaAI","version":env!("CARGO_PKG_VERSION")}}),
            )
            .await?;
        self.version = match text(&hello, "protocolVersion") {
            "2025-11-25" => "2025-11-25",
            "2025-06-18" => "2025-06-18",
            "2025-03-26" => "2025-03-26",
            _ => return Err("Stitch 接口版本不兼容，请改用网站原生 ZIP".into()),
        };
        self.rpc("notifications/initialized", json!({})).await?;
        let tools = self.rpc("tools/list", json!({})).await?;
        let names = tools["tools"]
            .as_array()
            .ok_or(INVALID)?
            .iter()
            .map(|t| text(t, "name"))
            .collect::<HashSet<_>>();
        if names.contains("list_screens")
            && names.contains("get_screen")
            && names.contains("download_file")
        {
            Ok(false)
        } else if names.contains("canvas_list") && names.contains("file_get") {
            Ok(true)
        } else {
            Err("当前 Stitch 连接未提供文件读取工具，请改用原生 ZIP".into())
        }
    }

    async fn call(&mut self, tool: Read, args: V) -> Result<V> {
        unpack(
            self.rpc("tools/call", json!({"name":tool.name(),"arguments":args}))
                .await?,
        )
    }
}

fn items<'a>(data: &'a V, keys: &[&str]) -> Result<&'a [V]> {
    if !text(data, "nextPageToken").is_empty()
        || !text(data, "nextCursor").is_empty()
        || data["hasMore"] == true
    {
        return Err(TOO_LARGE.into());
    }
    data.as_array()
        .or_else(|| keys.iter().find_map(|k| data[*k].as_array()))
        .map(|v| v.as_slice())
        .ok_or_else(|| INVALID.into())
}

fn resource(name: &str, project: &str, kind: &str) -> bool {
    name.strip_prefix(&format!("projects/{project}/{kind}/"))
        .is_some_and(|id| {
            !id.is_empty()
                && id.len() <= 256
                && id
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"-_.".contains(&c))
                && !id.starts_with('.')
        })
}

fn relative_html(value: &str) -> bool {
    value.len() <= 512
        && value.to_ascii_lowercase().ends_with(".html")
        && value.split('/').all(|part| {
            !part.is_empty()
                && !part.starts_with('.')
                && !part.chars().any(|c| c.is_control() || ":?#%\\".contains(c))
        })
}

fn sources(data: &V, project: &str, v2: bool) -> Result<Vec<String>> {
    let mut list = Vec::new();
    let mut seen = HashSet::new();
    let entries = items(
        data,
        if v2 {
            &["nodes", "canvasNodes", "items"]
        } else {
            &["screens", "items"]
        },
    )?;
    for entry in entries {
        let name = if v2 {
            let uri = text(entry, "sourceUri");
            if !uri.to_ascii_lowercase().ends_with(".html") {
                if matches!(text(entry, "type"), "SCREEN" | "HTML") {
                    return Err(INVALID.into());
                }
                continue;
            }
            if !relative_html(uri) {
                return Err(INVALID.into());
            }
            uri
        } else {
            let name = text(entry, "name");
            if !resource(name, project, "screens") {
                return Err(INVALID.into());
            }
            name
        };
        if seen.insert(name) {
            list.push(name.to_owned());
        }
        if list.len() > 64 {
            return Err(TOO_LARGE.into());
        }
    }
    if list.is_empty() {
        return Err(MISSING.into());
    }
    Ok(list)
}

fn page(data: &V) -> Result<&str> {
    let raw = if data["html"].is_string() {
        text(data, "html")
    } else {
        text(data, "content")
    };
    if raw.len() > 4 * 1024 * 1024 {
        return Err(TOO_LARGE.into());
    }
    let normalized = raw
        .trim_start_matches('\u{feff}')
        .trim_start()
        .to_ascii_lowercase();
    if !normalized.starts_with('<')
        || normalized.contains("accounts.google.com/servicelogin")
        || normalized.contains("accounts.google.com/v3/signin")
        || raw.contains('\0')
    {
        return Err(INVALID.into());
    }
    Ok(raw)
}

// A canvas may also contain uploaded reference images. Keep those alongside
// the screens. Never count an image-only node as a successful HTML export.
fn assets<'a>(screen: &'a V, project: &str) -> Result<(Option<&'a str>, Option<&'a str>)> {
    let file = |field: &str| -> Result<Option<&'a str>> {
        if screen[field].is_null() {
            return Ok(None);
        }
        let name = text(&screen[field], "name");
        if !resource(name, project, "files") {
            return Err(INVALID.into());
        }
        Ok(Some(name))
    };
    let pair = (file("htmlCode")?, file("screenshot")?);
    if pair == (None, None) {
        return Err(MISSING.into());
    }
    Ok(pair)
}

// Files may arrive out of order. Match every reply against the precise list
// we requested so a missing, duplicated or unrelated file can't shift pages.
fn canvas_pages<'a>(files: &'a V, names: &[String]) -> Result<Vec<&'a str>> {
    if names.is_empty()
        || !text(files, "nextPageToken").is_empty()
        || !text(files, "nextCursor").is_empty()
        || files["hasMore"] == true
    {
        return Err(INVALID.into());
    }
    let mut by_path = std::collections::HashMap::new();
    if let Some(entries) = files["files"].as_object() {
        for (path, file) in entries {
            if file.get("path").is_some() && file["path"] != path.as_str() {
                return Err(INVALID.into());
            }
            by_path.insert(path.as_str(), file);
        }
    } else {
        for file in items(files, &["files", "items"])? {
            let path = match file.get("path") {
                Some(value) => value.as_str().ok_or(INVALID)?,
                None if names.len() == 1 => &names[0],
                _ => return Err(INVALID.into()),
            };
            if by_path.insert(path, file).is_some() {
                return Err(INVALID.into());
            }
        }
    }
    if by_path.len() != names.len() {
        return Err(INVALID.into());
    }
    names
        .iter()
        .map(|name| page(by_path.remove(name.as_str()).ok_or(INVALID)?))
        .collect()
}

async fn read_screen(
    client: &mut ConnectionState<'_>,
    name: &str,
    listing: &V,
) -> Result<(Option<String>, Option<Vec<u8>>)> {
    let project = client.access.project.clone();
    let detail;
    let screen = if let Some(screen) = items(listing, &["screens", "items"])?.iter().find(|row| {
        row["name"] == name
            && row["htmlCode"]["name"].is_string()
            && row["screenshot"]["name"].is_string()
    }) {
        screen
    } else {
        detail = client.call(Read::Screen, json!({"name":name})).await?;
        detail.get("screen").unwrap_or(&detail)
    };
    if screen["name"].is_string() && screen["name"] != name {
        return Err(INVALID.into());
    }
    let (code, screenshot) = assets(screen, &project)?;
    let html = if let Some(code) = code {
        let contents = client.call(Read::Download, json!({"name":code})).await?;
        Some(page(&contents)?.to_owned())
    } else {
        None
    };
    let image = if let Some(screenshot) = screenshot {
        let file = client
            .call(Read::Download, json!({"name":screenshot}))
            .await?;
        let b64 = text(&file, "image");
        let bytes = STANDARD
            .decode(b64.strip_prefix("data:image/png;base64,").unwrap_or(b64))
            .map_err(|_| INVALID)?;
        if bytes.len() > 6 * 1024 * 1024 || !bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
            return Err(INVALID.into());
        }
        Some(bytes)
    } else {
        None
    };
    Ok((html, image))
}

pub(crate) async fn archive(
    ws: &Workspace,
    access: Access,
    dest: &Path,
    stop: &CancellationToken,
    progress: impl Fn(usize, usize),
) -> Result<()> {
    let client = network::http(ws, &crate::store::connect(&ws.path)?, ENDPOINT)?;
    let mut service = ConnectionState {
        access,
        client,
        stop,
        version: "2025-11-25",
        session: None,
        id: 0,
    };
    let v2 = service.init().await?;
    let args = json!({"projectId":service.access.project});
    let data = service
        .call(if v2 { Read::Canvas } else { Read::Screens }, args)
        .await?;
    let list = sources(&data, &service.access.project, v2)?;
    let mut zip = ZipWriter::new(File::create_new(dest).map_err(err)?);
    let mut total = 0usize;
    let mut pages = 0;
    let options = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    // Three 4 MiB pages leave framing room under the response limit. Avoid
    // one network round trip per screen and never keep a whole project in RAM.
    let mut pending = std::collections::VecDeque::new();
    for (index, name) in list.iter().enumerate() {
        if stop.is_cancelled() {
            return Err(STOPPED.into());
        }
        progress(index + 1, list.len());
        let (body, image) = if v2 {
            if pending.is_empty() {
                let paths = &list[index..list.len().min(index + 3)];
                let files = service
                    .call(
                        Read::Files,
                        json!({"projectId":service.access.project,"paths":paths}),
                    )
                    .await?;
                pending.extend(canvas_pages(&files, paths)?.into_iter().map(str::to_owned));
            }
            (Some(pending.pop_front().ok_or(INVALID)?), None)
        } else {
            read_screen(&mut service, name, &data).await?
        };
        total += body.as_ref().map_or(0, String::len) + image.as_ref().map_or(0, Vec::len);
        if total > 95 * 1024 * 1024 {
            return Err(TOO_LARGE.into());
        }
        let dir = format!("stitch/screen-{:02}", index + 1);
        if let Some(body) = body {
            pages += 1;
            zip.start_file(format!("{dir}/code.html"), options)
                .map_err(err)?;
            zip.write_all(body.as_bytes()).map_err(err)?;
        }
        if let Some(image) = image {
            zip.start_file(format!("{dir}/screen.png"), options)
                .map_err(err)?;
            zip.write_all(&image).map_err(err)?;
        }
    }
    if pages == 0 {
        return Err(MISSING.into());
    }
    zip.finish().map_err(err)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn requires_one_exact_stitch_project_in_user_text() {
        for sample in [
            "https://stitch.google.com/projects/123把这个项目导出",
            "请打开 https://stitch.withgoogle.com/projects/123?mode=design",
            "[设计](https://stitch.google.com/projects/123)",
            "https://stitch.google.com/projects/123/?mode=design#page",
        ] {
            assert_eq!(project_in(sample).as_deref(), Some("123"));
        }
        for sample in [
            "http://stitch.google.com/projects/123",
            "https://fake.com/?u=https://stitch.google.com/projects/123",
            "https://stitch.google.com.evil.test/projects/123",
            "https://stitch.google.com/projects/123xx",
            "https://stitch.google.com/projects/123/../456",
            "https://stitch.google.com/projects/123/draft",
            "https://stitch.google.com/projects/123%2f",
            r"https://stitch.google.com/projects/123\page",
            "https://stitch.google.com/projects/1 https://stitch.google.com/projects/2",
        ] {
            assert_eq!(project_in(sample), None);
        }
    }
    #[test]
    fn both_schemas_reject_other_projects_and_untrusted_file_paths() {
        assert_eq!(
            sources(
                &json!({"screens":[{"name":"projects/1/screens/a"}]}),
                "1",
                false
            )
            .unwrap()
            .len(),
            1
        );
        assert!(sources(
            &json!({"screens":[{"name":"projects/2/screens/a"}]}),
            "1",
            false
        )
        .is_err());
        assert!(!resource("projects/1/files/../other", "1", "files"));
        assert_eq!(sources(&json!({"nodes":[{"type":"SCREEN","sourceUri":"screens/home/index.html"},{"type":"IMAGE","sourceUri":"images/a.jpg"}]}),"1",true).unwrap(),vec!["screens/home/index.html"]);
        for name in [
            "../private.html",
            "/aaa.html",
            "file:///aaa.html",
            "https://a.example/a.html",
            "a/%2e%2e/key.html",
        ] {
            assert!(!relative_html(name));
        }
        assert!(page(
            &json!({"html":"<form action='https://accounts.google.com/ServiceLogin'>Sign in"})
        )
        .is_err());
        assert!(page(&json!({"content":"<p>preview</p>"})).is_ok());
        let reference = json!({"screenshot":{"name":"projects/1/files/image"}});
        assert_eq!(
            assets(&reference, "1").unwrap(),
            (None, Some("projects/1/files/image"))
        );
        assert!(assets(&reference, "2").is_err());
        assert!(assets(&json!({}), "1").is_err());
        assert!(assets(
            &json!({"htmlCode":{"downloadUrl":"https://example.org"}}),
            "1"
        )
        .is_err());
        let data = json!({"files":{"page.html":{"content":"<p>preview</p>"}}});
        assert_eq!(
            canvas_pages(&data, &["page.html".into()]).unwrap(),
            vec!["<p>preview</p>"]
        );
        assert!(canvas_pages(&data, &["other.html".into()]).is_err());
        assert!(canvas_pages(
            &json!({"files":[{"path":"wrong","content":"<html>"}]}),
            &["right".into()]
        )
        .is_err());
    }
    #[test]
    fn canvas_batches_restore_screen_order_and_reject_partial_or_duplicate_files() {
        let paths = ["first.html".to_string(), "second.html".to_string()];
        let first = json!({"path":"first.html", "content":"<p>1</p>"});
        let second = json!({"path":"second.html", "content":"<p>2</p>"});
        for valid in [
            json!({"files":[second,first]}),
            json!({"files":{"first.html":first,"second.html":second}}),
        ] {
            assert_eq!(
                canvas_pages(&valid, &paths).unwrap(),
                vec!["<p>1</p>", "<p>2</p>"]
            );
        }
        for invalid in [
            json!({"files":[first]}),
            json!({"files":[first,first,second]}),
            json!({"files":[first,second],"nextCursor":"more"}),
            json!({"files":{"first.html":second,"second.html":first}}),
            json!({"files":[first,{"content":"<p>unknown</p>"}]}),
        ] {
            assert!(canvas_pages(&invalid, &paths).is_err());
        }
    }
    #[test]
    fn reads_only_matching_mcp_results() {
        assert!(event(
            b"event: message\ndata: {\"jsonrpc\":\"2.0\",\"method\":\"notify\"}\r\n",
            1
        )
        .unwrap()
        .is_none());
        let v=event(b"data: {\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{\"structuredContent\":{\"html\":\"<p>test\"}}}\n",1).unwrap().unwrap();
        assert_eq!(unpack(v).unwrap()["html"], "<p>test");
        assert!(envelope(br#"{"jsonrpc":"2.0","id":2,"result":{}}"#, 1).is_err());
        assert!(
            unpack(json!({"isError":true,"content":[{"text":"secret"}]}))
                .unwrap_err()
                .find("secret")
                .is_none()
        );
    }
}
