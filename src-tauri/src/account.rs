//! ChatGPT account access is delegated to the installed Codex app-server.
//! No browser cookies or credentials are read by the app.
mod failure;
#[cfg(all(test, feature = "smoke"))]
mod recovery_tests;
mod turn;

use crate::{
    model::Reply,
    store::{err, text, Result},
};
use failure::Failure;
use serde_json::{json, Value as V};
use std::{
    collections::{BTreeMap, VecDeque},
    path::{Path, PathBuf},
    process::Stdio,
    sync::Mutex,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines},
    process::{Child, ChildStdin, ChildStdout, Command},
    time::{timeout, Duration},
};

// Login and logout run in a different process. A warm app-server can retain
// the old identity in memory, even after the on-disk login has changed.
static LOGINS: Mutex<BTreeMap<PathBuf, u64>> = Mutex::new(BTreeMap::new());

fn generation(home: Option<&Path>) -> u64 {
    let logins = LOGINS.lock().unwrap_or_else(|e| e.into_inner());
    home.and_then(|path| logins.get(path))
        .copied()
        .unwrap_or_default()
}

pub(super) fn login_changed(home: Option<&Path>) {
    if let Some(path) = home {
        let mut logins = LOGINS.lock().unwrap_or_else(|e| e.into_inner());
        *logins.entry(path.to_owned()).or_default() += 1;
    }
}

pub(super) struct Session {
    home: Option<PathBuf>,
    generation: u64,
    _process: ClientProcess,
    input: ChildStdin,
    lines: Lines<BufReader<ChildStdout>>,
    seq: i32,
    early: VecDeque<V>,
}

/// Keep a CLI's private working directory alive until the process releases it.
/// This guard also runs when initialization fails or a request is cancelled.
pub(super) struct ClientProcess(Option<(Child, tempfile::TempDir)>);

impl ClientProcess {
    pub(super) fn new(child: Child, cwd: tempfile::TempDir) -> Self {
        Self(Some((child, cwd)))
    }

    #[cfg(feature = "smoke")]
    pub(super) fn child(&mut self) -> &mut Child {
        &mut self.0.as_mut().unwrap().0
    }

    #[cfg(all(test, feature = "smoke"))]
    fn id(&self) -> Option<u32> {
        self.0.as_ref()?.0.id()
    }

    #[cfg(all(test, feature = "smoke"))]
    pub(super) fn cwd(&self) -> &Path {
        self.0.as_ref().unwrap().1.path()
    }
}

impl Drop for ClientProcess {
    fn drop(&mut self) {
        let Some((mut child, cwd)) = self.0.take() else {
            return;
        };
        // kill_on_drop initiates termination but does not wait. Windows keeps
        // the current directory locked until the process has actually exited.
        let _ = child.start_kill();
        if !matches!(child.try_wait(), Ok(Some(_))) {
            tauri::async_runtime::spawn(async move {
                let _ = timeout(Duration::from_secs(3), child.wait()).await;
                drop(cwd);
            });
        }
    }
}

