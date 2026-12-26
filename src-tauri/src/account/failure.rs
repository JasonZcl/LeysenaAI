// Only return local messages and numeric codes to the UI. Codex errors may
// embed private URLs, authorization headers or details of the current user.
use serde_json::Value;

#[derive(Debug, PartialEq, Eq)]
pub(super) enum Failure {
    Routing,
    Network,
    Disconnected,
    Busy,
    Auth,
    Forbidden,
    Limit,
    Unsupported,
    InvalidResponse,
    Other(Option<i64>),
}

impl Failure {
    pub(super) fn from_error(error: &Value) -> Self {
        let code = error["code"].as_i64();
        let message = error["message"]
            .as_str()
            .unwrap_or_default()
            .to_ascii_lowercase();
        let info = &error["codexErrorInfo"];
        let status = info
            .as_object()
            .and_then(|obj| obj.values().find_map(|v| v["httpStatusCode"].as_i64()))
            .or_else(|| error["data"]["httpStatusCode"].as_i64())
            .or(code);
        let contains = |patterns: &[&str]| patterns.iter().any(|p| message.contains(p));
        if matches!(code, Some(-32601 | -32602)) {
            Self::Unsupported
        } else if status == Some(401)
            || info == "unauthorized"
            || contains(&[
                "401 unauthorized",
                "unauthenticated",
                "not logged in",
                "login required",
                "refresh_token_expired",
                "refresh_token_reused",
                "refresh_token_invalidated",
                "token has expired",
            ])
        {
            Self::Auth
        } else if status == Some(403) || contains(&["403 forbidden", "access denied"]) {
            Self::Forbidden
        } else if status == Some(429)
            || matches!(
                info.as_str(),
                Some("usageLimitExceeded" | "rateLimitExceeded")
            )
            || contains(&["rate limit", "usage limit", "too many requests"])
        {
            Self::Limit
        } else if message.contains("workspace routing discovery failed") {
            Self::Routing
        } else if matches!(status, Some(-32001 | 500 | 502..=504))
            || info == "serverOverloaded"
            || contains(&["server overloaded", "service unavailable"])
        {
            Self::Busy
        } else if matches!(status, Some(408))
            || info.get("httpConnectionFailed").is_some()
            || info.get("responseStreamConnectionFailed").is_some()
            || contains(&[
                "timed out",
                "timeout",
                "error sending request",
                "network is unreachable",
                "connection reset",
                "connection refused",
                "failed to connect",
                "stream disconnected",
            ])
        {
            Self::Network
        } else {
            Self::Other(code)
        }
    }

    pub(super) fn transient(&self) -> bool {
        matches!(
            self,
            Self::Routing | Self::Network | Self::Disconnected | Self::Busy
        )
    }

    pub(super) fn message(&self, method: &str) -> String {
        match self {
            Self::Routing => "Codex 无法连接 ChatGPT 工作区，请检查网络或代理后重试".into(),
            Self::Network => "Codex 网络请求失败或超时，请检查网络或代理后重试".into(),
            Self::Disconnected => "Codex 进程连接已中断，请重试".into(),
            Self::Busy => "Codex 服务暂时繁忙，请稍后重试".into(),
            Self::Auth => "ChatGPT 登录已失效，请在模型中心重新登录".into(),
            Self::Forbidden => "当前账号无权访问此服务，请检查工作区权限".into(),
            Self::Limit => "ChatGPT 请求受限，请检查会员额度或稍后重试".into(),
            Self::Unsupported => format!("当前 Codex CLI 不支持此请求（{method}），请检查版本"),
            Self::InvalidResponse => "Codex 返回格式不兼容，请检查 Codex CLI 版本".into(),
            Self::Other(Some(code)) => format!("Codex 请求失败（{method}，错误码 {code}）"),
            Self::Other(None) => format!("Codex 请求失败（{method}），请重试"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn classify_account_errors_without_exposing_server_details() {
        for (code, message, expected, retry) in [
            (
                -32603,
                "workspace routing discovery failed",
                Failure::Routing,
                true,
            ),
            (
                -32603,
                "error sending request for url",
                Failure::Network,
                true,
            ),
            (-32001, "server overloaded", Failure::Busy, true),
            (-32603, "401 unauthorized", Failure::Auth, false),
            (-32603, "refresh_token_reused", Failure::Auth, false),
            (-32601, "method not found", Failure::Unsupported, false),
            (-32602, "invalid params", Failure::Unsupported, false),
            (429, "rate limit", Failure::Limit, false),
            (-32603, "unknown", Failure::Other(Some(-32603)), false),
        ] {
            let failure = Failure::from_error(
                &json!({"code":code, "message":format!("{message} private-data")}),
            );
            assert_eq!(failure, expected);
            assert_eq!(failure.transient(), retry);
            assert!(!failure.message("account/read").contains("private-data"));
        }
    }

    #[test]
    fn structured_access_error_takes_precedence_over_transport_text() {
        let error = json!({"message":"error sending request", "codexErrorInfo":{"httpConnectionFailed":{"httpStatusCode":403}}});
        assert_eq!(Failure::from_error(&error), Failure::Forbidden);
    }
}
