//! Conservative, protocol-specific generation controls. Unrecognized models and
//! endpoints deliberately keep the provider defaults. Checked against the public
//! provider documentation on 2026-12-23; do not infer capabilities from a brand.
use crate::{
    model::Profile,
    store::{text, Result},
};
use serde_json::{json, Value as V};

#[derive(Clone, Copy, PartialEq)]
enum Provider {
    OpenAi,
    Claude,
    Gemini,
    DeepSeek,
    Qwen,
    Glm,
    Ark,
    Silicon,
    Router,
    Unknown,
}

fn provider(p: &Profile) -> Provider {
    // Match the complete base URL as well as the protocol. A custom OpenAI-like
    // endpoint is not evidence that it accepts OpenAI's optional parameters.
    match (p.url.trim_end_matches('/'), p.protocol.as_str()) {
        ("https://api.openai.com/v1", "chat" | "responses") => Provider::OpenAi,
        ("https://api.anthropic.com/v1", "claude") => Provider::Claude,
        (
            "https://generativelanguage.googleapis.com/v1beta"
            | "https://generativelanguage.googleapis.com/v1",
            "gemini",
        ) => Provider::Gemini,
        ("https://api.deepseek.com" | "https://api.deepseek.com/v1", "chat" | "responses") => {
            Provider::DeepSeek
        }
        ("https://dashscope.aliyuncs.com/compatible-mode/v1", "chat") => Provider::Qwen,
        ("https://open.bigmodel.cn/api/paas/v4", "chat") => Provider::Glm,
        ("https://ark.cn-beijing.volces.com/api/v3", "chat" | "responses") => Provider::Ark,
        ("https://api.siliconflow.cn/v1" | "https://api.siliconflow.com/v1", "chat") => {
            Provider::Silicon
        }
        ("https://openrouter.ai/api/v1", "chat" | "responses") => Provider::Router,
        _ => Provider::Unknown,
    }
}

#[derive(Default)]
struct Rules {
    efforts: &'static [&'static str],
    default: Option<&'static str>,
    fast: bool,
}
impl Rules {
    fn efforts(efforts: &'static [&'static str], default: Option<&'static str>) -> Self {
        Self {
            efforts,
            default,
            fast: false,
        }
    }
}
const LEVELS: &[&str] = &["low", "medium", "high"];
const TOGGLE: &[&str] = &["disabled", "enabled"];

// Snapshot IDs are allowed only where the provider documents the same family.
// Never let a prefix such as gpt-5 match gpt-5-pro, -codex, or an unknown variant.
fn family(id: &str, names: &[&str]) -> bool {
    names.iter().any(|name| {
        id == *name
            || id.strip_prefix(name).is_some_and(|suffix| {
                suffix.strip_prefix('-').is_some_and(|date| {
                    (date.len() == 8 || date.len() == 10)
                        && date.bytes().all(|b| b.is_ascii_digit() || b == b'-')
                })
            })
    })
}

