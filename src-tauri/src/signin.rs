//! Model Center manages an isolated ChatGPT connection. Only the Codex process
//! handles OAuth credentials. The workspace stores a profile id and the account identity.
use crate::account::{scope, Session};
use crate::store::{connect, err, id, pref, save_pref, text, Result};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::{path::Path, sync::Mutex};
use tokio::time::{timeout, Duration};
use tokio_util::sync::CancellationToken;

const ENDPOINT: &str = "https://api.openai.com/v1";
const CANCELLED: &str = "已取消 ChatGPT 登录";

#[derive(Default)]
pub struct SignIn {
    active: Mutex<Option<CancellationToken>>,
}

impl SignIn {
    pub fn cancel(&self) -> Result<Value> {
        if let Some(token) = self.active.lock().map_err(err)?.as_ref() {
            token.cancel();
        }
        Ok(Value::Null)
    }

    pub async fn start(&self, path: &Path, requested: &str) -> Result<Value> {
        let cancel = CancellationToken::new();
        {
            let mut guard = self.active.lock().map_err(err)?;
            if guard.is_some() {
                return Err("正在登录，请在浏览器中完成授权".into());
            }
            *guard = Some(cancel.clone());
        }
        let result = self.authorize(path, requested, &cancel).await;
        *self.active.lock().map_err(err)? = None;
        result
    }

    async fn authorize(
        &self,
        path: &Path,
        requested: &str,
        cancel: &CancellationToken,
    ) -> Result<Value> {
        let previous = if requested.is_empty() {
            None
        } else {
            Some(
                dedicated(&connect(path)?, requested)?
                    .ok_or("此连接由余额与会员管理，请在该面板重新登录")?,
            )
        };
        let key = previous.as_ref().map(|p| p.id.clone()).unwrap_or_else(id);
        // Reserve the actual target path exclusively. Failed first attempts must
        // not leave an unbound CLI session behind or touch an existing account.
        let pending = if previous.is_none() {
            Some(
                tempfile::Builder::new()
                    .prefix(&key)
                    .rand_bytes(0)
                    .tempdir_in(crate::account::member_root(path)?)
                    .map_err(err)?,
            )
        } else {
            None
        };
        let home = scope(path, &key)?;
        let resolve = async {
            let mut session = Session::open(home.as_deref()).await?;
            let mut user = session
                .request("account/read", json!({"refreshToken":false}))
                .await?["account"]
                .clone();
            if user["type"] != "chatgpt" {
                let login = session
                    .request("account/login/start", json!({"type":"chatgpt"}))
                    .await?;
                let login_id = text(&login, "loginId");
                if login["type"] != "chatgpt" || login_id.is_empty() {
                    return Err("Codex 未返回 ChatGPT 登录请求，请更新 Codex CLI".to_owned());
                }
                open_authorization(text(&login, "authUrl"))?;
                loop {
                    let event = session.read().await?;
                    if event["method"] == "account/login/completed"
                        && event["params"]["loginId"] == login_id
                    {
                        if event["params"]["success"] != true {
                            return Err("ChatGPT 授权未完成，请重试".to_owned());
                        }
                        break;
                    }
                }
                user = session.account().await?;
            }
            let email = text(&user, "email").trim().to_owned();
            if email.is_empty() || previous.as_ref().is_some_and(|p| p.email != email) {
                return Err("ChatGPT 账号与原连接不符，请在余额与会员中核对账号".to_owned());
            }
            let models = session.models().await?;
            let model = previous
                .as_ref()
                .map(|p| &p.model)
                .filter(|old| models.contains(old))
                .or_else(|| models.first())
                .ok_or("此账号暂时没有可用的 Codex 模型，请检查套餐或工作区权限")?
                .clone();
            Ok((email, model))
        };
        // Dropping Session terminates the isolated app-server and its browser callback.
        let (email, model) = tokio::select! {
            biased;
            _ = cancel.cancelled() => return Err(CANCELLED.into()),
            result = timeout(Duration::from_secs(300), resolve) =>
                result.map_err(|_|"登录超时，请重新登录 ChatGPT")??,
        };
        if cancel.is_cancelled() {
            return Err(CANCELLED.into());
        }
        save_connection(&mut connect(path)?, previous.as_ref(), &key, &email, &model)?;
        if let Some(workspace) = pending {
            let _ = workspace.keep();
        }
        Ok(json!({"id":key,"model":model}))
    }
}

