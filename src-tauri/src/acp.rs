//! ACP v1 for installed vendor clients. Never accept a command, arguments, or cwd from IPC.
use crate::{
    account::ClientProcess,
    model::{valid_model, valid_option, Reply},
    store::{err, text, Result},
};
use serde_json::{json, Value as V};
use std::process::Stdio;
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::{ChildStdin, ChildStdout, Command},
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
    _process: ClientProcess,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
    seq: u32,
    sid: String,
    models: Vec<String>,
    current: String,
    selector: Option<String>,
    config: Vec<V>,
    metadata: V,
}
fn values(items: &V) -> Vec<V> {
    fn collect(items: &V, out: &mut Vec<V>, depth: usize) {
        if depth > 8 {
            return;
        }
        for item in items.as_array().into_iter().flatten() {
            if item["options"].is_array() {
                collect(&item["options"], out, depth + 1);
            } else if !text(item, "value").is_empty()
                && !out.iter().any(|v| v["value"] == item["value"])
            {
                out.push(item.clone());
            }
        }
    }
    let mut out = vec![];
    collect(items, &mut out, 0);
    out
}
fn advanced<'a>(config: &'a [V], category: &str) -> Option<&'a V> {
    config.iter().find(|o| {
        o["category"] == category
            && !text(o, "id").is_empty()
            && (o["type"] == "select" || category == "speed" && o["type"] == "boolean")
    })
}
fn option_values(option: Option<&V>) -> Vec<V> {
    match option {
        Some(o) if o["type"] == "boolean" => vec![
            json!({"value":"standard","name":"Standard","description":""}),
            json!({"value":"fast","name":"Fast","description":""}),
        ],
        Some(o) => values(&o["options"])
            .into_iter()
            .filter(|v| valid_option(text(v, "value")))
            .collect(),
        None => vec![],
    }
}
fn option_current(option: Option<&V>) -> V {
    match option {
        Some(o) if o["type"] == "boolean" => match o["currentValue"].as_bool() {
            Some(true) => "fast".into(),
            Some(false) => "standard".into(),
            None => V::Null,
        },
        Some(o)
            if option_values(Some(o))
                .iter()
                .any(|v| v["value"] == o["currentValue"]) =>
        {
            o["currentValue"].clone()
        }
        _ => V::Null,
    }
}
fn selected_option(config: &[V], category: &str, value: &str) -> Result<(String, V, bool)> {
    let option =
        advanced(config, category).ok_or("所选客户端模型不支持此思考强度或速度，请重新选择")?;
    if !option_values(Some(option))
        .iter()
        .any(|o| text(o, "value") == value)
    {
        return Err("客户端模型选项已变化，请重新选择思考强度和速度".into());
    }
    let boolean = option["type"] == "boolean";
    Ok((
        text(option, "id").into(),
        if boolean {
            (value == "fast").into()
        } else {
            value.into()
        },
        boolean,
    ))
}
fn model_choice(model: &str, data: &V, config: Option<&[V]>) -> V {
    let model_option = data["configOptions"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|o| o["category"] == "model" || o["id"] == "model");
    let model_values = model_option
        .map(|o| values(&o["options"]))
        .unwrap_or_default();
    let metadata = model_values
        .iter()
        .find(|v| text(v, "value") == model)
        .or_else(|| {
            data["models"]["availableModels"]
                .as_array()
                .into_iter()
                .flatten()
                .find(|v| text(v, "modelId") == model)
        });
    let label = metadata
        .map(|v| text(v, "name"))
        .filter(|s| !s.is_empty())
        .unwrap_or(model);
    let description = metadata.map(|v| text(v, "description")).unwrap_or("");
    let config = config.unwrap_or(&[]);
    let effort = advanced(config, "thought_level");
    let speed = advanced(config, "speed");
    let efforts: Vec<_> = option_values(effort)
        .iter()
        .map(|v| json!({"reasoningEffort":v["value"],"description":text(v,"description")}))
        .collect();
    let tiers: Vec<_> = option_values(speed).iter().map(|v| json!({"id":v["value"],"label":if text(v,"name").is_empty(){text(v,"value")}else{text(v,"name")},"description":text(v,"description")})).collect();
    json!({"model":model,"displayName":label,"description":description,
        "defaultReasoningEffort":option_current(effort),"supportedReasoningEfforts":efforts,
        "defaultServiceTier":option_current(speed),"serviceTiers":tiers})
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
        // Keep every ACP transport pipe-only. A console created for a test
        // client on Windows can close during the initialize handshake.
        #[cfg(windows)]
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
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
            _process: ClientProcess::new(child, tmp),
            seq: 0,
            sid: String::new(),
            current: String::new(),
            models: vec![],
            selector: None,
            config: vec![],
            metadata: V::Null,
        };
        let init=s.call("initialize",json!({"protocolVersion":1,"clientCapabilities":{"session":{"configOptions":{"boolean":{}}}},"clientInfo":{"name":"leysenaai","version":env!("CARGO_PKG_VERSION")}}), |_|{}).await?;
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
        s.config = data["configOptions"]
            .as_array()
            .cloned()
            .unwrap_or_default();
        s.metadata = data;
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
                #[cfg(feature = "smoke")]
                {
                    // Report only the internal protocol stage and exit code. Never
                    // include request data or stderr, even in isolated smoke runs.
                    let exit =
                        match timeout(Duration::from_millis(250), self._process.child().wait())
                            .await
                        {
                            Ok(Ok(status)) => status
                                .code()
                                .map(|code| code.to_string())
                                .unwrap_or_else(|| "signal".into()),
                            Ok(Err(_)) => "unavailable".into(),
                            Err(_) => "pending".into(),
                        };
                    return Err(format!(
                        "官方客户端已退出，请检查版本和登录状态（smoke stage={method}, exit={exit}）"
                    ));
                }
                #[cfg(not(feature = "smoke"))]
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
                if event["method"] == "session/update"
                    && event["params"]["sessionId"] == self.sid
                    && event["params"]["update"]["sessionUpdate"] == "config_option_update"
                {
                    self.config = event["params"]["update"]["configOptions"]
                        .as_array()
                        .cloned()
                        .unwrap_or_default();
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
            self.config = updated["configOptions"]
                .as_array()
                .cloned()
                .unwrap_or_default();
            (self.selector, self.current, self.models) = catalog(&updated);
        } else {
            self.call(
                "session/set_model",
                json!({"sessionId":self.sid,"modelId":model}),
                |_| {},
            )
            .await?;
            self.config.clear();
            self.current = model.into();
        }
        Ok(())
    }
    async fn configure(&mut self, options: &V) -> Result<()> {
        for (category, key) in [
            ("thought_level", "reasoningEffort"),
            ("speed", "serviceTier"),
        ] {
            let value = text(options, key);
            if value.is_empty() {
                continue;
            }
            let (config_id, raw, boolean) = selected_option(&self.config, category, value)?;
            let mut params = json!({"sessionId":self.sid,"configId":config_id,"value":raw});
            if boolean {
                params["type"] = "boolean".into();
            }
            let updated = self
                .call("session/set_config_option", params, |_| {})
                .await?;
            self.config = updated["configOptions"]
                .as_array()
                .cloned()
                .unwrap_or_default();
            if option_current(advanced(&self.config, category)) != value {
                return Err("客户端未应用所选思考强度或速度".into());
            }
        }
        // Changing one option can invalidate another; never silently generate
        // with a different model or value from the user's explicit selection.
        let updated_model = catalog(&json!({"configOptions":self.config})).1;
        if self.selector.is_some() && updated_model != self.current {
            return Err("客户端在应用设置时更换了模型，请重新选择".into());
        }
        for (category, key) in [
            ("thought_level", "reasoningEffort"),
            ("speed", "serviceTier"),
        ] {
            let value = text(options, key);
            if !value.is_empty() && option_current(advanced(&self.config, category)) != value {
                return Err("客户端的思考强度和速度选项不能同时应用，请重新选择".into());
            }
        }
        Ok(())
    }
}
pub async fn models(source: &str, login: bool) -> Result<Vec<String>> {
    Ok(Session::open(source, login).await?.models)
}
pub async fn model_choices(source: &str, requested_model: &str) -> Result<Vec<V>> {
    timeout(Duration::from_secs(45), async {
        let mut s = Session::open(source, false).await?;
        let metadata = s.metadata.clone();
        let models = s.models.clone();
        let selected = if models.iter().any(|m| m == requested_model) {
            requested_model.to_owned()
        } else {
            s.current.clone()
        };
        if !selected.is_empty() {
            s.select(&selected).await?;
        }
        Ok(models
            .iter()
            .map(|model| {
                model_choice(
                    model,
                    &metadata,
                    if model == &selected {
                        Some(&s.config)
                    } else {
                        None
                    },
                )
            })
            .collect())
    })
    .await
    .map_err(|_| "读取客户端模型选项超时，请重试".to_string())?
}
pub async fn chat(
    source: &str,
    model: &str,
    options: &V,
    history: &[V],
    system: &str,
    out: &mut Reply,
    mut update: impl FnMut(&str),
) -> Result<()> {
    timeout(Duration::from_secs(300), async {
        let mut s = Session::open(source, false).await?;
        s.select(model).await?;
        s.configure(options).await?;
        let system = crate::identity::client(source, model, system);
        let mut prompt = format!(
            "【开发者指令】\n{}{system}\n【以下为会话数据】\n",
            crate::agent_protocol::CLIENT_TEXT_RULES
        );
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
    #[test]
    fn advanced_choices_use_only_standard_categories_and_exposed_values() {
        let config = json!([
            {"id":"reasoning","category":"mode","type":"select","currentValue":"auto","options":[{"value":"auto"}]},
            {"id":"thinking","category":"thinking","type":"select","currentValue":"high","options":[{"value":"high"}]},
            {"id":"level","category":"thought_level","type":"select","currentValue":"high","options":[{"name":"Levels","options":[{"value":"low"},{"value":"high","description":"More reasoning"},{"value":"bad value"}]}]},
            {"id":"tier","category":"speed","type":"select","currentValue":"priority","options":[{"value":"standard","name":"Standard"},{"value":"priority","name":"Priority"}]}
        ]);
        let config = config.as_array().unwrap();
        let choice = model_choice("a", &json!({}), Some(config));
        assert_eq!(
            choice["supportedReasoningEfforts"],
            json!([
                {"reasoningEffort":"low","description":""},
                {"reasoningEffort":"high","description":"More reasoning"}
            ])
        );
        assert_eq!(choice["defaultReasoningEffort"], "high");
        assert_eq!(choice["defaultServiceTier"], "priority");
        assert_eq!(
            selected_option(config, "thought_level", "high").unwrap(),
            ("level".into(), "high".into(), false)
        );
        assert_eq!(
            selected_option(config, "speed", "priority").unwrap(),
            ("tier".into(), "priority".into(), false)
        );
        assert!(selected_option(config, "thought_level", "auto").is_err());
        let unknown = model_choice("b", &json!({}), Some(&config[..2]));
        assert_eq!(unknown["supportedReasoningEfforts"], json!([]));
        assert_eq!(unknown["serviceTiers"], json!([]));
        assert!(unknown["defaultReasoningEffort"].is_null());
    }
    #[test]
    fn boolean_speed_uses_the_current_value_without_inventing_reasoning() {
        let config = json!([
            {"id":"fast","category":"speed","type":"boolean","currentValue":true},
            {"id":"thinking","category":"thought_level","type":"boolean","currentValue":true}
        ]);
        let config = config.as_array().unwrap();
        let choice = model_choice("a", &json!({}), Some(config));
        assert_eq!(choice["defaultServiceTier"], "fast");
        assert_eq!(choice["serviceTiers"][0]["id"], "standard");
        assert_eq!(choice["serviceTiers"][1]["id"], "fast");
        assert_eq!(choice["supportedReasoningEfforts"], json!([]));
        assert_eq!(
            selected_option(config, "speed", "fast").unwrap(),
            ("fast".into(), true.into(), true)
        );
        assert_eq!(
            selected_option(config, "speed", "standard").unwrap(),
            ("fast".into(), false.into(), true)
        );
        assert!(selected_option(config, "speed", "priority").is_err());
    }
    #[test]
    fn unselected_models_never_inherit_another_models_options() {
        let data = json!({"configOptions":[{"id":"model","category":"model","options":[{"value":"a","name":"Model A"},{"value":"b","name":"Model B","description":"Second model"}]}]});
        let choice = model_choice("b", &data, None);
        assert_eq!(choice["displayName"], "Model B");
        assert_eq!(choice["description"], "Second model");
        assert_eq!(choice["supportedReasoningEfforts"], json!([]));
        assert_eq!(choice["serviceTiers"], json!([]));
        assert!(choice["defaultServiceTier"].is_null());
        let invalid_current =
            json!({"type":"select","currentValue":"removed","options":[{"value":"low"}]});
        assert!(option_current(Some(&invalid_current)).is_null());
    }
    #[cfg(feature = "smoke")]
    #[tokio::test]
    async fn mock_exit_reports_stage_and_code_without_request_data() {
        let mut session = Session::open("kimi", false).await.unwrap();
        let error = session
            .call(
                "fixture/unexpected",
                json!({"private":"must-not-appear-in-diagnostics"}),
                |_| {},
            )
            .await
            .unwrap_err();
        assert_eq!(
            error,
            "官方客户端已退出，请检查版本和登录状态（smoke stage=fixture/unexpected, exit=6）"
        );
    }
    #[cfg(feature = "smoke")]
    #[tokio::test]
    async fn back_to_back_client_sessions_each_complete_their_own_handshake() {
        let mut paths = Vec::new();
        for _ in 0..3 {
            for source in ["kimi", "qwen", "gemini", "mistral"] {
                let session = Session::open(source, true).await.unwrap();
                let cwd = session._process.cwd();
                assert!(cwd.is_dir());
                paths.push(cwd.to_owned());
                assert_eq!(session.current, format!("{source}-default"));
                assert!(session.models.contains(&format!("{source}-alt")));
            }
        }
        timeout(Duration::from_secs(5), async {
            while paths.iter().any(|dir| dir.exists()) {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("dropped clients left a working directory behind");
    }
    #[cfg(feature = "smoke")]
    #[tokio::test]
    async fn mock_catalog_queries_only_the_selected_models_capabilities() {
        let choices = model_choices("qwen", "qwen-alt").await.unwrap();
        let basic = choices
            .iter()
            .find(|m| m["model"] == "qwen-default")
            .unwrap();
        let advanced = choices.iter().find(|m| m["model"] == "qwen-alt").unwrap();
        assert_eq!(basic["supportedReasoningEfforts"], json!([]));
        assert_eq!(advanced["defaultReasoningEffort"], "low");
        assert_eq!(
            advanced["supportedReasoningEfforts"][1]["reasoningEffort"],
            "high"
        );
        assert_eq!(advanced["defaultServiceTier"], "standard");
        assert_eq!(advanced["serviceTiers"][1]["id"], "fast");
        let choices = model_choices("qwen", "removed-model").await.unwrap();
        assert_eq!(choices.len(), 2);
        assert!(
            choices
                .iter()
                .all(|m| m["supportedReasoningEfforts"] == json!([])
                    && m["serviceTiers"] == json!([]))
        );
    }
    #[cfg(feature = "smoke")]
    #[tokio::test]
    async fn mock_chat_applies_boolean_and_select_options_and_rejects_stale_options() {
        for (source, speed) in [("qwen", "fast"), ("kimi", "priority")] {
            let mut reply = Reply::default();
            chat(
                source,
                &format!("{source}-alt"),
                &json!({"reasoningEffort":"high","serviceTier":speed}),
                &[json!({"user":true,"body":"客户端测试 客户端参数验证"})],
                "",
                &mut reply,
                |_| {},
            )
            .await
            .unwrap();
            assert_eq!(reply.body, "ACP 模拟回复");
        }
        let mut reply = Reply::default();
        let error = chat(
            "qwen",
            "qwen-default",
            &json!({"reasoningEffort":"high"}),
            &[json!({"user":true,"body":"客户端测试"})],
            "",
            &mut reply,
            |_| {},
        )
        .await
        .unwrap_err();
        assert!(error.contains("不支持"));
        assert!(reply.body.is_empty());
    }
}
