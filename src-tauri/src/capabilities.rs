//! A provider's explicit effort list takes precedence over the built-in
//! fallback. The selected protocol still determines how the value is sent.
pub(crate) mod catalog;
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
    // Compatible APIs with no built-in ladder. Only explicit levels apply.
    CatalogOnly,
    Unknown,
}

fn provider(p: &Profile) -> Provider {
    // Match the complete base URL as well as the protocol. A custom OpenAI-like
    // endpoint is not evidence that it accepts OpenAI's optional parameters.
    match (
        crate::tool_providers::canonical(&p.url),
        p.protocol.as_str(),
    ) {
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
        ("https://api.x.ai/v1", "chat" | "responses")
        | (
            "https://api.moonshot.cn/v1"
            | "https://api.moonshot.ai/v1"
            | "https://tokenhub.tencentmaas.com/v1"
            | "https://api.hunyuan.cloud.tencent.com/v1"
            | "https://api.minimax.cn/v1"
            | "https://api.minimax.io/v1"
            | "https://api.mistral.ai/v1",
            "chat",
        ) => Provider::CatalogOnly,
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

// https://developers.openai.com/api/docs/guides/reasoning
// https://developers.openai.com/api/docs/models/gpt-5.1 (and 5.2 / 5.4)
// https://developers.openai.com/api/docs/guides/fast-mode
fn openai_rules(p: &Profile, m: &str, snapshots: bool) -> Rules {
    let matches = |names: &[&str]| {
        if snapshots {
            family(m, names)
        } else {
            names.contains(&m)
        }
    };
    if matches(&["gpt-6.3-astra"]) {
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
    if matches(&["gpt-5.2", "gpt-5.4"]) {
        return Rules::efforts(&["none", "low", "medium", "high", "xhigh"], Some("none"));
    }
    if matches(&["gpt-5.1"]) {
        return Rules::efforts(&["none", "low", "medium", "high"], Some("none"));
    }
    if matches(&["gpt-5", "gpt-5-mini", "gpt-5-nano"]) {
        return Rules::efforts(&["minimal", "low", "medium", "high"], Some("medium"));
    }
    if matches(&["o3", "o3-mini", "o4-mini"]) {
        return Rules::efforts(LEVELS, Some("medium"));
    }
    Rules::default()
}

// Only exact model IDs on custom gateways are eligible. A nonstandard path or
// protocol on an official host must not bypass its native provider rules.
fn gateway_rules(p: &Profile, model: &str) -> Rules {
    if provider(p) != Provider::Unknown || !matches!(p.protocol.as_str(), "chat" | "responses") {
        return Rules::default();
    }
    let r = openai_rules(p, &model.to_ascii_lowercase(), false);
    if r.efforts.is_empty() && !r.fast {
        return r;
    }
    if !gateway_endpoint(p) {
        return Rules::default();
    }
    r
}

fn gateway_endpoint(p: &Profile) -> bool {
    let Ok(base) = crate::model::valid_url(&p.url) else {
        return false;
    };
    let Ok(url) = reqwest::Url::parse(&base) else {
        return false;
    };
    let host = url.host_str().map(|s| s.trim_end_matches('.'));
    crate::identity::api_host_provider(host).is_none()
        && !host.is_some_and(|h| h.ends_with(".openrouter.ai") || h.ends_with(".openai.com"))
}

fn rules(p: &Profile, model: &str) -> Rules {
    let m = model.trim_start_matches("models/").to_ascii_lowercase();
    let m = m.as_str();
    match provider(p) {
        Provider::OpenAi => return openai_rules(p, m, true),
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
        Provider::Router | Provider::CatalogOnly | Provider::Unknown => (),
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
        "max" => "深入思考，可能显著增加等待时间与用量。",
        "ultra" => "适合需要深入推理的复杂任务，等待时间与用量可能更高。",
        _ => "使用服务商提供的思考设置。",
    }
}

fn effort_choices(efforts: &[&str]) -> Vec<V> {
    efforts
        .iter()
        .map(|id| {
            json!({
                "reasoningEffort":id,"description":effort_description(id)
            })
        })
        .collect()
}

fn fast_tier() -> V {
    json!({"id":"fast","label":"Fast","description":"请求更快处理，按服务商 Fast 价格计费；实际速度取决于服务可用性。"})
}

#[derive(Default)]
struct Controls<'a> {
    efforts: Vec<&'a str>,
    default: Option<&'a str>,
    fast: bool,
    declared: bool,
}

impl From<Rules> for Controls<'_> {
    fn from(r: Rules) -> Self {
        Self {
            efforts: r.efforts.to_vec(),
            default: r.default,
            fast: r.fast,
            declared: false,
        }
    }
}

fn level_id(item: &V) -> Option<&str> {
    if item["supported"] == false || item["enabled"] == false {
        return None;
    }
    item.as_str()
        .or_else(|| {
            [
                "reasoningEffort",
                "reasoning_effort",
                "id",
                "value",
                "level",
            ]
            .iter()
            .find_map(|key| item[*key].as_str())
        })
        .filter(|id| crate::model::valid_option(id))
}

// Some catalogs expose the same information in multiple forms. Intersect
// conflicting declarations, preserve the provider's order and respect [].
fn declared_levels<'a>(metadata: &'a V, protocol: &str) -> Option<Vec<&'a str>> {
    let caps = &metadata["capabilities"];
    let mut result: Option<Vec<&str>> = None;
    let mut intersect = |levels: Vec<&'a str>| {
        if let Some(current) = result.as_mut() {
            current.retain(|level| levels.contains(level));
        } else {
            result = Some(levels);
        }
    };
    for field in [
        &metadata["supported_reasoning_efforts"],
        &metadata["supportedReasoningEfforts"],
        &metadata["reasoning_efforts"],
        &metadata["effort"]["supported_levels"],
        &metadata["reasoning"]["supported_efforts"],
        &metadata["reasoning"]["supported_levels"],
        &metadata["reasoning_effort"]["enum"],
        &metadata["reasoning"]["effort"]["enum"],
        &caps["supported_reasoning_efforts"],
        &caps["reasoning"]["supported_efforts"],
        &caps["effort"]["supported_levels"],
        &metadata["supportedThinkingLevels"],
    ] {
        if let Some(items) = field.as_array() {
            let mut levels = Vec::new();
            for id in items.iter().filter_map(level_id) {
                if !levels.contains(&id) {
                    levels.push(id);
                    if levels.len() == 32 {
                        break;
                    }
                }
            }
            intersect(levels);
        }
    }
    if protocol == "claude" {
        if let Some(flags) = caps["effort"].as_object() {
            let mut levels = Vec::new();
            for (key, item) in flags {
                if item["supported"].is_boolean()
                    && crate::model::valid_option(key)
                    && item["supported"] == true
                {
                    levels.push(key.as_str());
                }
            }
            if !levels.is_empty() || flags.values().any(|item| item["supported"].is_boolean()) {
                let order = ["minimal", "low", "medium", "high", "xhigh", "max", "ultra"];
                levels.sort_by_key(|id| {
                    order
                        .iter()
                        .position(|key| key == id)
                        .unwrap_or(order.len())
                });
                levels.truncate(32);
                intersect(levels);
            }
        }
    }
    result
}