// Account diagnostics use the same login directory and email check as member chat.
// No prompts, API calls, or account changes are needed to verify a connection.
pub async fn check_member(path: &Path, key: &str) -> Result<Value> {
    let result = model_choices(path, key).await?;
    let models: Vec<_> = result["models"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|m| text(m, "model"))
        .collect();
    Ok(json!({"email":result["email"],"models":models}))
}

pub async fn model_choices(path: &Path, key: &str) -> Result<Value> {
    let (expected, home) = {
        let db = connect(path)?;
        let billing = pref(&db, "billing")?;
        let entry = &billing[key];
        let email = text(entry, "email");
        if entry["mode"] != "member"
            || email.is_empty()
            || !db
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM profiles WHERE id=? AND url=?)",
                    params![key, ENDPOINT],
                    |r| r.get::<_, bool>(0),
                )
                .map_err(err)?
        {
            return Err("请先在模型中心使用 ChatGPT 登录".into());
        }
        (
            email.to_owned(),
            scope(path, if entry["isolated"] == true { key } else { "" })?,
        )
    };
    timeout(Duration::from_secs(40), async {
        let mut session = Session::open(home.as_deref()).await?;
        let user = session.account().await?;
        if text(&user, "email") != expected {
            return Err("当前 ChatGPT 账号与绑定账号不符，请在余额与会员中核对".into());
        }
        let models = session.model_choices().await?;
        if models.is_empty() {
            return Err("账号已登录，但未找到可用的会员模型".into());
        }
        Ok(json!({"email":expected,"models":models}))
    })
    .await
    .map_err(|_| "检查 ChatGPT 登录状态超时，请重试")?
}

fn authorization_url(raw: &str) -> Result<reqwest::Url> {
    reqwest::Url::parse(raw)
        .ok()
        .filter(|url| {
            url.scheme() == "https"
                && matches!(
                    url.host_str(),
                    Some("auth.openai.com" | "auth.chatgpt.com" | "login.openai.com")
                )
                && url.port().is_none()
                && url.username().is_empty()
                && url.password().is_none()
        })
        .ok_or_else(|| "Codex 返回的授权地址无效，请更新 Codex CLI".into())
}

fn open_authorization(raw: &str) -> Result<()> {
    let url = authorization_url(raw)?;
    #[cfg(not(feature = "smoke"))]
    open::that_detached(url.as_str()).map_err(|_| "无法打开系统浏览器，请检查默认浏览器后重试")?;
    #[cfg(feature = "smoke")]
    if url.path() != "/leysena-smoke" {
        return Err("测试版禁止打开真实登录页面".into());
    }
    Ok(())
}

#[derive(PartialEq, Debug)]
struct Dedicated {
    id: String,
    model: String,
    email: String,
}

fn dedicated(db: &Connection, key: &str) -> Result<Option<Dedicated>> {
    let item = &pref(db, "billing")?[key];
    if item["isolated"] != true || item["mode"] != "member" {
        return Ok(None);
    }
    use rusqlite::OptionalExtension;
    db.query_row(
        "SELECT model FROM profiles p LEFT JOIN profile_options o ON o.profile=p.id
        WHERE p.id=? AND p.protocol='responses' AND p.url=? AND p.remember=0
          AND coalesce(json_extract(o.options,'$.envKey'),0)=0",
        params![key, ENDPOINT],
        |r| {
            Ok(Dedicated {
                id: key.into(),
                model: r.get(0)?,
                email: text(item, "email").into(),
            })
        },
    )
    .optional()
    .map_err(err)
}

