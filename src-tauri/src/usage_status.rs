//! Read-only status for one saved connection. No generation requests, credential
//! material, account identifiers, or arbitrary upstream error bodies reach the UI.
use crate::store::{err, text, Result};
use crate::{account, model, network, store, Workspace};
use serde_json::{json, Value as V};
use std::time::Duration;
use tauri::{AppHandle, Manager};

#[derive(PartialEq)]
struct Binding {
    url: String,
    protocol: String,
    options: V,
    billing: V,
    balance: V,
}
impl Binding {
    fn read(ws: &Workspace, id: &str) -> Result<Self> {
        let db = store::connect(&ws.path)?;
        let (url, protocol, options): (String, String, String) = db.query_row(
            "SELECT p.url,p.protocol,coalesce(o.options,'{}') FROM profiles p LEFT JOIN profile_options o ON o.profile=p.id WHERE p.id=?",
            [id], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        ).map_err(|_| "请先选择模型连接")?;
        Ok(Self {
            url,
            protocol,
            options: serde_json::from_str(&options).map_err(err)?,
            billing: store::pref(&db, "billing")?[id].clone(),
            balance: store::pref(&db, "services")?[id].clone(),
        })
    }
    fn kind(&self, fallback_member: bool) -> &'static str {
        if self.protocol == "acp" {
            "client"
        } else if self.url == "https://api.openai.com/v1"
            && (self.billing["mode"] == "member" || fallback_member)
        {
            "member"
        } else if self.url.trim_end_matches('/') == crate::openrouter::BASE {
            "gateway"
        } else if reqwest::Url::parse(&self.url).ok().is_some_and(|url| {
            matches!(
                url.host_str(),
                Some("localhost" | "127.0.0.1" | "[::1]" | "::1")
            )
        }) {
            "local"
        } else {
            "api"
        }
    }
    fn plan_supported(&self) -> bool {
        matches!(
            self.url.trim_end_matches('/'),
            "https://open.bigmodel.cn/api/paas/v4"
                | "https://api.z.ai/api/paas/v4"
                | "https://api.minimax.cn/v1"
                | "https://api.minimax.io/v1"
                | "https://openrouter.ai/api/v1"
        )
    }
    fn balance_config(&self) -> Option<V> {
        if self.balance.is_object() {
            return Some(self.balance.clone());
        }
        // These are the same read-only defaults exposed by the balance settings.
        // Their unit is deliberately not guessed from a model/provider name.
        let (path, field) = match self.url.trim_end_matches('/') {
            "https://api.deepseek.com" | "https://api.deepseek.com/v1" => {
                ("/user/balance", "balance_infos.0.total_balance")
            }
            "https://api.siliconflow.cn/v1" | "https://api.siliconflow.com/v1" => {
                ("/user/info", "data.balance")
            }
            "https://api.moonshot.cn/v1" | "https://api.moonshot.ai/v1" => {
                ("/users/me/balance", "data.available_balance")
            }
            _ => return None,
        };
        Some(json!({"path":path,"field":field}))
    }
}