fn resolve<'a>(p: &Profile, model: &str, metadata: &'a V) -> Controls<'a> {
    let vendor = provider(p);
    let mut out: Controls = if vendor == Provider::Unknown {
        gateway_rules(p, model).into()
    } else {
        rules(p, model).into()
    };
    if metadata.is_null() {
        return out;
    }
    let protocol = p.protocol.as_str();
    let params = metadata["supported_parameters"]
        .as_array()
        .or_else(|| metadata["supportedParameters"].as_array());
    let accepts = |fields: &[&str]| {
        params.is_none_or(|items| {
            items
                .iter()
                .any(|v| v.as_str().is_some_and(|s| fields.contains(&s)))
        })
    };
    let allowed = match vendor {
        Provider::Router => accepts(&["reasoning", "reasoning.effort"]),
        Provider::Qwen => accepts(&["enable_thinking", "reasoning_effort"]),
        Provider::Glm | Provider::Ark => accepts(&["thinking", "reasoning_effort"]),
        Provider::Silicon => accepts(&["enable_thinking", "reasoning_effort"]),
        Provider::DeepSeek if protocol == "chat" => accepts(&["thinking", "reasoning_effort"]),
        _ => match protocol {
            "responses" => accepts(&["reasoning", "reasoning.effort"]),
            "chat" => accepts(&["reasoning_effort"]),
            "claude" => accepts(&["thinking", "output_config", "output_config.effort"]),
            "gemini" => accepts(&["thinkingConfig", "thinkingLevel", "generationConfig"]),
            _ => false,
        },
    };
    if vendor == Provider::Router && params.is_some() && accepts(&["reasoning"]) {
        out.efforts = TOGGLE.to_vec();
    }
    let caps = &metadata["capabilities"];
    if !allowed
        || metadata["reasoning"] == false
        || metadata["thinking"] == false
        || metadata["reasoning"]["supported"] == false
        || metadata["effort"]["supported"] == false
        || caps["effort"]["supported"] == false
        || caps["reasoning"] == false
        || caps["thinking"]["types"]["adaptive"]["supported"] == false
    {
        out.efforts.clear();
    } else if let Some(mut declared) = declared_levels(metadata, protocol) {
        out.declared = true;
        // A toggle-only API cannot encode an arbitrary effort in a boolean.
        if vendor == Provider::Qwen && (params.is_none() || !accepts(&["reasoning_effort"])) {
            declared.retain(|id| TOGGLE.contains(id));
        }
        if vendor == Provider::Unknown && !gateway_endpoint(p) {
            declared.clear();
        }
        if matches!(
            vendor,
            Provider::DeepSeek | Provider::Glm | Provider::Ark | Provider::Silicon
        ) && protocol == "chat"
            && !accepts(&["reasoning_effort"])
        {
            declared.retain(|id| TOGGLE.contains(id));
        }
        out.efforts = declared;
    }
    let default = [
        &metadata["default_reasoning_effort"],
        &metadata["defaultReasoningEffort"],
        &metadata["effort"]["default"],
        &metadata["reasoning"]["default_effort"],
    ]
    .into_iter()
    .find_map(V::as_str)
    .or(out.default);
    out.default = default.filter(|id| out.efforts.contains(id));
    out.fast &= accepts(&["service_tier"]);
    if let Some(tiers) = metadata["supported_service_tiers"].as_array() {
        out.fast &= tiers.iter().any(|tier| level_id(tier) == Some("fast"));
    }
    out
}