fn save_connection(
    db: &mut Connection,
    previous: Option<&Dedicated>,
    key: &str,
    email: &str,
    model: &str,
) -> Result<()> {
    let tx = db.transaction().map_err(err)?;
    if dedicated(&tx, key)?.as_ref() != previous {
        return Err("登录期间连接已变化，请重新选择".into());
    }
    if let Some(old) = previous {
        crate::model::ensure_profile_idle(&tx, key)?;
        if old.id != key || old.email != email {
            return Err("账号已改变，请重新核对".into());
        }
        tx.execute(
            "UPDATE profiles SET model=? WHERE id=?",
            params![model, key],
        )
        .map_err(err)?;
    } else {
        let mut label = "ChatGPT".to_string();
        let mut suffix = 1;
        while tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM profiles WHERE name=?)",
                [&label],
                |r| r.get::<_, bool>(0),
            )
            .map_err(err)?
        {
            suffix += 1;
            label = format!("ChatGPT {suffix}");
        }
        tx.execute("INSERT INTO profiles(id,name,protocol,url,model,remember) VALUES(?,?,'responses',?,?,0)",
            params![key,label,ENDPOINT,model]).map_err(err)?;
    }
    let mut billing = pref(&tx, "billing")?;
    if billing.is_null() {
        billing = json!({});
    }
    let entry = billing.as_object_mut().ok_or("额度来源配置无效")?;
    entry.insert(
        key.into(),
        json!({"mode":"member","email":email,"isolated":true}),
    );
    save_pref(&tx, "billing", &billing)?;
    tx.commit().map_err(err)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::{query, setup};
    #[test]
    fn login_does_not_overwrite_other_profiles_or_change_account() {
        let mut db = Connection::open_in_memory().unwrap();
        setup(&db).unwrap();
        db.execute(
            "INSERT INTO profiles VALUES('api','OpenAI','responses',?,'prior',1)",
            [ENDPOINT],
        )
        .unwrap();
        save_pref(&db, "billing", &json!({"api":{"mode":"api"}})).unwrap();
        save_connection(
            &mut db,
            None,
            "member",
            "user@example.invalid",
            "default-model",
        )
        .unwrap();
        let first = dedicated(&db, "member").unwrap().unwrap();
        assert_eq!(first.id, "member");
        assert!(save_connection(
            &mut db,
            Some(&first),
            "member",
            "other@example.invalid",
            "unexpected"
        )
        .is_err());
        save_connection(
            &mut db,
            Some(&first),
            "member",
            "user@example.invalid",
            "new-model",
        )
        .unwrap();
        let ps = query(&mut db, &json!({"op":"overview"})).unwrap();
        let profiles = ps["profiles"].as_array().unwrap();
        assert_eq!(profiles.len(), 2);
        assert_eq!(profiles[0]["model"], "prior");
        assert_eq!(profiles[0]["remember"], 1);
        assert_eq!(profiles[1]["member"], 1);
        assert_eq!(profiles[1]["model"], "new-model");
        assert_eq!(profiles[1]["remember"], 0);
        assert!(profiles[1]["envKey"].is_null());
        assert_eq!(pref(&db, "billing").unwrap()["api"]["mode"], "api");
        assert!(save_connection(
            &mut db,
            Some(&first),
            "member",
            "user@example.invalid",
            "stale"
        )
        .is_err());
    }
    #[test]
    fn reconnect_targets_the_selected_isolated_account() {
        let mut db = Connection::open_in_memory().unwrap();
        setup(&db).unwrap();
        save_connection(&mut db, None, "first", "one@example.invalid", "a").unwrap();
        save_connection(&mut db, None, "second", "two@example.invalid", "b").unwrap();
        let first = dedicated(&db, "first").unwrap().unwrap();
        save_connection(&mut db, Some(&first), "first", "one@example.invalid", "c").unwrap();
        assert_eq!(dedicated(&db, "second").unwrap().unwrap().model, "b");
        assert_eq!(dedicated(&db, "first").unwrap().unwrap().model, "c");
    }
    #[test]
    fn failed_save_does_not_leave_a_partial_connection() {
        let mut db = Connection::open_in_memory().unwrap();
        setup(&db).unwrap();
        db.execute_batch("CREATE TRIGGER blockSave BEFORE INSERT ON prefs WHEN NEW.name='billing' BEGIN SELECT RAISE(ABORT,'mock failure');END;").unwrap();
        assert!(
            save_connection(&mut db, None, "member", "user@example.invalid", "new-model").is_err()
        );
        assert!(pref(&db, "billing").unwrap().is_null());
        assert_eq!(
            query(&mut db, &json!({"op":"overview"})).unwrap()["profiles"],
            json!([])
        );
    }
    #[test]
    fn only_open_official_browser_authorization() {
        assert!(authorization_url("https://auth.openai.com/oauth/authorize").is_ok());
        for value in [
            "http://auth.openai.com",
            "https://auth.openai.com.invalid",
            "https://test@auth.openai.com/",
            "file:///tmp/invalid",
            "https://auth.openai.com:444/",
        ] {
            assert!(authorization_url(value).is_err());
        }
    }
}
