//! ACP v1 for installed vendor clients. Never accept a command, arguments, or cwd from IPC.
use crate::{
    model::{valid_model, Reply},
    store::{err, text, Result},
};
use serde_json::{json, Value as V};
use std::process::Stdio;
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::{Child, ChildStdin, ChildStdout, Command},
    time::{timeout, Duration},
};

pub fn command(source: &str) -> Result<(&'static str, &'static [&'static str])> {
    Ok(match source {
        "gemini" => ("agy", &["acp", "--sandbox", "--process-per-session"]),
        "qwen" => ("qwen", &["--acp", "--approval-mode", "plan"]),
        "kimi" => ("kimi", &["acp"]),
        "mistral" => ("vibe-acp", &[]),
        _ => return Err("未支持的官方客户端".into()),
    })
}
fn login_hint(source: &str) -> &'static str {
    match source {
        "gemini" => "请在终端运行 agy，通过 Google 登录后重试",
        "kimi" => "请在终端运行 kimi login 完成账号授权后重试",
        "qwen" => "请在终端运行 qwen，使用 /auth 选择 Qwen 账号后重试",
        _ => "请在终端运行 vibe，完成 Mistral 账号登录后重试",
    }
}
#[cfg(not(feature = "smoke"))]
fn launch(source: &str) -> Result<Command> {
    let (program, args) = command(source)?;
    let mut cmd = crate::account::installed(program);
    cmd.args(args);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    Ok(cmd)
}
#[cfg(feature = "smoke")]
fn launch(source: &str) -> Result<Command> {
    command(source)?;
    let mut cmd = Command::new("node");
    cmd.args([
        "--input-type=commonjs",
        "-e",
        include_str!("../../tests/mock-acp.cjs"),
        "--",
        source,
    ]);
    Ok(cmd)
}
struct Session {
    _child: Child,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
    _temp: tempfile::TempDir,
    seq: u32,
    sid: String,
    models: Vec<String>,
    current: String,
    selector: Option<String>,
}
fn collect(items: &V, models: &mut Vec<String>) {
    for item in items.as_array().into_iter().flatten() {
        let id = text(item, "value");
        if valid_model(id) && !models.iter().any(|m| m == id) {
            models.push(id.into());
        }
        if item["options"].is_array() {
            collect(&item["options"], models)
        }
    }
}
fn catalog(data: &V) -> (Option<String>, String, Vec<String>) {
    let mut ids = vec![];
    let config = data["configOptions"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|o| o["category"] == "model" || o["id"] == "model");
    let (selector, current) = if let Some(option) = config {
        collect(&option["options"], &mut ids);
        (
            Some(text(option, "id").to_owned()),
            text(option, "currentValue"),
        )
    } else {
        for m in data["models"]["availableModels"]
            .as_array()
            .into_iter()
            .flatten()
        {
            let id = text(m, "modelId");
            if valid_model(id) {
                ids.push(id.into());
            }
        }
        (None, text(&data["models"], "currentModelId"))
    };
    if valid_model(current) {
        ids.retain(|id| id != current);
        ids.insert(0, current.into());
    }
    if ids.is_empty() {
        return (None, "default".into(), vec!["default".into()]);
    }
    (selector, current.to_string(), ids)
}
const NEED_AUTH: &str = "ACP_AUTH_REQUIRED";
impl Session {
    async fn open(source: &str, login: bool) -> Result<Self> {
        let tmp = tempfile::tempdir().map_err(err)?;
        let (program, _) = command(source)?;
        let mut cmd = launch(source)?;
        for key in [
            "OPENAI_API_KEY",
            "OPENAI_BASE_URL",
            "OPENROUTER_API_KEY",
            "ANTHROPIC_API_KEY",
            "GOOGLE_API_KEY",
            "GEMINI_API_KEY",
            "MISTRAL_API_KEY",
            "MOONSHOT_API_KEY",
            "KIMI_API_KEY",
            "DASHSCOPE_API_KEY",
            "QWEN_API_KEY",
            "CODEX_ACCESS_TOKEN",
            "CODEX_API_KEY",
            "DEEPSEEK_API_KEY",
            "XAI_API_KEY",
            "TENCENT_TOKENHUB_API_KEY",
            "HUNYUAN_API_KEY",
            "ZHIPUAI_API_KEY",
            "ARK_API_KEY",
            "MINIMAX_API_KEY",
            "SILICONFLOW_API_KEY",
            "TOKENHUB_API_KEY",
        ] {
            cmd.env_remove(key);
        }
        let mut child = cmd
            .current_dir(tmp.path())
            .kill_on_drop(true)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| format!("无法启动 {program}。请安装对应的官方客户端并检查 PATH。"))?;
        let cwd = tmp.path().canonicalize().map_err(err)?;
        let mut s = Self {
            input: child.stdin.take().ok_or("无法写入官方客户端")?,
            output: BufReader::new(child.stdout.take().ok_or("无法读取官方客户端")?),
            _child: child,
            _temp: tmp,
            seq: 0,
            sid: String::new(),
            current: String::new(),
            models: vec![],
            selector: None,
        };
        let init=s.call("initialize",json!({"protocolVersion":1,"clientCapabilities":{},"clientInfo":{"name":"leysenaai","version":env!("CARGO_PKG_VERSION")}}), |_|{}).await?;
        if init["protocolVersion"] != 1 {
            return Err("客户端不支持 ACP v1，请更新客户端".into());
        }
        let args = json!({"cwd":cwd,"mcpServers":[]});
        let mut data = s.call("session/new", args.clone(), |_| {}).await;
        if data.as_ref().err().map(String::as_str) == Some(NEED_AUTH) && login {
            let method = init["authMethods"]
                .as_array()
                .into_iter()
                .flatten()
                .find(|m| {
                    let id = text(m, "id");
                    m["type"] != "terminal"
                        && m["_meta"]["type"] != "terminal"
                        && match source {
                            "gemini" => id == "oauth-personal",
                            "mistral" => {
                                format!("{} {}", id, text(m, "name"))
                                    .to_lowercase()
                                    .contains("sign in")
                                    || id.contains("oauth")
                            }
                            "qwen" => id == "qwen-oauth",
                            _ => false,
                        }
                });
            if let Some(m) = method {
                s.call("authenticate", json!({"methodId":m["id"]}), |_| {})
                    .await
                    .map_err(|_| login_hint(source))?;
                data = s.call("session/new", args, |_| {}).await;
            }
        }
        let data = data.map_err(|e| {
            if e == NEED_AUTH {
                login_hint(source).into()
            } else {
                e
            }
        })?;
        s.sid = text(&data, "sessionId").to_owned();
        if s.sid.is_empty() {
            return Err("客户端没有返回会话编号".into());
        }
        (s.selector, s.current, s.models) = catalog(&data);
        Ok(s)
    }
    async fn call(&mut self, method: &str, params: V, mut delta: impl FnMut(&str)) -> Result<V> {
        self.seq += 1;
        self.input
            .write_all(
                format!(
                    "{}\n",
                    json!({"jsonrpc":"2.0","id":self.seq,"method":method,"params":params})
                )
                .as_bytes(),
            )
            .await
            .map_err(err)?;
        loop {
            let mut line = String::new();
            if self.output.read_line(&mut line).await.map_err(err)? == 0 {
                return Err("官方客户端已退出，请检查版本和登录状态".into());
            }
            let Ok(event) = serde_json::from_str::<V>(&line) else {
                continue;
            };
            if event["method"].is_string() {
                // Never approve a tool, file, terminal or extension call from the agent.
                if !event["id"].is_null() {
                    return Err("账号对话不接受客户端的工具或权限请求".into());
                }
                if method == "session/prompt"
                    && event["method"] == "session/update"
                    && event["params"]["sessionId"] == self.sid
                {
                    let u = &event["params"]["update"];
                    match text(u, "sessionUpdate") {
                        "agent_message_chunk" if u["content"]["type"] == "text" => {
                            delta(text(&u["content"], "text"))
                        }
                        "tool_call" => return Err("仅允许文字对话，已中止工具请求".into()),
                        _ => (),
                    }
                }
                continue;
            }
            if event["id"] != self.seq {
                continue;
            }
            if event["error"]["code"] == -32000 {
                return Err(NEED_AUTH.into());
            }
            if !event["error"].is_null() {
                return Err(format!("官方客户端未接受 {method}，请核对登录状态和模型"));
            }
            return Ok(event["result"].clone());
        }
    }
    async fn select(&mut self, model: &str) -> Result<()> {
        if !self.models.iter().any(|m| m == model) {
            return Err("当前客户端模型已变化，请到模型中心重新选择".into());
        }
        if model == self.current {
            return Ok(());
        }
        if let Some(key) = &self.selector {
            let updated = self
                .call(
                    "session/set_config_option",
                    json!({"sessionId":self.sid,"configId":key,"value":model}),
                    |_| {},
                )
                .await?;
            if catalog(&updated).1 != model {
                return Err("客户端未应用所选模型".into());
            }
        } else {
            self.call(
                "session/set_model",
                json!({"sessionId":self.sid,"modelId":model}),
                |_| {},
            )
            .await?;
        }
        Ok(())
    }
}
pub async fn models(source: &str, login: bool) -> Result<Vec<String>> {
    Ok(Session::open(source, login).await?.models)
}
pub async fn chat(
    source: &str,
    model: &str,
    history: &[V],
    system: &str,
    out: &mut Reply,
    mut update: impl FnMut(&str),
) -> Result<()> {
    timeout(Duration::from_secs(300), async {
        let mut s = Session::open(source, false).await?;
        s.select(model).await?;
        let mut prompt = format!("只回答文本，禁止调用工具、访问文件或执行命令。\n{system}\n");
        for m in history {
            prompt.push_str(if m["user"] == true {
                "\n用户："
            } else {
                "\n助手："
            });
            prompt.push_str(text(m, "body"));
            for f in m["files"].as_array().into_iter().flatten() {
                prompt.push_str(&format!("\n{}:\n{}", text(f, "name"), text(f, "text")));
            }
        }
        let result = s
            .call(
                "session/prompt",
                json!({"sessionId":s.sid,"prompt":[{"type":"text","text":prompt}]}),
                |chunk| {
                    out.body.push_str(chunk);
                    update(chunk);
                },
            )
            .await?;
        if result["stopReason"] != "end_turn" || out.body.is_empty() {
            return Err("客户端未完成文字回复".into());
        }
        Ok(())
    })
    .await
    .map_err(|_| "账号对话超时".to_string())?
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn supported_programs_are_fixed() {
        for p in ["gemini", "qwen", "kimi", "mistral"] {
            assert!(command(p).is_ok())
        }
        for p in ["openrouter", "claude", "../other", "qwen --yolo"] {
            assert!(command(p).is_err())
        }
    }
    #[test]
    fn model_catalog_handles_config_and_legacy_options() {
        let (id, cur, items) = catalog(
            &json!({"configOptions":[{"category":"model","id":"m","currentValue":"b","options":[{"options":[{"value":"a"},{"value":"b"}]}]}]}),
        );
        assert_eq!(id.as_deref(), Some("m"));
        assert_eq!(cur, "b");
        assert_eq!(items, ["b", "a"]);
        assert_eq!(
            catalog(&json!({"models":{"currentModelId":"x","availableModels":[{"modelId":"z"}]}}))
                .2,
            ["x", "z"]
        );
    }
}