pub(super) fn member_root(db: &Path) -> Result<PathBuf> {
    let root = db.with_file_name("MemberProfiles");
    if root.is_symlink() {
        return Err("账号目录不能指向链接".into());
    }
    std::fs::create_dir_all(&root).map_err(err)?;
    Ok(root)
}
pub fn scope(db: &Path, id: &str) -> Result<Option<PathBuf>> {
    if id.is_empty() {
        return Ok(None);
    }
    let uuid = uuid::Uuid::parse_str(id).map_err(|_| "无效的连接编号")?;
    let dir = member_root(db)?.join(uuid.to_string());
    if dir.is_symlink() {
        return Err("账号目录不能指向链接".into());
    }
    std::fs::create_dir_all(&dir).map_err(err)?;
    Ok(Some(dir))
}
// Finder-launched apps do not inherit the terminal's nvm/Homebrew PATH.
// Keep the npm launcher and its node runtime together without running a shell.
#[cfg(all(target_os = "macos", any(test, not(feature = "smoke"))))]
fn mac_cli(path: &std::ffi::OsStr, home: Option<&Path>, program: &str) -> Option<PathBuf> {
    let mut dirs: Vec<_> = std::env::split_paths(path)
        .filter(|dir| dir.is_absolute())
        .collect();
    if let Some(home) = home {
        let versions = home.join(".nvm/versions/node");
        let mut installed: Vec<_> = std::fs::read_dir(versions)
            .into_iter()
            .flatten()
            .flatten()
            .filter_map(|entry| {
                let name = entry.file_name();
                let version = name
                    .to_str()?
                    .strip_prefix('v')?
                    .split('.')
                    .map(str::parse::<u32>)
                    .collect::<std::result::Result<Vec<_>, _>>()
                    .ok()?;
                let bin = entry.path().join("bin");
                (version.len() == 3 && bin.join("node").is_file()).then_some((version, bin))
            })
            .collect();
        installed.sort_by(|a, b| b.0.cmp(&a.0));
        dirs.extend(installed.into_iter().map(|(_, bin)| bin));
        dirs.push(home.join(".local/bin"));
        dirs.push(home.join(".antigravity/bin"));
    }
    dirs.extend(
        [
            "/opt/homebrew/bin",
            "/usr/local/bin",
            "/Applications/Codex.app/Contents/Resources",
        ]
        .map(PathBuf::from),
    );
    dirs.into_iter()
        .map(|d| d.join(program))
        .find(|p| p.is_file())
}
#[cfg(not(feature = "smoke"))]
pub(super) fn installed(program: &str) -> Command {
    #[cfg(all(target_os = "macos", not(feature = "smoke")))]
    {
        let path = std::env::var_os("PATH").unwrap_or_default();
        let bin = mac_cli(&path, std::env::home_dir().as_deref(), program)
            .unwrap_or_else(|| PathBuf::from(program));
        let mut cmd = Command::new(&bin);
        if let Some(dir) = bin.parent().filter(|d| d.is_absolute()) {
            if let Ok(full) = std::env::join_paths(
                std::iter::once(dir.to_owned()).chain(std::env::split_paths(&path)),
            ) {
                cmd.env("PATH", full);
            }
        }
        cmd
    }
    #[cfg(windows)]
    {
        crate::cli::installed(program)
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        Command::new(program)
    }
}
fn codex(home: Option<&Path>) -> Command {
    #[cfg(not(feature = "smoke"))]
    let mut cmd = installed("codex");
    #[cfg(feature = "smoke")]
    let mut cmd = {
        let mut cmd = Command::new("node");
        cmd.args([
            "--input-type=commonjs",
            "-e",
            include_str!("../../tests/mock-codex.cjs"),
            "--",
        ]);
        cmd
    };
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    if let Some(path) = home {
        cmd.env("CODEX_HOME", path).env_remove("CODEX_ACCESS_TOKEN");
    }
    cmd.kill_on_drop(true)
        .stderr(Stdio::null())
        .env_remove("OPENAI_API_KEY")
        .env_remove("CODEX_API_KEY");
    cmd
}
impl Session {
    async fn open(home: Option<&Path>) -> Result<Self> {
        let generation = generation(home);
        let dir = tempfile::tempdir().map_err(err)?;
        let mut child = codex(home)
            .args([
                "app-server",
                "--listen",
                "stdio://",
                "-c",
                "features.shell_tool=false",
                "-c",
                "features.apps=false",
                "-c",
                "web_search=\"disabled\"",
                // Each tool round creates an ephemeral thread. With the built-in
                // provider, an unavailable WebSocket is retried again for every
                // thread before HTTP fallback. Use the same managed ChatGPT
                // authentication and endpoint with HTTP streaming from the start.
                "-c",
                "model_provider=\"leysena_chatgpt_http\"",
                "-c",
                "model_providers.leysena_chatgpt_http={name=\"OpenAI\",wire_api=\"responses\",requires_openai_auth=true,supports_websockets=false,supports_standalone_web_search=true}",
            ])
            .current_dir(dir.path())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .map_err(|error| match error.kind() {
                std::io::ErrorKind::NotFound => "未找到官方 Codex CLI，请安装后重试",
                std::io::ErrorKind::PermissionDenied => "无法启动 Codex CLI，请检查程序的运行权限",
                _ => "Codex CLI 启动失败，请检查安装是否完整后重试",
            })?;
        let mut s = Self {
            home: home.map(Path::to_owned),
            generation,
            input: child.stdin.take().ok_or("无法打开 Codex")?,
            lines: BufReader::new(child.stdout.take().ok_or("无法读取 Codex")?).lines(),
            _process: ClientProcess::new(child, dir),
            seq: 0,
            early: VecDeque::new(),
        };
        s.request("initialize",json!({"clientInfo":{"name":"leysena_desktop","title":"LeysenaAI","version":env!("CARGO_PKG_VERSION")},"capabilities":{"experimentalApi":true}})).await?;
        s.write(json!({"method":"initialized","params":{}})).await?;
        Ok(s)
    }
    async fn write(&mut self, v: V) -> Result<()> {
        self.input
            .write_all(format!("{v}\n").as_bytes())
            .await
            .map_err(err)
    }
    async fn next_message(&mut self) -> std::result::Result<V, Failure> {
        let line = self
            .lines
            .next_line()
            .await
            .map_err(|_| Failure::Disconnected)?
            .ok_or(Failure::Disconnected)?;
        serde_json::from_str(&line).map_err(|_| Failure::InvalidResponse)
    }
    pub(super) async fn read(&mut self) -> Result<V> {
        if let Some(event) = self.early.pop_front() {
            return Ok(event);
        }
        self.next_message()
            .await
            .map_err(|e| e.message("notification"))
    }
    pub(super) async fn request(&mut self, method: &str, params: V) -> Result<V> {
        self.rpc(method, params)
            .await
            .map_err(|e| e.message(method))
    }
    async fn rpc(&mut self, method: &str, params: V) -> std::result::Result<V, Failure> {
        self.seq += 1;
        let mut early_bytes: usize = 0;
        self.early.clear();
        self.write(json!({"id":self.seq,"method":method,"params":params}))
            .await
            .map_err(|_| Failure::Disconnected)?;
        loop {
            let mut r = self.next_message().await?;
            if r["id"] == self.seq && r["method"].is_null() {
                if !r["error"].is_null() {
                    return Err(Failure::from_error(&r["error"]));
                }
                return r
                    .get_mut("result")
                    .map(V::take)
                    .ok_or(Failure::InvalidResponse);
            }
            // Notifications and acknowledgements share stdout. A quick turn
            // can finish while we are still waiting for its JSON-RPC ID.
            let event = text(&r, "method");
            if (method == "turn/start"
                && (!r["id"].is_null() && !event.is_empty()
                    || matches!(
                        event,
                        "error"
                            | "item/started"
                            | "item/agentMessage/delta"
                            | "item/completed"
                            | "turn/completed"
                            | "thread/tokenUsage/updated"
                    )))
                || (method == "account/login/start" && event == "account/login/completed")
            {
                early_bytes = early_bytes.saturating_add(r.to_string().len());
                if self.early.len() >= 4096 || early_bytes > 8 * 1024 * 1024 {
                    return Err(Failure::InvalidResponse);
                }
                self.early.push_back(r);
            }
        }
    }