fn render(choice: &mut V, gateway: bool, controls: &Controls<'_>) {
    choice["supportedReasoningEfforts"] = json!([]);
    choice["serviceTiers"] = json!([]);
    for key in ["compatibility", "defaultReasoningEffort"] {
        choice.as_object_mut().unwrap().remove(key);
    }
    if gateway && controls.efforts.is_empty() && !controls.fast {
        return;
    }
    let target = if gateway {
        &mut choice["compatibility"]
    } else {
        choice
    };
    target["supportedReasoningEfforts"] = json!(effort_choices(&controls.efforts));
    target["serviceTiers"] = json!([]);
    if gateway && !controls.efforts.is_empty() {
        target["effortSource"] = if controls.declared {
            "catalog"
        } else {
            "fallback"
        }
        .into();
    }
    if !gateway {
        if let Some(default) = controls.default {
            target["defaultReasoningEffort"] = default.into();
        }
    }
    if controls.fast {
        target["serviceTiers"] = if gateway {
            json!([fast_tier()])
        } else {
            json!([{"id":"default","label":"Standard","description":"使用标准处理速度。"},fast_tier()])
        };
    }
}

pub fn describe(profile: &Profile, model_id: &str, metadata: &V) -> V {
    let controls = resolve(profile, model_id, metadata);
    let display_name = ["displayName", "display_name", "name"]
        .iter()
        .map(|key| text(metadata, key))
        .find(|s| !s.is_empty())
        .unwrap_or(model_id);
    let description = if !text(metadata, "description").is_empty() {
        text(metadata, "description")
    } else if controls.efforts.is_empty() && !controls.fast {
        "使用服务商默认生成设置。"
    } else {
        "可调整此模型支持的生成设置。"
    };
    let mut choice = json!({"model":model_id,"displayName":display_name,"description":description});
    render(
        &mut choice,
        provider(profile) == Provider::Unknown,
        &controls,
    );
    choice
}

