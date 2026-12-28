//! Match only documented API bases. Never rewrite the actual destination:
//! matching selects an adapter, not where a credential is sent.
use crate::{model::Profile, store::Result};
use serde::Deserialize;
use std::{collections::HashMap, sync::LazyLock};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Directory {
    endpoints: HashMap<String, Vec<String>>,
    qwen_regions: Vec<String>,
    chat_compute: Vec<String>,
    image_models: HashMap<String, String>,
    image_rules: HashMap<String, HashMap<String, ImageRule>>,
}
#[derive(Deserialize)]
struct ImageRule {
    min: usize,
    max: usize,
    size: Option<String>,
}
static DIRECTORY: LazyLock<Directory> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../tool-providers.json"))
        .expect("invalid tool provider table")
});

pub fn workspace_host(host: &str) -> bool {
    let Some(prefix) = host.strip_suffix(".maas.aliyuncs.com") else {
        return false;
    };
    let Some((id, region)) = prefix.split_once('.') else {
        return false;
    };
    !id.is_empty()
        && id.len() <= 63
        && !id.starts_with('-')
        && !id.ends_with('-')
        && id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
        && DIRECTORY.qwen_regions.iter().any(|s| s == region)
}

pub fn vendor(base: &str) -> &'static str {
    let base = base.trim_end_matches('/');
    #[cfg(feature = "smoke")]
    if base == "http://127.0.0.1:42971/kimi/v1" {
        return "kimi";
    }
    if let Some((id, _)) = DIRECTORY
        .endpoints
        .iter()
        .find(|(_, urls)| urls.iter().any(|s| s == base))
    {
        return id;
    }
    if base
        .strip_prefix("https://")
        .and_then(|s| s.strip_suffix("/compatible-mode/v1"))
        .is_some_and(workspace_host)
    {
        return "qwen";
    }
    ""
}

pub fn canonical(base: &str) -> &str {
    DIRECTORY
        .endpoints
        .get(vendor(base))
        .map(|urls| urls[0].as_str())
        .unwrap_or_else(|| base.trim_end_matches('/'))
}

pub fn adapter(p: &Profile) -> &'static str {
    // Protocol probes use a non-forwarding HTTP proxy on loopback so requests
    // can be examined. Runtime URL validation never allows remote HTTP.
    #[cfg(test)]
    if let Some(rest) = p.url.strip_prefix("http://") {
        return vendor(&format!("https://{rest}"));
    }
    vendor(&p.url)
}

pub fn native_compute(p: &Profile) -> bool {
    let service = adapter(p);
    if matches!(service, "deepseek" | "minimax" | "kimi") {
        return false;
    }
    if service == "qwen" && p.model.starts_with("qwen3.8-omni-flash") {
        return false;
    }
    matches!(p.protocol.as_str(), "responses" | "gemini" | "claude")
        || p.protocol == "chat" && DIRECTORY.chat_compute.iter().any(|n| n == service)
}

/// Membership can only run the current turn's standalone search. A separate
/// tool (even a different model of the same account) needs API credentials.
/// A fallback account with an available key may use its API as usual.
pub fn member_tool(mode: &str, missing_key: bool, tool: &str, same_turn: bool) -> Result<bool> {
    let member = mode == "member" || mode == "fallback" && missing_key;
    if member && !(tool == "search" && same_turn) {
        return Err("会员仅支持当前连接单独搜索，协作工具请指定 API 连接".into());
    }
    Ok(member)
}

/// Apply the application's global limit first, then the provider's stricter
/// model-specific bounds. Some editors explicitly forbid a size parameter.
pub fn image_size(service: &str, model: &str, count: usize) -> Result<Option<&'static str>> {
    if count > 4 {
        return Err("单轮最多使用四张参考图".into());
    }
    if let Some(rule) = DIRECTORY
        .image_rules
        .get(service)
        .and_then(|rules| rules.get(model).or(rules.get("*")))
    {
        if count < rule.min {
            return Err(format!("{model} 至少需要 {} 张参考图", rule.min));
        }
        if count > rule.max {
            return Err(if rule.max == 0 {
                format!("{model} 仅支持文生图，请为编辑另选绘图服务或型号")
            } else {
                format!("{model} 最多接受 {} 张参考图", rule.max)
            });
        }
        return Ok(rule.size.as_deref());
    }
    Ok((service == "siliconflow").then_some("1024x1024"))
}