fn numeric(value: &V) -> Option<f64> {
    value
        .as_f64()
        .or_else(|| value.as_str()?.parse().ok())
        .filter(|number| number.is_finite())
}
fn percent(value: &V) -> Option<f64> {
    numeric(value).filter(|number| (0.0..=100.0).contains(number))
}
fn timestamp(value: &V, seconds: bool) -> Option<i64> {
    let value = numeric(value)?;
    let millis = if seconds && value < 100_000_000_000.0 {
        value * 1000.0
    } else {
        value
    };
    (millis > 0.0 && millis <= 253_402_300_799_000.0).then_some(millis as i64)
}
fn duration_label(minutes: &V, fallback: &str) -> String {
    match minutes.as_i64() {
        Some(300) => "5 小时限额".into(),
        Some(10080) => "每周限额".into(),
        Some(1440) => "每日限额".into(),
        Some(n) if n > 0 && n < 1_000_000 => format!("{n} 分钟限额"),
        _ => fallback.into(),
    }
}
fn window(
    label: &str,
    used: &V,
    reset: &V,
    observed: i64,
    now: i64,
    kind: &str,
    seconds: bool,
) -> Option<V> {
    let used = percent(used)?;
    let reset_at = timestamp(reset, seconds);
    let stale = reset_at.is_some_and(|at| at <= now) || (!reset.is_null() && reset_at.is_none());
    Some(
        json!({"label":label,"usedPercent":used,"resetAt":reset_at,"observedAt":observed,"kind":kind,"stale":stale}),
    )
}
fn base(kind: &str) -> V {
    let label = match kind {
        "member" => "ChatGPT 订阅",
        "gateway" => "OpenRouter",
        "client" => "官方客户端",
        "local" => "本地服务",
        _ => "API 服务",
    };
    json!({"kind":kind,"sourceLabel":label,"observedAt":store::now(),"windows":[],"balances":[],"status":"unavailable"})
}
fn append_windows(out: &mut V, items: Vec<V>) {
    out["windows"].as_array_mut().unwrap().extend(items);
}
fn cached_limits(out: &mut V, snapshot: &V, now: i64) {
    let Some(observed) = timestamp(&snapshot["at"], false).filter(|at| *at <= now) else {
        return;
    };
    let gateway = snapshot["source"] == "gateway";
    let items = snapshot["windows"]
        .as_array()
        .into_iter()
        .flatten()
        .take(12)
        .filter_map(|item| {
            let label = if gateway {
                format!("网关 · {}", duration_label(&item["minutes"], "服务限额"))
            } else {
                let label = text(item, "label");
                format!(
                    "API · {}",
                    if label.is_empty() {
                        "请求限额"
                    } else {
                        label
                    }
                )
            };
            // Gateway response headers are a gateway report, not proof of a native subscription.
            let mut result = window(
                &label,
                &item["used"],
                &item["reset"],
                observed,
                now,
                "rate",
                false,
            )?;
            for (source, target) in [("left", "remaining"), ("maximum", "maximum")] {
                if let Some(value) = item[source].as_str().filter(|s| {
                    !s.is_empty() && s.len() <= 30 && s.bytes().all(|b| b.is_ascii_digit())
                }) {
                    result[target] = value.into();
                }
            }
            Some(result)
        })
        .collect();
    append_windows(out, items);
}
fn member_limits(user: &V, limits: &V, expected: &str, now: i64) -> Result<V> {
    if expected.is_empty() || text(user, "email") != expected {
        return Err("当前登录账号与此连接绑定的账号不一致，请在设置中重新连接。".into());
    }
    let mut out = base("member");
    let plan = text(user, "planType");
    if !plan.is_empty() && plan.len() <= 80 && !plan.chars().any(char::is_control) {
        out["plan"] = plan.into();
    }
    let windows = [("primary", "主要限额"), ("secondary", "次要限额")]
        .iter()
        .filter_map(|(key, fallback)| {
            let item = &limits["rateLimits"][*key];
            window(
                &duration_label(&item["windowDurationMins"], fallback),
                &item["usedPercent"],
                &item["resetsAt"],
                now,
                now,
                "quota",
                true,
            )
        })
        .collect();
    append_windows(&mut out, windows);
    if let Some(count) = limits["rateLimitResetCredits"]["availableCount"].as_u64() {
        out["resetCredits"] = count.into();
    }
    Ok(out)
}
fn plan_entries(out: &mut V, rows: &V, now: i64) {
    for item in rows.as_array().into_iter().flatten().take(12) {
        let label = text(item, "title");
        if label.is_empty() || label.len() > 100 {
            continue;
        }
        if let Some(value) = window(
            label,
            &item["used"],
            &item["reset"],
            now,
            now,
            "quota",
            true,
        ) {
            append_windows(out, vec![value]);
        } else if out["kind"] == "gateway" {
            if let Some(value) = numeric(&item["value"]).filter(|n| *n >= 0.0) {
                // /key reports this key's spending limit, not total account credit.
                out["balances"]
                    .as_array_mut()
                    .unwrap()
                    .push(json!({"label":"密钥剩余额度","value":value,"unit":"USD"}));
            }
        }
    }
}
fn balance_entry(value: &V, config: &V) -> Option<V> {
    let multiplier = if config["multiplier"].is_null() {
        1.0
    } else {
        numeric(&config["multiplier"])?
    };
    if multiplier <= 0.0 {
        return None;
    }
    let value = numeric(value)? * multiplier;
    if !value.is_finite() {
        return None;
    }
    let mut result = json!({"label":"账户余额","value":value});
    let unit = text(config, "unit");
    if !unit.is_empty() && unit.len() <= 24 && !unit.chars().any(char::is_control) {
        result["unit"] = unit.into();
    }
    Some(result)
}
fn finish(mut out: V, notes: Vec<&str>) -> V {
    let windows = out["windows"].as_array().unwrap();
    let fresh = windows.iter().any(|window| window["stale"] != true)
        || !out["balances"].as_array().unwrap().is_empty()
        || out["resetCredits"].is_number();
    let stale = windows.iter().any(|window| window["stale"] == true);
    out["status"] = if fresh {
        if notes.is_empty() && !stale {
            "ready"
        } else {
            "partial"
        }
    } else {
        "unavailable"
    }
    .into();
    if !notes.is_empty() {
        out["note"] = notes.join(" ").into();
    } else if !fresh {
        out["note"] = if stale {
            "已到重置时间，请重新读取。"
        } else {
            "服务尚未提供可读取的额度或余额；可在设置中配置余额查询。"
        }
        .into();
    }
    out
}

