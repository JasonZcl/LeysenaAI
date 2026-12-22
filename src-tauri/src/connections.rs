//! Short-lived model selection between browser/CLI authorization and explicit save.
use crate::{
    acp, model, network, openrouter,
    store::{self, err, id, name, text, Result},
    Workspace,
};
use rusqlite::{params, Connection};
use serde_json::{json, Value as V};
use std::{
    sync::Mutex,
    time::{Duration, Instant},
};
use tokio_util::sync::CancellationToken;

struct Grant {
    ticket: String,
    issued: Instant,
    source: String,
    family: String,
    key: String,
    models: Vec<String>,
}
#[derive(Default)]
pub struct Accounts {
    active: Mutex<Option<(String, CancellationToken)>>,
    pending: Mutex<Option<Grant>>,
}
impl Accounts {
    pub fn discard(&self, ticket: &str) -> Result<V> {
        let mut pending = self.pending.lock().map_err(err)?;
        if pending.as_ref().is_some_and(|g| g.ticket == ticket) {
            *pending = None;
        }
        if let Some((t, c)) = self.active.lock().map_err(err)?.as_ref() {
            if t == ticket {
                c.cancel();
            }
        }
        Ok(V::Null)
    }
    pub async fn start(&self, ws: &Workspace, a: &V) -> Result<V> {
        let ticket = text(a, "ticket");
        uuid::Uuid::parse_str(ticket).map_err(err)?;
        let cancel = CancellationToken::new();
        {
            let mut active = self.active.lock().map_err(err)?;
            if active.is_some() {
                return Err("已有登录请求，请稍候重试".into());
            }
            *active = Some((ticket.into(), cancel.clone()));
        }
        let result = tokio::select! {
            biased;
            _=cancel.cancelled()=> Err("登录已取消".into()),
            r=tokio::time::timeout(Duration::from_secs(300),authorize(ws,a))=>r.unwrap_or_else(|_|Err("登录超时，请重试".into()))
        };
        let mut pending = self.pending.lock().map_err(err)?;
        *self.active.lock().map_err(err)? = None;
        if cancel.is_cancelled() {
            return Err("登录已取消".into());
        }
        let grant = result?;
        let result = json!({"models":grant.models});
        *pending = Some(grant);
        Ok(result)
    }
    pub fn save(&self, db: &mut Connection, keys: &model::Secrets, a: &V) -> Result<V> {
        let mut pending = self.pending.lock().map_err(err)?;
        let grant = pending
            .as_ref()
            .filter(|g| {
                g.ticket == text(a, "ticket") && g.issued.elapsed() < Duration::from_secs(600)
            })
            .ok_or("授权已过期，请重新登录")?;
        let selected = text(a, "model");
        if !grant.models.iter().any(|m| m == selected) {
            return Err("请选择本次授权返回的模型".into());
        }
        let label = name(a)?;
        let key = id();
        let router = grant.source == "openrouter";
        let (protocol, url) = if router {
            ("chat", openrouter::BASE.into())
        } else {
            ("acp", format!("acp://{}", grant.source))
        };
        let remember = router && a["remember"] == true;
        #[cfg(feature = "smoke")]
        if remember {
            return Err("测试版禁止保存授权凭据".into());
        }
        let mut cache = keys.lock().map_err(err)?;
        let tx = db.transaction().map_err(err)?;
        tx.execute(
            "INSERT INTO profiles VALUES(?,?,?,?,?,?)",
            params![key, label, protocol, url, selected, remember],
        )
        .map_err(err)?;
        let options = json!({"access":grant.source,"family":grant.family});
        tx.execute(
            "INSERT INTO profile_options VALUES(?,?)",
            params![key, options.to_string()],
        )
        .map_err(err)?;
        if remember {
            model::vault(&key)?
                .set_password(&grant.key)
                .map_err(|_| "无法保存授权，请取消勾选记住凭据后重试")?;
        }
        if let Err(e) = tx.commit() {
            if remember {
                model::forget(&key)?;
            }
            return Err(err(e));
        }
        if router && !remember {
            cache.insert(key.clone(), grant.key.clone());
        }
        *pending = None;
        Ok(json!(key))
    }
}
async fn authorize(ws: &Workspace, a: &V) -> Result<Grant> {
    let source = text(a, "source");
    let family = text(a, "family");
    let (key, models) = if source == "openrouter" {
        let c = network::http(ws, &store::connect(&ws.path)?, openrouter::BASE)?;
        openrouter::login(&c, family).await?
    } else {
        if source != family {
            return Err("所选服务与客户端不匹配".into());
        }
        (String::new(), acp::models(source, true).await?)
    };
    Ok(Grant {
        ticket: text(a, "ticket").into(),
        issued: Instant::now(),
        source: source.into(),
        family: family.into(),
        models,
        key,
    })
}
pub async fn check(ws: &Workspace, key: &str) -> Result<V> {
    let (profile, client) = {
        let db = store::connect(&ws.path)?;
        let cache = ws.keys.lock().map_err(err)?;
        let p = model::stored(&db, &cache, key)?;
        let c = if p.protocol == "acp" {
            ws.http.clone()
        } else {
            network::http(ws, &db, &p.url)?
        };
        (p, c)
    };
    let source = text(&profile.options, "access");
    let models = tokio::time::timeout(Duration::from_secs(45), async {
        match source {
            "openrouter" if profile.url == openrouter::BASE => {
                openrouter::models(&client, &profile.key, text(&profile.options, "family")).await
            }
            _ if profile.protocol == "acp" => acp::models(source, false).await,
            _ => Err("请选择已授权的账号连接".into()),
        }
    })
    .await
    .map_err(|_| "检查账号超时")??;
    Ok(json!({"models":models}))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn switching_providers_invalidates_only_the_matching_ticket() {
        let accounts = Accounts::default();
        *accounts.pending.lock().unwrap() = Some(Grant {
            ticket: "current".into(),
            issued: Instant::now(),
            source: "kimi".into(),
            family: "kimi".into(),
            models: vec!["client".into()],
            key: String::new(),
        });
        accounts.discard("old").unwrap();
        assert!(accounts.pending.lock().unwrap().is_some());
        accounts.discard("current").unwrap();
        assert!(accounts.pending.lock().unwrap().is_none());
    }
    #[test]
    fn tickets_are_single_use_bound_to_catalog_and_keep_secrets_native() {
        let mut db = Connection::open_in_memory().unwrap();
        db.pragma_update(None, "foreign_keys", true).unwrap();
        store::setup(&db).unwrap();
        let keys = model::Secrets::default();
        let accounts = Accounts::default();
        *accounts.pending.lock().unwrap() = Some(Grant {
            ticket: "ticket-a".into(),
            issued: Instant::now(),
            source: "openrouter".into(),
            family: "claude".into(),
            models: vec!["anthropic/claude-example".into()],
            key: "mock-router-grant".into(),
        });
        let mut a = json!({"name":"test","ticket":"ticket-b","model":"anthropic/claude-example","url":"https://wrong.invalid"});
        assert!(accounts.save(&mut db, &keys, &a).is_err());
        a["ticket"] = json!("ticket-a");
        a["model"] = json!("deepseek/other");
        assert!(accounts.save(&mut db, &keys, &a).is_err());
        a["model"] = json!("anthropic/claude-example");
        let k = accounts.save(&mut db, &keys, &a).unwrap();
        assert!(accounts.save(&mut db, &keys, &a).is_err());
        let p = model::load(&db, &keys.lock().unwrap(), k.as_str().unwrap()).unwrap();
        assert_eq!(p.url, openrouter::BASE);
        assert_eq!(p.key, "mock-router-grant");
        let summary = store::query(&mut db, &json!({"op":"overview"})).unwrap();
        assert_eq!(summary["profiles"][0]["access"], "openrouter");
        assert!(!summary.to_string().contains("mock-router-grant"));
        assert!(model::configure(&db,&keys,&json!({"id":k,"url":openrouter::BASE,"name":"bad","model":"x","protocol":"chat","key":"overwrite"})).is_err());
        model::configure(&db, &keys, &json!({"op":"removeProfile","id":k})).unwrap();
        assert!(keys.lock().unwrap().is_empty());
    }
}