fn request_rules(p: &Profile) -> Controls<'_> {
    if provider(p) == Provider::Unknown && p.options["gatewayOptions"] != true {
        return Controls::default();
    }
    if let Some(controls) = catalog::bound(p) {
        return controls;
    }
    if provider(p) == Provider::Router {
        return Rules::efforts(TOGGLE, None).into();
    }
    resolve(p, &p.model, &V::Null)
}
fn supported_tier(p: &Profile, r: &Controls<'_>, tier: &str) -> bool {
    r.fast
        && (tier == "fast"
            || (provider(p) == Provider::OpenAi && matches!(tier, "default" | "priority" | "auto")))
}

/// Validate before making a request. Empty choices mean omit the parameter;
/// incompatible saved options are surfaced instead of silently being ignored.
pub fn validate(p: &Profile) -> Result<()> {
    let r = request_rules(p);
    for (key, label) in [("reasoningEffort", "思考强度"), ("serviceTier", "生成速度")] {
        match p.options.get(key) {
            None | Some(V::Null) => continue,
            Some(V::String(s)) if s.is_empty() => continue,
            Some(V::String(s))
                if if key == "reasoningEffort" {
                    r.efforts.contains(&s.as_str())
                } else {
                    supported_tier(p, &r, s)
                } =>
            {
                continue
            }
            _ => {
                return Err(format!(
                    "当前模型目录不支持已保存的{label}，请点击模型名刷新目录，重新选择或恢复默认"
                ))
            }
        }
    }
    Ok(())
}