pub async fn read(app: &AppHandle, id: &str) -> Result<V> {
    let ws = app.state::<Workspace>();
    let binding = Binding::read(&ws, id)?;
    let fallback_member =
        if binding.billing["mode"] == "fallback" && binding.url == "https://api.openai.com/v1" {
            let db = store::connect(&ws.path)?;
            let keys = ws.keys.lock().map_err(err)?;
            model::load(&db, &keys, id)?.key.is_empty()
        } else {
            false
        };
    let kind = binding.kind(fallback_member);
    let mut out = base(kind);
    let mut notes = Vec::new();
    if binding.billing["mode"] == "fallback" && kind == "api" {
        out["sourceLabel"] = "API 优先".into();
        notes.push("此连接优先使用 API；会员备用额度在余额与会员设置中单独查看。");
    }
    if kind == "member" {
        let expected = text(&binding.billing, "email");
        if expected.is_empty() {
            notes.push("此连接尚未绑定可核对的账号，请在设置中重新连接。");
        } else {
            let result: Result<V> = match tokio::time::timeout(Duration::from_secs(20), async {
                let scope = account::scope(
                    &ws.path,
                    if binding.billing["isolated"] == true {
                        id
                    } else {
                        ""
                    },
                )?;
                let mut session = account::Session::open(scope.as_deref()).await?;
                let user = session.account().await?;
                if text(&user, "email") != expected {
                    return Err("account mismatch".into());
                }
                let limits = session
                    .request("account/rateLimits/read", json!({}))
                    .await?;
                member_limits(&user, &limits, expected, store::now())
            })
            .await
            {
                Ok(result) => result,
                Err(_) => Err("timeout".into()),
            };
            match result {
                Ok(value) => out = value,
                Err(error) if error == "account mismatch" => {
                    notes.push("当前登录账号与此连接绑定的账号不一致，请在设置中重新连接。")
                }
                Err(_) => {
                    notes.push("暂时无法读取订阅额度，请检查当前连接的登录状态和官方客户端。")
                }
            }
        }
    } else if kind == "client" {
        notes.push("该客户端尚未向应用提供额度查询，余额与套餐请在官方客户端查看。");
    } else {
        let snapshot = ws
            .limits
            .lock()
            .map_err(err)?
            .get(id)
            .map(|(_, value)| value.clone())
            .unwrap_or(V::Null);
        cached_limits(&mut out, &snapshot, store::now());
        let config = binding.balance_config();
        let query_plan = async {
            if !binding.plan_supported() {
                return None;
            }
            let args = json!({"op":"providerPlan","id":id});
            Some(tokio::time::timeout(Duration::from_secs(18), network::handle(app, &args)).await)
        };
        let query_balance = async {
            let config = config.as_ref()?;
            let args =
                json!({"op":"balance","id":id,"path":config["path"],"field":config["field"]});
            Some(tokio::time::timeout(Duration::from_secs(18), network::handle(app, &args)).await)
        };
        let (plan, balance) = tokio::join!(query_plan, query_balance);
        if let Some(result) = plan {
            match result {
                Ok(Ok(rows)) => plan_entries(&mut out, &rows, store::now()),
                _ => notes.push("暂时无法读取服务商套餐或密钥额度。"),
            }
        }
        if let Some(result) = balance {
            match result {
                Ok(Ok(value)) => match balance_entry(&value, config.as_ref().unwrap()) {
                    Some(value) => out["balances"].as_array_mut().unwrap().push(value),
                    None => notes.push("余额返回值或换算设置无效，请在设置中核对。"),
                },
                _ => notes.push("暂时无法读取账户余额，请在设置中核对查询配置。"),
            }
        }
        if kind == "local" && out["balances"].as_array().unwrap().is_empty() {
            notes.push("本地服务未提供账户额度；下方用量仅统计本应用记录。");
        }
        if out["windows"]
            .as_array()
            .unwrap()
            .iter()
            .any(|item| item["kind"] == "rate")
        {
            notes.push("API 限流来自最近一次请求，不代表订阅额度或账户余额。");
        }
    }
    // Discard responses if a connection was removed, rebound, or reconfigured
    // during the read instead of displaying the old account under its new name.
    if Binding::read(&ws, id)? != binding {
        return Err("连接配置已变更，请重新打开用量卡片。".into());
    }
    Ok(finish(out, notes))
}