pub fn check(p: &Profile, tool: &str) -> Result<()> {
    if p.protocol == "acp" {
        return Err("客户端账号不能直接提供远程工具，请在工具与权限中另选 API 连接".into());
    }
    if matches!(tool, "compute" | "auto") && !native_compute(p) {
        return Err(if adapter(p) == "deepseek" {
            "DeepSeek 不执行云端代码，请在工具与权限中绑定计算 API，或改用单独搜索"
        } else {
            "此连接或型号不支持直接调用云端计算，请指定计算 API 或改用单独搜索"
        }
        .into());
    }
    if tool == "image" && !adapter(p).is_empty() && !DIRECTORY.image_models.contains_key(adapter(p))
    {
        return Err("此连接没有直接绘图接口，请在工具与权限中绑定绘图 API".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn subscriptions_never_run_separate_tools_without_an_api_key() {
        for mode in ["member", "fallback"] {
            assert!(member_tool(mode, true, "search", true).unwrap());
            assert!(member_tool(mode, true, "search", false).is_err());
            for tool in ["auto", "compute", "image", "voice"] {
                assert!(member_tool(mode, true, tool, true).is_err());
            }
        }
        assert!(member_tool("member", false, "search", false).is_err());
        assert!(!member_tool("fallback", false, "compute", false).unwrap());
        assert!(!member_tool("api", true, "compute", false).unwrap());
    }

    #[test]
    fn fallback_tools_follow_session_keys_across_save_restart_and_bulk_resume() {
        use crate::store::{now, query, query_in_session, save_pref, setup};
        use serde_json::json;
        let mut db = rusqlite::Connection::open_in_memory().unwrap();
        setup(&db).unwrap();
        db.execute_batch(
            "INSERT INTO profiles VALUES
            ('m','M','responses','https://api.openai.com/v1','m1',0),
            ('main','Main','chat','https://example.org/v1','m2',0);",
        )
        .unwrap();
        save_pref(&db, "billing", &json!({"m":{"mode":"fallback"}})).unwrap();
        save_pref(&db, "tools", &json!({"search":{"id":"m","model":"m1"}})).unwrap();
        let overview = json!({"op":"overview"});
        let job = json!({"op":"job","id":"task","name":"test","at":now()+3600000,"repeat":"once","enabled":false,"prompt":"test","tool":"search","profile":"main"});
        let session = std::collections::HashSet::from(["m".to_owned()]);
        let current = query_in_session(&mut db, &overview, &session).unwrap();
        assert_eq!(current["searchModel"], "m1");
        assert!(current["profiles"][0]["memberToolsOnly"].is_null());
        query_in_session(&mut db, &job, &session).unwrap();
        let restarted = query(&mut db, &overview).unwrap();
        assert_eq!(restarted["profiles"][0]["memberToolsOnly"], true);
        assert_eq!(restarted["profiles"][0]["member"], 0);
        assert!(query(&mut db, &job).unwrap_err().contains("会员"));
        let batch = json!({"op":"jobBatch","ids":["task"],"mode":"resume"});
        assert!(query(&mut db, &batch).unwrap_err().contains("会员"));
        assert!(query(&mut db, &json!({"op":"toggleJob","id":"task"}))
            .unwrap_err()
            .contains("会员"));
        assert_eq!(query(&mut db, &overview).unwrap()["jobs"][0]["enabled"], 0);
        query_in_session(&mut db, &batch, &session).unwrap();
        db.execute("UPDATE profiles SET remember=1 WHERE id='m'", [])
            .unwrap();
        query(&mut db, &job).unwrap();
        assert!(query(&mut db, &overview).unwrap()["profiles"][0]["memberToolsOnly"].is_null());
    }

    #[test]
    fn jobs_validate_resolved_profiles_models_and_search_queries_before_writing() {
        use crate::store::{now, query, save_pref, setup};
        use serde_json::json;
        let mut db = rusqlite::Connection::open_in_memory().unwrap();
        setup(&db).unwrap();
        db.execute_batch(
            "INSERT INTO profiles VALUES
        ('api','A','responses','https://api.openai.com/v1','default',0),
        ('m','M','responses','https://api.openai.com/v1','default',0),
        ('k','K','chat','https://api.moonshot.ai/v1','kimi',0);",
        )
        .unwrap();
        save_pref(&db, "billing", &json!({"m":{"mode":"member"}})).unwrap();
        save_pref(&db, "tools", &json!({"search":{"id":"m"}})).unwrap();
        let mut input = json!({"op":"job","id":"work","name":"test","at":now()+3600000,"prompt":"test",
            "repeat":"once","profile":"api","tool":"search"});
        assert!(query(&mut db, &input).unwrap_err().contains("会员"));
        input["profile"] = "m".into();
        input["fixedModel"] = "alternative".into();
        query(&mut db, &input).unwrap();
        input["service_model"] = "other".into();
        assert!(query(&mut db, &input).unwrap_err().contains("会员"));
        let saved: String = db
            .query_row(
                "SELECT service_model FROM bindings WHERE job='work'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(saved, "alternative");
        input["service"] = "api".into();
        query(&mut db, &input).unwrap();
        input["service"] = "k".into();
        input["prompt"] = "字".repeat(241).into();
        assert!(query(&mut db, &input).unwrap_err().contains("240"));
        input["searchQuery"] = " 研究问题 ".into();
        input["expectedSearchService"] = "api".into();
        assert!(query(&mut db, &input).unwrap_err().contains("变更"));
        input["expectedSearchService"] = "k".into();
        query(&mut db, &input).unwrap();
        let overview = query(&mut db, &json!({"op":"overview"})).unwrap();
        assert_eq!(overview["searchService"], "m");
        assert_eq!(overview["jobs"][0]["searchQuery"], "研究问题");
        input["searchQuery"] = "".into();
        input["prompt"] = "字".repeat(240).into();
        input["enabled"] = false.into();
        query(&mut db, &input).unwrap();
        let overview = query(&mut db, &json!({"op":"overview"})).unwrap();
        assert!(overview["jobs"][0]["searchQuery"].is_null());
        save_pref(&db, "billing", &json!({"k":{"mode":"member"}})).unwrap();
        assert!(query(&mut db, &json!({"op":"toggleJob","id":"work"}))
            .unwrap_err()
            .contains("会员"));
    }

    #[test]
    fn aliases_require_a_complete_address_and_valid_region() {
        for base in [
            "https://my-space.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/",
            "https://ws-1.us-east-1.maas.aliyuncs.com/compatible-mode/v1",
            "https://dashscope-intl.aliyuncs.com/compatible-mode/v1",
        ] {
            assert_eq!(vendor(base), "qwen");
            assert_eq!(
                canonical(base),
                "https://dashscope.aliyuncs.com/compatible-mode/v1"
            );
        }
        assert_eq!(vendor("https://api.grok.com/v1"), "grok");
        for base in [
            "https://api.grok.com.invalid/v1",
            "https://api.grok.com/other/v1",
            "https://example.net/api.x.ai/v1",
            "https://a.b.cn-beijing.maas.aliyuncs.com/compatible-mode/v1",
            "https://a.other.maas.aliyuncs.com/compatible-mode/v1",
            "https://foo@a.cn-beijing.maas.aliyuncs.com/compatible-mode/v1",
            "http://api.grok.com/v1",
        ] {
            assert_eq!(vendor(base), "", "{base}");
        }
    }
}