    // Only the read-only handshake can be replayed. Never repeat a sign-in,
    // credit consumption, thread/start or turn/start after a lost response.
    pub(super) async fn connect(home: Option<&Path>, previous: Option<Self>) -> Result<(Self, V)> {
        let mut cached = previous.filter(|s| {
            home.is_some() && s.home.as_deref() == home && s.generation == generation(home)
        });
        let mut backoff = [750, 2500].into_iter();
        loop {
            let mut session = match cached.take() {
                Some(session) => session,
                None => timeout(Duration::from_secs(10), Self::open(home))
                    .await
                    .map_err(|_| "启动 Codex 超时，请重试")??,
            };
            let result = timeout(
                Duration::from_secs(15),
                session.rpc("account/read", json!({"refreshToken":false})),
            )
            .await
            .unwrap_or(Err(Failure::Network));
            match result {
                Ok(mut data) => {
                    let account = data
                        .get_mut("account")
                        .ok_or("Codex 返回的账号信息格式不兼容")?
                        .take();
                    return Ok((session, account));
                }
                Err(e) if !e.transient() => return Err(e.message("account/read")),
                Err(e) => {
                    drop(session);
                    let Some(delay) = backoff.next() else {
                        return Err(format!("已重试 2 次，{}", e.message("account/read")));
                    };
                    // Avoid having all children reconnect simultaneously.
                    let jitter = u64::from(uuid::Uuid::new_v4().as_bytes()[0]);
                    tokio::time::sleep(Duration::from_millis(delay + jitter)).await;
                }
            }
        }
    }