fn rules(p: &Profile, model: &str) -> Rules {
    let m = model.trim_start_matches("models/").to_ascii_lowercase();
    let m = m.as_str();
    match provider(p) {
        // https://developers.openai.com/api/docs/guides/reasoning
        // https://developers.openai.com/api/docs/models/gpt-5.1 (and 5.2 / 5.4)
        // https://developers.openai.com/api/docs/guides/fast-mode
        Provider::OpenAi => {
            if family(m, &["gpt-6.3-astra"]) {
                return Rules {
                    efforts: if p.protocol == "responses" {
                        &["low", "medium", "high", "xhigh", "max"]
                    } else {
                        &["low", "medium", "high", "xhigh"]
                    },
                    default: Some("medium"),
                    fast: true,
                };
            }
            if family(m, &["gpt-5.2", "gpt-5.4"]) {
                return Rules::efforts(&["none", "low", "medium", "high", "xhigh"], Some("none"));
            }
            if family(m, &["gpt-5.1"]) {
                return Rules::efforts(&["none", "low", "medium", "high"], Some("none"));
            }
            if family(m, &["gpt-5", "gpt-5-mini", "gpt-5-nano"]) {
                return Rules::efforts(&["minimal", "low", "medium", "high"], Some("medium"));
            }
            if family(m, &["o3", "o3-mini", "o4-mini"]) {
                return Rules::efforts(LEVELS, Some("medium"));
            }
        }
        // https://platform.claude.com/docs/en/build-with-claude/effort
        // https://platform.claude.com/docs/en/build-with-claude/thinking/adaptive
        // Older manual-budget models are intentionally not assigned invented
        // low/medium/high token budgets. Effort and adaptive thinking are native.
        Provider::Claude => {
            if family(m, &["claude-opus-4-6", "claude-sonnet-4-6"]) {
                return Rules::efforts(&["low", "medium", "high", "max"], Some("high"));
            }
            if family(
                m,
                &[
                    "claude-opus-5-5",
                    "claude-opus-5-6",
                    "claude-sonnet-5-6",
                    "claude-haiku-5-5",
                ],
            ) {
                return Rules::efforts(&["low", "medium", "high", "xhigh", "max"], Some("medium"));
            }
            if family(
                m,
                &[
                    "claude-opus-4-7",
                    "claude-opus-4-8",
                    "claude-opus-5",
                    "claude-sonnet-5",
                    "claude-sonnet-5-5",
                    "claude-fable-5",
                    "claude-fable-5-1",
                    "claude-fable-5-2",
                    "claude-mythos-5",
                    "claude-mythos-5-1",
                    "claude-mythos-5-2",
                ],
            ) {
                return Rules::efforts(&["low", "medium", "high", "xhigh", "max"], Some("high"));
            }
        }
        // https://ai.google.dev/api/generate-content#ThinkingConfig
        // https://cloud.google.com/vertex-ai/generative-ai/docs/thinking
        Provider::Gemini => {
            if family(m, &["gemini-2.5-flash", "gemini-2.5-flash-lite"]) {
                return Rules::efforts(&["disabled", "auto"], None);
            }
            if family(m, &["gemini-2.5-pro"]) {
                return Rules::efforts(&["auto"], None);
            }
            if m == "gemini-3-pro-preview" {
                return Rules::efforts(&["low", "high"], Some("high"));
            }
            if m == "gemini-3.1-pro-preview" {
                return Rules::efforts(LEVELS, Some("high"));
            }
            if m == "gemini-3-flash-preview" {
                return Rules::efforts(&["minimal", "low", "medium", "high"], Some("high"));
            }
            if matches!(m, "gemini-3.1-flash-lite" | "gemini-3.5-flash-lite") {
                return Rules::efforts(&["minimal", "low", "medium", "high"], Some("minimal"));
            }
            if matches!(m, "gemini-3.5-flash" | "gemini-3.6-flash") {
                return Rules::efforts(&["minimal", "low", "medium", "high"], Some("medium"));
            }
            if matches!(
                m,
                "gemini-3.7-flash" | "gemini-3.8-flash" | "gemini-argon" | "gemini-carbon"
            ) {
                return Rules::efforts(LEVELS, Some("medium"));
            }
            if matches!(m, "gemini-hydrogen" | "gemini-neon") {
                return Rules::efforts(&["low", "medium", "high", "xhigh"], Some("high"));
            }
            if m == "gemini-helium" {
                return Rules::efforts(
                    &["minimal", "low", "medium", "high", "xhigh"],
                    Some("high"),
                );
            }
        }
        // https://api-docs.deepseek.com/guides/thinking_mode/
        // https://api-docs.deepseek.com/quick_start/pricing/
        Provider::DeepSeek => {
            if matches!(
                m,
                "deepseek-flash"
                    | "deepseek-v4-pro"
                    | "deepseek-v4-flash"
                    | "deepseek-v4-flash-vision-exp"
            ) {
                return Rules::efforts(&["disabled", "low", "high", "max"], Some("high"));
            }
        }
        // https://help.aliyun.com/en/model-studio/deep-thinking
        // Explicit hybrid model IDs only: thinking-only Qwen variants cannot
        // accept enable_thinking=false, despite sharing the same Qwen prefix.
        Provider::Qwen => {
            if matches!(m, "qwen-plus" | "qwen-plus-latest" | "qwen-flash") {
                return Rules::efforts(TOGGLE, Some("disabled"));
            }
            if matches!(
                m,
                "qwen4-max"
                    | "qwen4-35b-a3b"
                    | "qwen3.8-max"
                    | "qwen3.8-max-0902"
                    | "qwen3.8-flash"
                    | "qwen3.8-27b"
                    | "qwen3.7-max"
                    | "qwen3.7-max-2026-05-20"
                    | "qwen3.7-max-2026-06-08"
                    | "qwen3.7-plus"
                    | "qwen3.7-plus-2026-05-26"
                    | "qwen3.7-flash"
                    | "qwen3.7-flash-2026-07-15"
                    | "qwen3.6-plus"
                    | "qwen3.6-plus-2026-04-02"
                    | "qwen3.6-flash"
                    | "qwen3.6-flash-2026-04-16"
                    | "qwen3.5-plus"
                    | "qwen3.5-plus-2026-02-15"
                    | "qwen3.5-flash"
                    | "qwen3.5-flash-2026-02-23"
                    | "qwen3.5-397b-a17b"
                    | "qwen3.5-122b-a10b"
                    | "qwen3.5-27b"
                    | "qwen3.5-35b-a3b"
            ) {
                return Rules::efforts(TOGGLE, Some("enabled"));
            }
        }
        // https://docs.bigmodel.cn/cn/guide/capabilities/thinking
        Provider::Glm => {
            if matches!(
                m,
                "glm-5.4" | "glm-5.3" | "glm-5.3-flash" | "glm-5.3-flashx"
            ) {
                return Rules::efforts(&["low", "high", "max"], None);
            }
            if matches!(m, "glm-5.2") {
                return Rules::efforts(&["disabled", "high", "max"], None);
            }
            if matches!(
                m,
                "glm-4.5"
                    | "glm-4.5-air"
                    | "glm-4.5v"
                    | "glm-4.6"
                    | "glm-4.7"
                    | "glm-5"
                    | "glm-5.1"
                    | "glm-5-turbo"
                    | "glm-5v-turbo"
            ) {
                return Rules::efforts(TOGGLE, Some("enabled"));
            }
        }
        // https://docs.volcengine.com/docs/ark/deep-thinking
        // Deployment endpoint IDs (ep-...) don't reveal the underlying model.
        Provider::Ark => {
            if matches!(
                m,
                "doubao-seed-evolving"
                    | "doubao-seed-2-2-turbo-261215"
                    | "coze-2-2-turbo-261215"
                    | "doubao-seed-2-1-pro-260915"
                    | "doubao-seed-2-1-lite-260915"
                    | "doubao-seed-2-1-pro-260628"
                    | "doubao-seed-2-1-turbo-260628"
                    | "doubao-seed-2-0-lite-260428"
            ) {
                return Rules::efforts(TOGGLE, Some("enabled"));
            }
        }
        // https://docs.siliconflow.cn/docs/api/chat-completions-post
        // https://docs.siliconflow.cn/docs/userguide/capabilities/reasoning
        Provider::Silicon => {
            if matches!(
                m,
                "pro/deepseek-ai/deepseek-v4"
                    | "deepseek-ai/deepseek-v4-flash"
                    | "pro/zai-org/glm-5.2"
            ) {
                return Rules::efforts(&["disabled", "high", "max"], Some("high"));
            }
            if matches!(
                m,
                "pro/deepseek-ai/deepseek-v3.2"
                    | "qwen/qwen3-235b-a22b"
                    | "qwen/qwen3-32b"
                    | "qwen/qwen3-30b-a3b"
                    | "qwen/qwen3-14b"
                    | "qwen/qwen3-8b"
            ) {
                return Rules::efforts(TOGGLE, None);
            }
        }
        Provider::Router | Provider::Unknown => (),
    }
    Rules::default()
}

