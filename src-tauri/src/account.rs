//! ChatGPT account access is delegated to the installed Codex app-server.
//! No browser cookies or credentials are read by the app.
use crate::{
    model::Reply,
    store::{err, text, Result},
};
use serde_json::{json, Value as V};
use std::process::Stdio;
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines},
    process::{Child, ChildStdin, ChildStdout, Command},
    time::{timeout, Duration},
};
struct Session {
    _process: Child,
    _cwd: tempfile::TempDir,
    input: ChildStdin,
    lines: Lines<BufReader<ChildStdout>>,
    seq: i32,
}
use std::path::{Path, PathBuf};
pub fn scope(db: &Path, id: &str) -> Result<Option<PathBuf>> {
    if id.is_empty() {
        return Ok(None);
    }
    let uuid = uuid::Uuid::parse_str(id).map_err(|_| "无效的连接编号")?;
    let dir = db.with_file_name("MemberProfiles").join(uuid.to_string());
    if dir.is_symlink() || dir.parent().is_some_and(|v| v.is_symlink()) {
        return Err("账号目录不能指向链接".into());
    }
    std::fs::create_dir_all(&dir).map_err(err)?;
    Ok(Some(dir))
}
fn codex(home: Option<&Path>) -> Command {
    let mut cmd = Command::new(if cfg!(windows) { "codex.exe" } else { "codex" });
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    if let Some(path) = home {
        cmd.env("CODEX_HOME", path);
    }
    cmd.kill_on_drop(true)
        .stderr(Stdio::null())
        .env_remove("OPENAI_API_KEY")
        .env_remove("CODEX_API_KEY");
    cmd
}
impl Session {
    async fn open(home: Option<&Path>) -> Result<Self> {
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
            ])
            .current_dir(dir.path())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .map_err(|_| "找不到 Codex，请先安装官方 Codex CLI 并确保可从 PATH 启动")?;
        let mut s = Self {
            input: child.stdin.take().ok_or("无法打开 Codex")?,
            lines: BufReader::new(child.stdout.take().ok_or("无法读取 Codex")?).lines(),
            _process: child,
            _cwd: dir,
            seq: 0,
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
    async fn read(&mut self) -> Result<V> {
        let line = self
            .lines
            .next_line()
            .await
            .map_err(err)?
            .ok_or("Codex 已结束，请检查版本和登录状态")?;
        serde_json::from_str(&line).map_err(|_| "Codex 返回格式不兼容".into())
    }
    async fn request(&mut self, method: &str, params: V) -> Result<V> {
        self.seq += 1;
        self.write(json!({"id":self.seq,"method":method,"params":params}))
            .await?;
        loop {
            let r = self.read().await?;
            if r["id"] == self.seq && r["method"].is_null() {
                if !r["error"].is_null() {
                    return Err(format!("Codex 未受理 {method}，请确认账号与版本"));
                }
                return Ok(r["result"].clone());
            }
        }
    }
    async fn account(&mut self) -> Result<V> {
        let r = self
            .request("account/read", json!({"refreshToken":false}))
            .await?;
        if r["account"]["type"] != "chatgpt" {
            return Err("请先使用 ChatGPT 账号登录 Codex".into());
        }
        Ok(r["account"].clone())
    }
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
    }
    timeout(Duration::from_secs(40), async {
        let mut s = Session::open(home.as_deref()).await?;
        let user = s.account().await?;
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
pub async fn chat(
    home: Option<&Path>,
    expected: &str,
    model: &str,
    history: &[V],
    system: &str,
    out: &mut Reply,
    mut update: impl FnMut(&str),
) -> Result<()> {
    timeout(Duration::from_secs(300),async{
 let mut s=Session::open(home).await?;
 let account=s.account().await?;
 if expected.is_empty()||text(&account,"email")!=expected{return Err("ChatGPT 账号已变化，请在模型中心重新绑定".into())}
 let r=s.request("thread/start",json!({"model":model,"sandbox":"read-only","approvalPolicy":"never","ephemeral":true,"developerInstructions":format!("仅返回文本回答，禁止调用任何工具、读取文件或执行命令。{system}")})).await?;
 let thread=&r["thread"]["id"];
 let mut input=vec![];
 for m in history{
  let mut data=format!("{}：{}",if m["user"]==true{"用户"}else{"助手"},text(m,"body"));
  for f in m["files"].as_array().into_iter().flatten(){data.push_str(&format!("\n{}:\n{}",text(f,"name"),text(f,"text")))}
  input.push(json!({"type":"text","text":data,"text_elements":[]}));
  for i in m["images"].as_array().into_iter().flatten(){input.push(json!({"type":"image","url":format!("data:{};base64,{}",text(i,"mediaType"),text(i,"data"))}))}
 }
 s.request("turn/start",json!({"threadId":thread,"input":input,"sandboxPolicy":{"type":"readOnly","networkAccess":false},"approvalPolicy":"never"})).await?;
 loop{
  let event=s.read().await?;
  let params=&event["params"];
  if !event["id"].is_null()&&!event["method"].is_null(){return Err("会员对话不支持额外工具审批".into())}
  if params["threadId"]!=*thread{continue}
  match text(&event,"method"){
   "item/agentMessage/delta"=>{let delta=text(params,"delta");out.body.push_str(delta);update(delta)},
   "thread/tokenUsage/updated"=>{let tokens=&params["tokenUsage"]["last"];out.input=tokens["inputTokens"].as_i64();out.output=tokens["outputTokens"].as_i64();out.cached=tokens["cachedInputTokens"].as_i64()},
   "turn/completed"=>{if params["turn"]["status"]=="completed"&&!out.body.is_empty(){return Ok(())}return Err("会员对话未完成，请检查可用额度和模型".into())},
   _=>()
  }
 }
 }).await.map_err(|_|"会员服务超时".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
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