    pub(super) async fn member(home: Option<&Path>, previous: Option<Self>) -> Result<(Self, V)> {
        let (session, account) = Self::connect(home, previous).await?;
        if account["type"] != "chatgpt" {
            return Err("请先使用 ChatGPT 账号登录 Codex".into());
        }
        Ok((session, account))
    }
    // Keep the server's visible default first. Older CLI versions may omit isDefault.
    pub(super) async fn model_choices(&mut self) -> Result<Vec<V>> {
        let mut models = Vec::new();
        let mut cursor = V::Null;
        for _ in 0..10 {
            let page = self
                .request("model/list", json!({"limit":100,"cursor":cursor}))
                .await?;
            for item in page["data"].as_array().into_iter().flatten() {
                let name = text(item, "model");
                if item["hidden"] == true
                    || !crate::model::valid_model(name)
                    || models.iter().any(|s: &V| text(s, "model") == name)
                {
                    continue;
                }
                let choice = model_choice(item);
                if item["isDefault"] == true {
                    models.insert(0, choice)
                } else {
                    models.push(choice)
                }
            }
            cursor = page["nextCursor"].clone();
            if !cursor.is_string() || cursor == "" {
                break;
            }
        }
        Ok(models)
    }
    pub(super) async fn models(&mut self) -> Result<Vec<String>> {
        Ok(self
            .model_choices()
            .await?
            .iter()
            .map(|m| text(m, "model").to_owned())
            .collect())
    }
}