fn effort_description(id: &str) -> &'static str {
    match id {
        "disabled" | "none" => "关闭可选的思考过程。",
        "enabled" => "启用思考，深度由模型决定。",
        "auto" => "由模型动态分配思考预算。",
        "minimal" => "尽量减少思考用量。",
        "low" => "较少思考，适合简单任务。",
        "medium" => "平衡思考深度与等待时间。",
        "high" => "更充分地思考，适合复杂任务。",
        "xhigh" => "投入更多思考，可能增加等待时间与用量。",
        "max" => "最高思考档位，可能显著增加等待时间与用量。",
        _ => "使用服务商提供的思考设置。",
    }
}

/// A ModelChoice for the frontend; metadata is the original model catalog row.
pub fn describe(profile: &Profile, model_id: &str, metadata: &V) -> V {
    let r = rules(profile, model_id);
    let mut efforts = r.efforts.to_vec();
    let provider = provider(profile);
    if provider == Provider::Router {
        // supported_parameters only proves a reasoning control exists; it does
        // not describe this model's effort ladder. Let OpenRouter select its
        // defaults instead of fabricating low/medium/high support.
        let supported = metadata["supported_parameters"].as_array();
        if supported.is_some_and(|items| items.iter().any(|v| v == "reasoning")) {
            efforts = TOGGLE.to_vec();
        }
    } else if provider == Provider::Claude && metadata["capabilities"]["effort"].is_object() {
        let caps = &metadata["capabilities"]["effort"];
        efforts.retain(|id| caps[*id]["supported"] == true);
        if caps["supported"] == false
            || metadata["capabilities"]["thinking"]["types"]["adaptive"]["supported"] == false
        {
            efforts.clear();
        }
    } else if provider == Provider::DeepSeek {
        if let Some(levels) = metadata["effort"]["supported_levels"].as_array() {
            efforts
                .retain(|id| *id == "disabled" || levels.iter().any(|v| v.as_str() == Some(*id)));
        }
    } else if provider == Provider::Gemini && metadata["thinking"] == false {
        efforts.clear();
    }
    let display_name = ["displayName", "display_name", "name"]
        .iter()
        .map(|key| text(metadata, key))
        .find(|s| !s.is_empty())
        .unwrap_or(model_id);
    let description = if !text(metadata, "description").is_empty() {
        text(metadata, "description")
    } else if efforts.is_empty() {
        "使用服务商默认生成设置。"
    } else {
        "可调整此模型支持的生成设置。"
    };
    let mut out = json!({
        "model": model_id, "displayName": display_name, "description": description,
        "supportedReasoningEfforts": efforts.iter().map(|id| json!({
            "reasoningEffort":id,"description":effort_description(id)
        })).collect::<Vec<_>>(),
        "serviceTiers": []
    });
    if let Some(default) = r.default.filter(|id| efforts.contains(id)) {
        out["defaultReasoningEffort"] = default.into();
    }
    if r.fast {
        out["serviceTiers"] = json!([
            {"id":"default","label":"Standard","description":"使用标准处理速度。"},
            {"id":"fast","label":"Fast","description":"请求更快处理，按服务商 Fast 价格计费；实际速度取决于服务可用性。"}
        ]);
    }
    out
}