#[cfg(test)]
mod tests {
    use super::*;
    const NOW: i64 = 1_800_000_000_000;
    fn binding(url: &str, protocol: &str) -> Binding {
        Binding {
            url: url.into(),
            protocol: protocol.into(),
            options: json!({}),
            billing: V::Null,
            balance: V::Null,
        }
    }
    #[test]
    fn source_tracks_authorization_instead_of_model_names() {
        let mut b = binding("https://api.openai.com/v1", "responses");
        assert_eq!(b.kind(false), "api");
        b.billing = json!({"mode":"fallback","email":"bound@example.invalid"});
        assert_eq!(b.kind(false), "api");
        assert_eq!(b.kind(true), "member");
        b.billing["mode"] = "member".into();
        assert_eq!(b.kind(false), "member");
        b.url = "https://proxy.example/v1".into();
        assert_eq!(b.kind(false), "api");
        assert_eq!(binding("acp://qwen", "acp").kind(false), "client");
        assert_eq!(
            binding("http://localhost:11434/v1", "chat").kind(false),
            "local"
        );
        assert_eq!(
            binding("https://openrouter.ai/api/v1", "chat").kind(false),
            "gateway"
        );
    }
    #[test]
    fn member_requires_bound_identity_and_keeps_zero_and_expired_values_distinct() {
        let account = json!({"email":"bound@example.invalid","planType":"pro"});
        let limits = json!({"rateLimits":{"primary":{"usedPercent":0,"windowDurationMins":300,"resetsAt":NOW/1000+300},"secondary":{"usedPercent":99,"windowDurationMins":10080,"resetsAt":NOW/1000-1}},"rateLimitResetCredits":{"availableCount":0}});
        assert!(member_limits(&account, &limits, "other@example.invalid", NOW).is_err());
        assert!(member_limits(&account, &limits, "", NOW).is_err());
        let out = member_limits(&account, &limits, "bound@example.invalid", NOW).unwrap();
        assert_eq!(out["windows"][0]["usedPercent"], 0.0);
        assert_eq!(out["windows"][0]["label"], "5 小时限额");
        assert_eq!(out["windows"][1]["stale"], true);
        assert_eq!(out["resetCredits"], 0);
        assert!(!out.to_string().contains("bound@example.invalid"));
        assert_eq!(out["balances"], json!([]));
    }
    #[test]
    fn api_limit_reports_are_never_presented_as_native_membership() {
        let mut out = base("api");
        cached_limits(
            &mut out,
            &json!({"source":"gateway","at":NOW-5000,"windows":[{"used":25,"minutes":300,"reset":NOW+1000},{"used":101},{"used":50,"reset":NOW-1}]}),
            NOW,
        );
        assert_eq!(out["windows"].as_array().unwrap().len(), 2);
        assert_eq!(out["windows"][0]["kind"], "rate");
        assert_eq!(out["windows"][0]["observedAt"], NOW - 5000);
        assert_eq!(out["windows"][1]["stale"], true);
        assert_eq!(out["kind"], "api");
    }
    #[test]
    fn balances_keep_real_zero_without_guessing_currency() {
        assert_eq!(
            balance_entry(&json!("0"), &json!({"multiplier":2,"unit":"CNY"})).unwrap()["value"],
            0.0
        );
        assert_eq!(
            balance_entry(&json!(2), &json!({})).unwrap().get("unit"),
            None
        );
        assert!(balance_entry(&json!("NaN"), &json!({})).is_none());
        assert!(balance_entry(&json!(10), &json!({"multiplier":-1})).is_none());
        let mut out = base("gateway");
        plan_entries(
            &mut out,
            &json!([{"title":"OpenRouter · 剩余额度（美元）","value":0}]),
            NOW,
        );
        assert_eq!(out["balances"][0]["value"], 0.0);
        assert_eq!(out["balances"][0]["label"], "密钥剩余额度");
        assert_eq!(out["balances"][0]["unit"], "USD");
    }
    #[test]
    fn unknown_endpoints_do_not_receive_guessed_queries() {
        let mut b = binding("https://custom.example/v1", "chat");
        assert!(!b.plan_supported());
        assert!(b.balance_config().is_none());
        b.balance = json!({"path":"/wallet","field":"credits"});
        assert_eq!(b.balance_config().unwrap()["path"], "/wallet");
        assert_eq!(finish(base("api"), vec![])["status"], "unavailable");
    }
}
