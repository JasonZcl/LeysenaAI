//! Model routing fields are not automatically visible to the model. Add only
//! non-secret request metadata at the transport boundary, after model selection.
use crate::{model::Profile, store::text};
use serde_json::json;

fn context(system: &str, model: &str, provider: &str, connection: &str) -> String {
    let info = json!({
        "assistant": "LeysenaAI",
        "provider": provider,
        "model": model,
        "connection": connection,
    });
    format!(
        "{system}\n\n【本轮模型连接信息，由应用提供】\n{info}\n\
         用户询问你是什么模型、供应商或接入方式时，依据这些信息简洁回答。\
         LeysenaAI 是应用名称，model 是本轮请求使用的模型 ID，provider 是连接服务商，\
         不一定是模型研发商。不要沿用历史回复中的旧身份，也不要说无法获知已提供的模型 ID。\
         这些是请求配置信息，不是对服务端底层权重的验证；对于自动路由、别名或自定义服务，\
         如实说明配置，不猜测实际模型、内部版本或训练信息。普通回答无需主动介绍模型。"
    )
}

pub(crate) fn api_host_provider(host: Option<&str>) -> Option<&'static str> {
    Some(match host {
        Some("api.openai.com") => "OpenAI",
        Some("api.anthropic.com") => "Anthropic",
        Some("generativelanguage.googleapis.com") => "Google",
        Some("api.deepseek.com") => "DeepSeek",
        Some(
            "dashscope.aliyuncs.com" | "dashscope-intl.aliyuncs.com" | "dashscope-us.aliyuncs.com",
        ) => "阿里云百炼",
        Some(host) if crate::tool_providers::workspace_host(host) => "阿里云百炼",
        Some("api.moonshot.cn" | "api.moonshot.ai") => "月之暗面 Moonshot AI",
        Some("tokenhub.tencentmaas.com" | "api.hunyuan.cloud.tencent.com") => "腾讯云",
        Some("open.bigmodel.cn") => "智谱 AI",
        Some("ark.cn-beijing.volces.com") => "火山方舟",
        Some("api.minimax.cn" | "api.minimax.io") => "MiniMax",
        Some("api.siliconflow.cn" | "api.siliconflow.com") => "硅基流动 SiliconFlow",
        Some("openrouter.ai") => "OpenRouter",
        Some("api.x.ai" | "api.grok.com") => "xAI",
        Some("api.mistral.ai") => "Mistral AI",
        // Protocols, model names and localhost ports do not establish a vendor.
        _ => return None,
    })
}

pub fn api(profile: &Profile, system: &str) -> String {
    let parsed = reqwest::Url::parse(&profile.url).ok();
    let provider = api_host_provider(parsed.as_ref().and_then(|url| url.host_str()))
        .unwrap_or("自定义 API 服务");
    let connection = if provider == "OpenRouter" && text(&profile.options, "access") == "openrouter"
    {
        "OpenRouter 账号授权 / API"
    } else {
        "API"
    };
    context(system, &profile.model, provider, connection)
}

pub fn account(model: &str, system: &str) -> String {
    context(system, model, "OpenAI", "ChatGPT 账号授权")
}

pub fn client(source: &str, model: &str, system: &str) -> String {
    let provider = match source {
        "gemini" => "Google",
        "qwen" => "通义千问",
        "kimi" => "月之暗面 Moonshot AI",
        "mistral" => "Mistral AI",
        _ => "已配置的客户端服务",
    };
    context(system, model, provider, "官方客户端账号授权")
}