fn supported_effort(p: &Profile, effort: &str) -> bool {
    if provider(p) == Provider::Router {
        return TOGGLE.contains(&effort);
    }
    rules(p, &p.model).efforts.contains(&effort)
}
fn supported_tier(p: &Profile, tier: &str) -> bool {
    rules(p, &p.model).fast && matches!(tier, "default" | "fast" | "priority" | "auto")
}

/// Validate before making a request. Empty choices mean omit the parameter;
/// incompatible saved options are surfaced instead of silently being ignored.
pub fn validate(p: &Profile) -> Result<()> {
    for (key, label) in [("reasoningEffort", "思考强度"), ("serviceTier", "生成速度")] {
        match p.options.get(key) {
            None | Some(V::Null) => continue,
            Some(V::String(s)) if s.is_empty() => continue,
            Some(V::String(s))
                if if key == "reasoningEffort" {
                    supported_effort(p, s)
                } else {
                    supported_tier(p, s)
                } =>
            {
                continue
            }
            _ => {
                return Err(format!(
                    "当前模型或接口不支持已保存的{label}，请在模型与生成设置中重新选择或恢复默认"
                ))
            }
        }
    }
    Ok(())
}

/// Apply only verified protocol mappings. request() validates first; keeping this
/// helper defensive also prevents unknown options leaking through payload users.
pub(crate) fn apply(p: &Profile, body: &mut V) {
    let effort = text(&p.options, "reasoningEffort");
    let tier = text(&p.options, "serviceTier");
    if !tier.is_empty() && supported_tier(p, tier) {
        body["service_tier"] = if tier == "priority" { "fast" } else { tier }.into();
    }
    if effort.is_empty() || !supported_effort(p, effort) {
        return;
    }
    match provider(p) {
        Provider::OpenAi => {
            if p.protocol == "responses" {
                body["reasoning"] = json!({"effort":effort});
            } else {
                body["reasoning_effort"] = effort.into();
            }
        }
        Provider::Claude => {
            body["thinking"] = json!({"type":"adaptive"});
            body["output_config"] = json!({"effort":effort});
        }
        Provider::Gemini => {
            body["generationConfig"]["thinkingConfig"] = if matches!(effort, "auto" | "disabled") {
                json!({"thinkingBudget":if effort == "disabled" {0} else {-1}})
            } else {
                json!({"thinkingLevel":effort.to_ascii_uppercase()})
            };
        }
        Provider::DeepSeek => {
            if p.protocol == "responses" {
                body["reasoning"] =
                    json!({"effort":if effort == "disabled" {"none"} else {effort}});
            } else {
                body["thinking"] =
                    json!({"type":if effort == "disabled" {"disabled"} else {"enabled"}});
                if effort != "disabled" {
                    body["reasoning_effort"] = effort.into();
                }
            }
        }
        Provider::Qwen => {
            body["enable_thinking"] = (effort == "enabled").into();
        }
        Provider::Silicon => {
            body["enable_thinking"] = (effort != "disabled").into();
            if !matches!(effort, "enabled" | "disabled") {
                body["reasoning_effort"] = effort.into();
            }
        }
        Provider::Glm | Provider::Ark => {
            body["thinking"] =
                json!({"type":if effort == "disabled" {"disabled"} else {"enabled"}});
            if !matches!(effort, "enabled" | "disabled") {
                body["reasoning_effort"] = effort.into();
            }
        }
        Provider::Router => {
            body["reasoning"] = json!({"enabled":effort == "enabled"});
        }
        Provider::Unknown => (),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn profile(url: &str, protocol: &str, model: &str, effort: &str) -> Profile {
        Profile {
            url: url.into(),
            protocol: protocol.into(),
            model: model.into(),
            key: String::new(),
            options: json!({"reasoningEffort":effort}),
        }
    }
    fn payload(p: &Profile) -> V {
        p.payload(&[json!({"user":true,"body":"hello"})], "system")
            .1
    }
    #[test]
    fn native_protocols_use_native_controls() {
        let c = profile(
            "https://api.anthropic.com/v1",
            "claude",
            "claude-sonnet-4-6",
            "high",
        );
        assert!(validate(&c).is_ok());
        let b = payload(&c);
        assert_eq!(b["thinking"], json!({"type":"adaptive"}));
        assert_eq!(b["output_config"]["effort"], "high");
        assert!(
            b.get("reasoning_effort").is_none()
                && b.get("reasoning").is_none()
                && b.get("service_tier").is_none()
        );
        let g = profile(
            "https://generativelanguage.googleapis.com/v1beta",
            "gemini",
            "gemini-3.1-pro-preview",
            "medium",
        );
        assert!(validate(&g).is_ok());
        let b = payload(&g);
        assert_eq!(
            b["generationConfig"]["thinkingConfig"],
            json!({"thinkingLevel":"MEDIUM"})
        );
        assert!(b.get("thinking").is_none() && b.get("reasoning_effort").is_none());
    }
    #[test]
    fn budget_controls_do_not_invent_effort_budgets() {
        let mut g = profile(
            "https://generativelanguage.googleapis.com/v1beta",
            "gemini",
            "gemini-2.5-flash",
            "disabled",
        );
        assert_eq!(
            payload(&g)["generationConfig"]["thinkingConfig"],
            json!({"thinkingBudget":0})
        );
        g.options["reasoningEffort"] = "auto".into();
        assert_eq!(
            payload(&g)["generationConfig"]["thinkingConfig"],
            json!({"thinkingBudget":-1})
        );
        g.model = "gemini-2.5-pro".into();
        g.options["reasoningEffort"] = "disabled".into();
        assert!(validate(&g).is_err());
        g.options = json!({});
        assert!(payload(&g).get("generationConfig").is_none());
    }
    #[test]
    fn compatible_providers_keep_parameters_isolated() {
        let q = profile(
            "https://dashscope.aliyuncs.com/compatible-mode/v1",
            "chat",
            "qwen-plus",
            "enabled",
        );
        assert_eq!(payload(&q)["enable_thinking"], true);
        assert!(payload(&q).get("reasoning_effort").is_none());
        let d = profile("https://api.deepseek.com", "chat", "deepseek-flash", "high");
        assert_eq!(payload(&d)["thinking"]["type"], "enabled");
        assert_eq!(payload(&d)["reasoning_effort"], "high");
        assert!(payload(&d).get("enable_thinking").is_none());
        let z = profile(
            "https://open.bigmodel.cn/api/paas/v4",
            "chat",
            "glm-5.4",
            "disabled",
        );
        assert!(validate(&z).is_err());
        assert!(payload(&z).get("thinking").is_none());
        let z = profile(
            "https://open.bigmodel.cn/api/paas/v4",
            "chat",
            "glm-5.4",
            "low",
        );
        assert_eq!(payload(&z)["reasoning_effort"], "low");
    }
    #[test]
    fn disabled_is_mapped_per_provider_without_service_tier_leaks() {
        let cases = [
            (
                "https://api.deepseek.com",
                "responses",
                "deepseek-flash",
                "reasoning",
                json!({"effort":"none"}),
            ),
            (
                "https://open.bigmodel.cn/api/paas/v4",
                "chat",
                "glm-4.7",
                "thinking",
                json!({"type":"disabled"}),
            ),
            (
                "https://ark.cn-beijing.volces.com/api/v3",
                "responses",
                "doubao-seed-2-1-pro-260915",
                "thinking",
                json!({"type":"disabled"}),
            ),
            (
                "https://api.siliconflow.cn/v1",
                "chat",
                "Qwen/Qwen3-32B",
                "enable_thinking",
                json!(false),
            ),
        ];
        for (url, protocol, model, field, expected) in cases {
            let mut p = profile(url, protocol, model, "disabled");
            assert!(validate(&p).is_ok());
            assert_eq!(payload(&p)[field], expected);
            assert!(payload(&p).get("reasoning_effort").is_none());
            p.options["serviceTier"] = "fast".into();
            assert!(validate(&p).is_err());
            assert!(payload(&p).get("service_tier").is_none());
        }
    }
    #[test]
    fn unknown_models_endpoints_and_variants_are_default_only() {
        for p in [
            profile("https://api.openai.com/v1", "responses", "unknown", "high"),
            profile("https://proxy.example/v1", "responses", "gpt-5.2", "high"),
            profile(
                "https://api.openai.com/v1/unknown",
                "responses",
                "gpt-5.2",
                "high",
            ),
            profile("https://api.openai.com/v1", "chat", "gpt-5.2-pro", "none"),
            profile(
                "https://dashscope.aliyuncs.com/compatible-mode/v1",
                "chat",
                "qwen3.7-max-preview",
                "disabled",
            ),
        ] {
            assert_eq!(
                describe(&p, &p.model, &V::Null)["supportedReasoningEfforts"],
                json!([])
            );
            assert!(validate(&p).is_err());
            let body = payload(&p);
            for field in [
                "reasoning",
                "reasoning_effort",
                "thinking",
                "enable_thinking",
                "service_tier",
            ] {
                assert!(body.get(field).is_none(), "unexpected {field}");
            }
        }
    }
    #[test]
    fn openai_protocols_have_distinct_effort_ranges_and_tiers() {
        let mut p = profile(
            "https://api.openai.com/v1",
            "responses",
            "gpt-6.3-astra",
            "max",
        );
        p.options["serviceTier"] = "fast".into();
        assert!(validate(&p).is_ok());
        assert_eq!(payload(&p)["reasoning"]["effort"], "max");
        assert_eq!(payload(&p)["service_tier"], "fast");
        p.protocol = "chat".into();
        assert!(validate(&p).is_err());
        p.options["reasoningEffort"] = "xhigh".into();
        assert!(validate(&p).is_ok());
        assert_eq!(payload(&p)["reasoning_effort"], "xhigh");
        assert!(payload(&p).get("reasoning").is_none());
        p.model = "gpt-5.2".into();
        assert!(validate(&p).is_err()); // no evidence for this speed tier
    }
    #[test]
    fn openrouter_requires_metadata_and_uses_boolean_reasoning() {
        let p = profile(
            "https://openrouter.ai/api/v1",
            "chat",
            "vendor/model",
            "enabled",
        );
        assert_eq!(
            describe(&p, &p.model, &V::Null)["supportedReasoningEfforts"],
            json!([])
        );
        let choice = describe(&p, &p.model, &json!({"supported_parameters":["reasoning"]}));
        assert_eq!(
            choice["supportedReasoningEfforts"]
                .as_array()
                .unwrap()
                .len(),
            2
        );
        assert_eq!(payload(&p)["reasoning"], json!({"enabled":true}));
        let mut off = p;
        off.options["reasoningEffort"] = "disabled".into();
        assert_eq!(payload(&off)["reasoning"], json!({"enabled":false}));
        off.options["reasoningEffort"] = "high".into();
        assert!(validate(&off).is_err());
    }
    #[test]
    fn metadata_can_narrow_but_never_invent_capabilities() {
        let p = profile(
            "https://api.anthropic.com/v1",
            "claude",
            "claude-opus-4-6",
            "high",
        );
        let metadata = json!({"capabilities":{"effort":{"supported":true,"low":{"supported":true},"high":{"supported":false}}}});
        let choice = describe(&p, &p.model, &metadata);
        assert_eq!(
            choice["supportedReasoningEfforts"],
            json!([{"reasoningEffort":"low","description":effort_description("low")} ])
        );
        assert!(choice.get("defaultReasoningEffort").is_none());
        assert_eq!(
            describe(&p, "unknown-new-model", &metadata)["supportedReasoningEfforts"],
            json!([])
        );
    }
}