/// Apply only verified protocol mappings. request() validates first; keeping this
/// helper defensive also prevents unknown options leaking through payload users.
pub(crate) fn apply(p: &Profile, body: &mut V) {
    let r = request_rules(p);
    let effort = text(&p.options, "reasoningEffort");
    let tier = text(&p.options, "serviceTier");
    if !tier.is_empty() && supported_tier(p, &r, tier) {
        body["service_tier"] = if tier == "priority" { "fast" } else { tier }.into();
    }
    if effort.is_empty() || !r.efforts.contains(&effort) {
        return;
    }
    match provider(p) {
        Provider::OpenAi | Provider::CatalogOnly | Provider::Unknown
            if matches!(p.protocol.as_str(), "responses" | "chat") =>
        {
            if p.protocol == "responses" {
                body["reasoning"] = json!({"effort":effort});
            } else {
                body["reasoning_effort"] = effort.into();
            }
        }
        Provider::Claude | Provider::Unknown if p.protocol == "claude" => {
            body["thinking"] = json!({"type":"adaptive"});
            body["output_config"] = json!({"effort":effort});
        }
        Provider::Gemini | Provider::Unknown if p.protocol == "gemini" => {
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
            if TOGGLE.contains(&effort) {
                body["enable_thinking"] = (effort == "enabled").into();
            } else {
                body["reasoning_effort"] = effort.into();
            }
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
            body["reasoning"] = if TOGGLE.contains(&effort) {
                json!({"enabled":effort == "enabled"})
            } else {
                json!({"effort":effort})
            };
        }
        _ => (),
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
    fn gateway_controls_are_optional_and_follow_the_selected_protocol() {
        for (protocol, level, count) in [("responses", "max", 5), ("chat", "xhigh", 4)] {
            let mut p = profile("https://gateway.example/v1", protocol, "gpt-6.3-astra", "");
            let choice = describe(&p, &p.model, &V::Null);
            assert_eq!(choice["supportedReasoningEfforts"], json!([]));
            assert_eq!(choice["serviceTiers"], json!([]));
            let compat = &choice["compatibility"];
            assert_eq!(
                compat["supportedReasoningEfforts"]
                    .as_array()
                    .unwrap()
                    .len(),
                count
            );
            assert_eq!(compat["serviceTiers"], json!([fast_tier()]));
            assert!(compat.get("defaultReasoningEffort").is_none());
            assert!(compat.get("defaultServiceTier").is_none());
            p.options = json!({"gatewayOptions":true,"reasoningEffort":level,"serviceTier":"fast"});
            assert!(validate(&p).is_ok());
            let b = payload(&p);
            assert_eq!(b["service_tier"], "fast");
            assert!(b.get("gatewayOptions").is_none());
            if protocol == "responses" {
                assert_eq!(b["reasoning"], json!({"effort":level}));
                assert!(b.get("reasoning_effort").is_none());
            } else {
                assert_eq!(b["reasoning_effort"], level);
                assert!(b.get("reasoning").is_none());
                p.options["reasoningEffort"] = "max".into();
                assert!(validate(&p).is_err());
                assert!(payload(&p).get("reasoning_effort").is_none());
            }
        }
    }
    #[test]
    fn gateway_defaults_omit_fields_and_legacy_choices_require_explicit_opt_in() {
        let mut p = profile("http://localhost:8888/v1", "responses", "gpt-6.3-astra", "");
        for options in [
            json!({}),
            json!({"gatewayOptions":true,"reasoningEffort":"","serviceTier":""}),
        ] {
            p.options = options;
            assert!(validate(&p).is_ok());
            let b = payload(&p);
            assert!(b.get("reasoning").is_none() && b.get("service_tier").is_none());
        }
        for marker in [V::Null, json!(false), json!(1), json!("true")] {
            p.options =
                json!({"gatewayOptions":marker,"reasoningEffort":"high","serviceTier":"fast"});
            assert!(validate(&p).is_err());
            let b = payload(&p);
            assert!(b.get("reasoning").is_none() && b.get("service_tier").is_none());
        }
        p.options = json!({"gatewayOptions":true,"serviceTier":"priority"});
        assert!(validate(&p).is_err());
        assert!(payload(&p).get("service_tier").is_none());
        p.options = json!({"gatewayOptions":true,"reasoningEffort":"high"});
        p.model = "o3-mini".into();
        assert!(validate(&p).is_ok());
        assert_eq!(payload(&p)["reasoning"]["effort"], "high");
        p.options["serviceTier"] = "fast".into();
        assert!(validate(&p).is_err());
        assert!(payload(&p).get("service_tier").is_none());
    }
    #[test]
    fn gateway_opt_in_cannot_override_hosts_protocols_or_unrecognized_models() {
        let custom = "https://gateway.example/v1";
        let model = "gpt-6.3-astra";
        for (base, protocol, id) in [
            ("https://api.openai.com/v1/extra", "responses", model),
            ("https://api.openai.com.:8123/v1", "responses", model),
            ("https://openrouter.ai/v1", "chat", model),
            ("https://openrouter.ai/api/v1", "chat", model),
            ("https://api.deepseek.com", "chat", model),
            ("http://gateway.example/v1", "chat", model),
            (custom, "gemini", model),
            (custom, "claude", model),
            (custom, "responses", "gpt-6.3-astra-preview"),
            (custom, "responses", "vendor/gpt-6.3-astra"),
            (custom, "chat", "gpt-5.2-pro"),
            (custom, "chat", "unknown"),
        ] {
            let mut p = profile(base, protocol, id, "high");
            p.options["gatewayOptions"] = true.into();
            let choice = describe(
                &p,
                id,
                &json!({"supported_parameters":["reasoning","reasoning_effort","service_tier"]}),
            );
            assert!(
                choice.get("compatibility").is_none(),
                "{base} {protocol} {id}"
            );
            assert!(validate(&p).is_err());
            let b = payload(&p);
            assert!(b.get("reasoning").is_none() && b.get("reasoning_effort").is_none());
        }
        let mut native = profile("https://api.openai.com/v1", "responses", model, "max");
        native.options["gatewayOptions"] = true.into();
        let choice = describe(&native, model, &V::Null);
        assert!(choice.get("compatibility").is_none());
        assert_eq!(choice["defaultReasoningEffort"], "medium");
        assert!(validate(&native).is_ok());
    }
    #[test]
    fn gateway_declared_levels_override_fallback_but_respect_protocol_and_tier() {
        let mut p = profile("https://gateway.example/v1", "chat", "gpt-6.3-astra", "");
        let metadata = json!({
            "supported_parameters":["reasoning_effort","service_tier"],
            "supported_reasoning_efforts":["high","max","ultra","ultra","invalid option",null],
            "supported_service_tiers":["default","invented"]
        });
        let choice = describe(&p, &p.model, &metadata);
        let compat = &choice["compatibility"];
        assert_eq!(
            compat["supportedReasoningEfforts"],
            json!(effort_choices(&["high", "max", "ultra"]))
        );
        assert_eq!(compat["serviceTiers"], json!([]));
        let no_options = json!({"supported_parameters":["temperature"]});
        assert!(describe(&p, &p.model, &no_options)
            .get("compatibility")
            .is_none());
        let speed = json!({"supported_parameters":["service_tier"]});
        let choice = describe(&p, &p.model, &speed);
        assert_eq!(
            choice["compatibility"]["supportedReasoningEfforts"],
            json!([])
        );
        assert_eq!(choice["compatibility"]["serviceTiers"][0]["id"], "fast");
        assert!(describe(&p, "gpt-5.2", &speed)
            .get("compatibility")
            .is_none());
        p.protocol = "responses".into();
        assert!(describe(&p, &p.model, &metadata)
            .get("compatibility")
            .is_none());
        let responses =
            json!({"supported_parameters":["reasoning"],"effort":{"supported_levels":["max"]}});
        let choice = describe(&p, &p.model, &responses);
        assert_eq!(
            choice["compatibility"]["supportedReasoningEfforts"],
            json!(effort_choices(&["max"]))
        );
        assert_eq!(choice["compatibility"]["serviceTiers"], json!([]));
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
    fn explicit_claude_flags_work_even_for_new_models() {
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
            json!(effort_choices(&["low"]))
        );
        assert_eq!(
            describe(
                &p,
                "unknown-new-model",
                &json!({"capabilities":{"effort":{"supported":true}}})
            )["supportedReasoningEfforts"],
            json!([])
        );
    }

    #[test]
    fn advertised_levels_are_validated_and_never_inferred_from_a_name() {
        let p = profile("https://gateway.example/v1", "responses", "future.1", "");
        let metadata = json!({
            "supportedReasoningEfforts":[{"reasoningEffort":"max"},{"reasoningEffort":"ultra"},
                {"id":"extended_v2"},{"id":"ultra"},{"id":"not allowed"},{"value":"lite","supported":false}],
            "effort":{"supported_levels":["ultra","extended_v2","lite"]}
        });
        assert_eq!(
            resolve(&p, &p.model, &metadata).efforts,
            ["ultra", "extended_v2"]
        );
        for row in [
            json!({"supportedReasoningEfforts":[]}),
            json!({"supported_parameters":["reasoning"]}),
            json!({"thinking":false,"supported_reasoning_efforts":["ultra"]}),
            json!({"supported_parameters":["reasoning_effort"],"supported_reasoning_efforts":["ultra"]}),
            json!({"supported_reasoning_efforts":[false,"","bad id",{"id":"bad/value"}]}),
        ] {
            assert!(describe(&p, &p.model, &row).get("compatibility").is_none());
        }
        let qwen = profile(
            "https://dashscope.aliyuncs.com/compatible-mode/v1",
            "chat",
            "qwen-plus",
            "",
        );
        assert!(resolve(&qwen, &qwen.model, &metadata).efforts.is_empty());
        let official = profile(
            "https://api.openai.com/v1",
            "responses",
            "gpt-6.3-astra",
            "",
        );
        let choice = describe(
            &official,
            &official.model,
            &json!({"supportedReasoningEfforts":["max","ultra"],"defaultReasoningEffort":"ultra"}),
        );
        assert_eq!(choice["defaultReasoningEffort"], "ultra");
        assert_eq!(
            choice["supportedReasoningEfforts"],
            json!(effort_choices(&["max", "ultra"]))
        );
        assert!(payload(&official).get("reasoning").is_none());
    }
}