// Keep capability values supplied by Codex. A catalog may add new efforts or tiers
// without requiring LeysenaAI to invent or maintain its own model list.
fn model_choice(item: &V) -> V {
    let efforts: Vec<V> = item["supportedReasoningEfforts"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|e| crate::model::valid_option(text(e, "reasoningEffort")))
        .map(
            |e| json!({"reasoningEffort":e["reasoningEffort"],"description":text(e,"description")}),
        )
        .collect();
    let default_tier = text(item, "defaultServiceTier");
    let mut tiers: Vec<V> = vec![];
    let mut add_tier = |id: &str, label: &str, description: &str| {
        if !crate::model::valid_option(id) {
            return;
        }
        let tier =
            json!({"id":id,"label":if label.is_empty(){id}else{label},"description":description});
        if let Some(existing) = tiers
            .iter_mut()
            .find(|t| text(t, "id").eq_ignore_ascii_case(id))
        {
            // Keep the server's exact identifier, preferring the spelling of its
            // declared default when equivalent IDs appear more than once.
            if id == default_tier && text(existing, "id") != default_tier {
                *existing = tier;
            }
        } else {
            tiers.push(tier);
        }
    };
    // Codex deprecates additionalSpeedTiers in favor of serviceTiers. Do not
    // merge their IDs: an old `fast` alias can describe a new `priority` tier.
    if let Some(structured) = item["serviceTiers"]
        .as_array()
        .filter(|tiers| !tiers.is_empty())
    {
        for tier in structured {
            add_tier(
                text(tier, "id"),
                text(tier, "name"),
                text(tier, "description"),
            );
        }
    } else {
        for tier in item["additionalSpeedTiers"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(V::as_str)
        {
            add_tier(tier, tier, "");
        }
    }
    let default_tier = tiers
        .iter()
        .find(|t| text(t, "id").eq_ignore_ascii_case(default_tier))
        .map(|t| t["id"].clone())
        .unwrap_or_else(|| {
            if crate::model::valid_option(default_tier) {
                default_tier.into()
            } else {
                V::Null
            }
        });
    json!({"model":item["model"],"displayName":if text(item,"displayName").is_empty(){text(item,"model")}else{text(item,"displayName")},
        "description":text(item,"description"),"isDefault":item["isDefault"]==true,
        "defaultReasoningEffort":item["defaultReasoningEffort"],"supportedReasoningEfforts":efforts,
        "serviceTiers":tiers,"defaultServiceTier":default_tier})
}

fn turn_options(choice: &V, options: &V) -> Result<V> {
    let effort = text(options, "reasoningEffort");
    if !effort.is_empty()
        && !choice["supportedReasoningEfforts"]
            .as_array()
            .into_iter()
            .flatten()
            .any(|e| text(e, "reasoningEffort") == effort)
    {
        return Err("所选模型不支持此思考强度，请在聊天框重新选择".into());
    }
    let tier = text(options, "serviceTier");
    if !tier.is_empty()
        && tier != "default"
        && !choice["serviceTiers"]
            .as_array()
            .into_iter()
            .flatten()
            .any(|t| text(t, "id") == tier)
    {
        return Err("所选模型不支持此速度，请在聊天框重新选择".into());
    }
    let mut out = json!({"model":choice["model"]});
    let effort = if effort.is_empty() {
        text(choice, "defaultReasoningEffort")
    } else {
        effort
    };
    if !effort.is_empty() {
        out["effort"] = effort.into();
    }
    let tier = if tier.is_empty() {
        text(choice, "defaultServiceTier")
    } else {
        tier
    };
    out["serviceTier"] = if tier.is_empty() { "default" } else { tier }.into();
    Ok(out)
}
pub async fn account(a: &V, path: &Path) -> Result<V> {
    let home = scope(path, text(a, "localProfile"))?;
    if text(a, "op") == "memberLogout" {
        if home.is_none() || a["confirmed"] != true {
            return Err("仅能退出所选连接的独立账号".into());
        }
        let status = timeout(
            Duration::from_secs(45),
            codex(home.as_deref())
                .arg("logout")
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .status(),
        )
        .await
        .map_err(|_| "退出超时")?
        .map_err(err)?;
        if !status.success() {
            return Err("退出登录失败".into());
        }
        login_changed(home.as_deref());
        return Ok(V::Null);
    }
    if text(a, "op") == "login" {
        let status = timeout(
            Duration::from_secs(300),
            codex(home.as_deref())
                .arg("login")
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .status(),
        )
        .await
        .map_err(|_| "登录超时")?
        .map_err(|_| "无法启动 Codex CLI")?;
        if !status.success() {
            return Err("未完成登录".into());
        }
        login_changed(home.as_deref());
    }
    timeout(Duration::from_secs(40), async {
        let (mut s, user) = Session::member(home.as_deref(), None).await?;
        if a["op"] == "memberModels" {
            if user != a["account"] {
                return Err("会员账号已更改，请重新读取额度".into());
            }
            return Ok(json!(s.models().await?));
        }
        let limits = s.request("account/rateLimits/read", json!({})).await?;
        if text(a, "op") == "resetQuota" {
            if user != a["account"]
                || a["snapshot"] != limits
                || limits["rateLimitResetCredits"]["availableCount"]
                    .as_i64()
                    .unwrap_or(0)
                    < 1
                || a["confirm"] != true
            {
                return Err("账号或额度已变更，请刷新后确认".into());
            }
            let key = uuid::Uuid::parse_str(text(a, "requestId")).map_err(err)?;
            s.request(
                "account/rateLimitResetCredit/consume",
                json!({"idempotencyKey":key.to_string()}),
            )
            .await?;
            return Ok(V::Null);
        }
        Ok(json!({"account":user,"limits":limits}))
    })
    .await
    .map_err(|_| "获取会员额度超时".to_string())?
}

// Keep the model and options tied to the identity checked on each request.
// This view never carries the profile's API key into a Codex session.
#[derive(Clone, Copy)]
pub(super) struct Member<'a> {
    home: Option<&'a Path>,
    expected: &'a str,
    model: &'a str,
    options: &'a V,
}

impl<'a> Member<'a> {
    pub(super) fn new(
        home: Option<&'a Path>,
        expected: &'a str,
        profile: &'a crate::model::Profile,
    ) -> Self {
        Self {
            home,
            expected,
            model: &profile.model,
            options: &profile.options,
        }
    }
}

// A local app-server should acknowledge each startup RPC promptly. The
// longer generation deadline still applies after turn/start is accepted.
const START_ACK: Duration = Duration::from_secs(if cfg!(all(test, feature = "smoke")) {
    2
} else {
    30
});

// A project can keep its isolated transport warm. No prompts, model choices or
// authorization checks are shared between steps or between sibling tasks.
pub(super) async fn chat(
    mut slot: Option<&mut Option<Session>>,
    member: Member<'_>,
    search: bool,
    history: &[V],
    system: &str,
    out: &mut Reply,
    mut update: impl FnMut(&str),
) -> Result<()> {
    let Member {
        home,
        expected,
        model,
        options,
    } = member;
    let previous = slot.as_deref_mut().and_then(Option::take);
    let (mut session, thread) = timeout(Duration::from_secs(300), async {
        let (mut session, account) = Session::member(home, previous).await?;
        if expected.is_empty() || text(&account, "email") != expected {
            return Err("ChatGPT 账号已变化，请在模型中心重新绑定".to_owned());
        }
        let choices = timeout(START_ACK, session.model_choices())
            .await
            .map_err(|_| "读取会员模型列表超时，本轮消息尚未提交，请检查连接后重试。")??;
        let choice = choices.iter().find(|m| text(m, "model") == model)
            .ok_or("此账号当前不可用所选模型，请在聊天框重新选择")?;
        let mut turn = turn_options(choice, options)?;
        let system = crate::identity::account(model, system);
        let instruction = if search {
            "仅使用联网搜索工具检索并附来源，禁止其他工具、读取本地文件或执行命令。"
        } else {
            crate::agent_protocol::CLIENT_TEXT_RULES
        };
        let start = session.request("thread/start", json!({
            "model":model, "sandbox":"read-only", "approvalPolicy":"never", "ephemeral":true,
            "config":{"web_search":if search{"live"}else{"disabled"},"features.shell_tool":false},
            "developerInstructions":format!("{instruction}{system}")
        }));
        let result = timeout(START_ACK, start)
            .await
            .map_err(|_| "创建会员会话超时，本轮消息尚未提交，请检查连接后重试。")??;
        let thread = text(&result["thread"], "id");
        if thread.is_empty() {
            return Err("Codex 未返回有效的会话编号".into());
        }

        let mut input = vec![];
        for m in history {
            let mut data = format!("{}：{}", if m["user"] == true { "用户" } else { "助手" }, text(m,"body"));
            for f in m["files"].as_array().into_iter().flatten() {
                data.push_str(&format!("\n{}:\n{}", text(f,"name"), text(f,"text")));
            }
            input.push(json!({"type":"text", "text":data, "text_elements":[]}));
            for i in m["images"].as_array().into_iter().flatten() {
                input.push(json!({"type":"image","url":format!("data:{};base64,{}",text(i,"mediaType"),text(i,"data"))}));
            }
        }
        turn["threadId"] = thread.into();
        turn["input"] = json!(input);
        turn["sandboxPolicy"] = json!({"type":"readOnly","networkAccess":false});
        turn["approvalPolicy"] = "never".into();
        if session.generation != generation(home) {
            return Err("ChatGPT 登录状态已变更，请重试".into());
        }
        // The server may already have accepted this turn. Drop this session
        // on timeout and never resubmit a potentially billable operation.
        let started = timeout(START_ACK, session.request("turn/start",turn))
            .await
            .map_err(|_| "等待会员服务确认请求超时，无法确定是否已受理，未自动重发。")??;
        let turn_id = text(&started["turn"],"id");
        let mut response = turn::Turn::default();
        loop {
            let event = session.read().await?;
            if response.event(&event, thread, turn_id, out, &mut update)? {
                if search { response.verify_search()?; }
                return Ok((session, thread.to_owned()));
            }
        }
    }).await.map_err(|_| "会员服务超时，请检查网络或代理后重试")??;

    // An older CLI may not support unsubscribe. Discard its process without
    // turning a successfully completed operation into a failed one.
    if let (Some(slot), Some(_)) = (slot, home) {
        let release = session.request("thread/unsubscribe", json!({"threadId":thread}));
        if matches!(timeout(Duration::from_secs(2), release).await, Ok(Ok(_))) {
            *slot = Some(session);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn structured_speed_catalog_replaces_legacy_aliases() {
        let choice = model_choice(&json!({"model":"model-a",
            "serviceTiers":[
                {"id":"priority","name":"Fast","description":"Faster processing"},
                {"id":"flex","name":"Flexible","description":"Lower cost"}],
            "additionalSpeedTiers":["fast","legacy-only"],"defaultServiceTier":"priority"}));
        assert_eq!(
            choice["serviceTiers"],
            json!([
            {"id":"priority","label":"Fast","description":"Faster processing"},
            {"id":"flex","label":"Flexible","description":"Lower cost"}])
        );
        assert_eq!(choice["defaultServiceTier"], "priority");
        assert_eq!(
            turn_options(&choice, &json!({"serviceTier":"priority"})).unwrap()["serviceTier"],
            "priority"
        );
        assert!(turn_options(&choice, &json!({"serviceTier":"fast"})).is_err());
    }

    #[test]
    fn speed_catalog_deduplicates_ids_and_retains_default_spelling() {
        let choice = model_choice(&json!({"model":"model-a",
            "serviceTiers":[
                {"id":"Fast","name":"Fast"},
                {"id":"fast","name":"Fast canonical"},
                {"id":"fast","name":"Duplicate"},
                {"id":"flex","name":"Flexible"}],
            "defaultServiceTier":"fast"}));
        assert_eq!(choice["serviceTiers"].as_array().unwrap().len(), 2);
        assert_eq!(choice["serviceTiers"][0]["id"], "fast");
        assert_eq!(choice["serviceTiers"][0]["label"], "Fast canonical");
        assert_eq!(choice["defaultServiceTier"], "fast");
        let choice = model_choice(
            &json!({"serviceTiers":[{"id":"priority","name":"Fast"}],"defaultServiceTier":"PRIORITY"}),
        );
        assert_eq!(choice["defaultServiceTier"], "priority");
    }

    #[test]
    fn legacy_speed_catalog_remains_available_without_structured_tiers() {
        for structured in [V::Null, json!([])] {
            let choice = model_choice(&json!({"model":"model-a","serviceTiers":structured,
                "additionalSpeedTiers":["fast","FAST","fast","flex","bad tier",""],
                "defaultServiceTier":"FAST"}));
            assert_eq!(
                choice["serviceTiers"],
                json!([
                {"id":"FAST","label":"FAST","description":""},
                {"id":"flex","label":"flex","description":""}])
            );
            assert_eq!(choice["defaultServiceTier"], "FAST");
        }
        let choice =
            model_choice(&json!({"additionalSpeedTiers":["fast"],"defaultServiceTier":"default"}));
        assert_eq!(choice["serviceTiers"][0]["id"], "fast");
        assert_eq!(choice["defaultServiceTier"], "default");
    }

    #[test]
    fn member_options_follow_catalog_and_reject_stale_values() {
        let choice = model_choice(&json!({"model":"model-a","defaultReasoningEffort":"ultra",
            "supportedReasoningEfforts":[{"reasoningEffort":"ultra","description":"深度思考"}],
            "serviceTiers":[{"id":"fast","name":"快速","description":"加速服务"}],
            "additionalSpeedTiers":["fast"],"defaultServiceTier":"default"}));
        assert_eq!(choice["displayName"], "model-a");
        assert_eq!(choice["serviceTiers"].as_array().unwrap().len(), 1);
        assert_eq!(choice["serviceTiers"][0]["label"], "快速");
        assert_eq!(
            turn_options(
                &choice,
                &json!({"reasoningEffort":"ultra","serviceTier":"fast"})
            )
            .unwrap(),
            json!({"model":"model-a","effort":"ultra","serviceTier":"fast"})
        );
        assert_eq!(
            turn_options(&choice, &json!({"reasoningEffort":"","serviceTier":null})).unwrap(),
            json!({"model":"model-a","effort":"ultra","serviceTier":"default"})
        );
        assert!(turn_options(&choice, &json!({"reasoningEffort":"high"})).is_err());
        assert!(turn_options(&choice, &json!({"serviceTier":"priority"})).is_err());
    }
    #[cfg(target_os = "macos")]
    #[test]
    fn finder_can_locate_codex_in_nvm() {
        let home = tempfile::tempdir().unwrap();
        let dir = home.path().join(".nvm/versions/node");
        for version in ["v18.2.0", "v24.9.1", "v24.22.2"] {
            let bin = dir.join(version).join("bin");
            std::fs::create_dir_all(&bin).unwrap();
            std::fs::write(bin.join("node"), "").unwrap();
            std::fs::write(bin.join("codex"), "").unwrap();
        }
        assert_eq!(
            mac_cli(
                std::ffi::OsStr::new("/usr/bin:/bin"),
                Some(home.path()),
                "codex"
            ),
            Some(dir.join("v24.22.2/bin/codex"))
        );
    }
    #[test]
    fn isolated_signin_scope_is_derived_only_from_uuids() {
        let temp = tempfile::tempdir().unwrap();
        let db = temp.path().join("workspace.sqlite3");
        assert!(scope(&db, "").unwrap().is_none());
        assert!(scope(&db, "../other").is_err());
        let a = scope(&db, &crate::store::id()).unwrap().unwrap();
        let b = scope(&db, &crate::store::id()).unwrap().unwrap();
        assert_ne!(a, b);
        assert!(a.starts_with(temp.path().join("MemberProfiles")));
    }
}
