//! One snapshot per connection. Only normalized numeric data leaves the parser.
use regex::Regex;
use reqwest::{header::HeaderMap, Response};
use serde_json::{json, Value as V};
use std::sync::LazyLock;
const LAST_SECOND: i64 = 253402300799;

fn field<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    let mut values = headers.get_all(name).iter();
    let raw = values.next()?.to_str().unwrap_or("");
    Some(
        if values.next().is_some() || raw.len() > 64 || raw.chars().any(char::is_control) {
            ""
        } else {
            raw.trim()
        },
    )
}
fn count(raw: &str) -> Option<i64> {
    if !raw.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    raw.parse().ok()
}
fn reset(s: &str, now: i64) -> Option<i64> {
    static DURATION: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"\A(?:([0-9]{1,8})d)?(?:([0-9]{1,8})h)?(?:([0-9]{1,8})m)?(?:([0-9]{1,8}(?:\.[0-9]{1,9})?)s)?(?:([0-9]{1,8}(?:\.[0-9]{1,6})?)ms)?\z").unwrap()
    });
    let at = if s.as_bytes().get(10) == Some(&b'T') {
        chrono::DateTime::parse_from_rfc3339(s)
            .ok()?
            .timestamp_millis()
    } else {
        let parts = DURATION.captures(s)?;
        let mut ms = 0.;
        for (i, factor) in [86400000., 3600000., 60000., 1000., 1.].iter().enumerate() {
            if let Some(v) = parts.get(i + 1) {
                ms += v.as_str().parse::<f64>().ok()? * factor;
            }
        }
        now.checked_add(ms.round() as i64)?
    };
    (at > now && at / 1000 <= LAST_SECOND).then_some(at)
}
fn gateway(h: &HeaderMap, key: &str, now: i64) -> Option<V> {
    let read = |name: &str| {
        field(h, &format!("x-codex-{key}-{name}")).map(|s| if s.len() <= 24 { s } else { "" })
    };
    let used = read("used-percent")?;
    if !used.bytes().all(|b| b.is_ascii_digit() || b == b'.') {
        return None;
    }
    let used = used.parse::<f64>().ok()?;
    let minutes = count(read("window-minutes")?)?;
    if !(0.0..=100.0).contains(&used) || !(1..=i32::MAX as i64).contains(&minutes) {
        return None;
    }
    let epoch = now / 1000;
    let valid = |at: i64| at > epoch && at <= LAST_SECOND && at - epoch <= minutes * 60;
    let mut reset = None;
    if let Some(v) = read("reset-after-seconds") {
        let at = epoch.checked_add(count(v)?)?;
        if !valid(at) {
            return None;
        }
        reset = Some(at * 1000);
    }
    if let Some(v) = read("reset-at") {
        let at = count(v)?;
        if !valid(at) {
            return None;
        }
        reset = Some(at * 1000);
    }
    Some(json!({"minutes":minutes,"used":used,"reset":reset}))
}
fn throttle(
    h: &HeaderMap,
    prefix: &str,
    suffix: &str,
    label: &str,
    now: i64,
    fast: bool,
) -> Option<V> {
    let read = |name: &str| field(h, &format!("{prefix}{name}{suffix}"));
    let max = count(read("limit")?)?;
    let remaining = count(read("remaining")?)?;
    if max == 0 || remaining > max {
        return None;
    }
    let when = match read("reset") {
        Some(v) => Some(reset(v, now)?),
        None => None,
    };
    Some(
        json!({"label":label,"used":(max-remaining)as f64*100./max as f64,"maximum":max.to_string(),"left":remaining.to_string(),"reset":when,"minutes":fast.then_some(1)}),
    )
}
fn parse(status: u16, h: &HeaderMap, now: i64) -> V {
    if !(200..300).contains(&status) && status != 429 {
        return V::Null;
    }
    let mut windows: Vec<V> = Vec::new();
    for key in ["primary", "secondary"] {
        if let Some(win) = gateway(h, key, now) {
            if let Some(prev) = windows.iter().find(|w| w["minutes"] == win["minutes"]) {
                if prev != &win {
                    return V::Null;
                }
            } else {
                windows.push(win);
            }
        }
    }
    if !windows.is_empty() {
        return json!({"source":"gateway","at":now,"windows":windows});
    }
    for (key, label) in [
        ("requests", "请求限额"),
        ("tokens", "Token 限额"),
        ("project-tokens", "项目 Token 限额"),
        ("input-tokens", "输入 Token 限额"),
        ("output-tokens", "输出 Token 限额"),
    ] {
        if let Some(w) = throttle(
            h,
            &format!("anthropic-ratelimit-{key}-"),
            "",
            label,
            now,
            false,
        )
        .or_else(|| throttle(h, "x-ratelimit-", &format!("-{key}"), label, now, false))
        {
            windows.push(w)
        }
    }
    for (key, label) in [
        ("input", "快速输入 Token 限额"),
        ("output", "快速输出 Token 限额"),
    ] {
        if let Some(w) = throttle(
            h,
            &format!("anthropic-fast-{key}-tokens-"),
            "",
            label,
            now,
            true,
        ) {
            windows.push(w)
        }
    }
    if windows.is_empty() {
        return V::Null;
    }
    json!({"source":"api","at":now,"windows":windows})
}
pub fn read(r: &Response) -> V {
    parse(r.status().as_u16(), r.headers(), crate::store::now())
}

#[cfg(test)]
mod tests {
    use super::*;
    use reqwest::header::{HeaderName, HeaderValue};
    const MAX: &str = "x-ratelimit-limit-requests";
    const LEFT: &str = "x-ratelimit-remaining-requests";
    const RESET: &str = "x-ratelimit-reset-requests";
    const USED: &str = "x-codex-primary-used-percent";
    const MIN: &str = "x-codex-primary-window-minutes";
    const NOW: i64 = 1800000000000;
    fn sample(status: u16, fields: &[(&str, &str)]) -> V {
        let mut h = HeaderMap::new();
        for (k, v) in fields {
            h.append(
                HeaderName::from_bytes(k.as_bytes()).unwrap(),
                HeaderValue::from_str(v).unwrap(),
            );
        }
        parse(status, &h, NOW)
    }
    #[test]
    fn per_metric_and_reset_units() {
        let x = sample(
            200,
            &[
                (MAX, "120"),
                (LEFT, "111"),
                (RESET, "2m59.56s"),
                ("x-ratelimit-limit-tokens", "12000"),
                ("X-RateLimit-Remaining-Tokens", "1800"),
                ("x-ratelimit-reset-tokens", "350ms"),
                ("x-ratelimit-limit-project-tokens", "60000"),
                ("x-ratelimit-remaining-project-tokens", "57000"),
                ("x-ratelimit-reset-project-tokens", "1h6m0s"),
            ],
        );
        for (i, (pct, delta)) in [(7.5, 179560), (85., 350), (5., 3960000)]
            .into_iter()
            .enumerate()
        {
            let v = &x["windows"][i];
            assert_eq!(v["used"], pct);
            assert_eq!(v["reset"], NOW + delta);
            assert!(v["minutes"].is_null());
        }
        assert_eq!(
            reset("2026-12-16T08:00:00.125+08:00", 1797379200000),
            Some(1797379200125)
        );
        let y = sample(
            200,
            &[
                ("anthropic-ratelimit-requests-limit", "50"),
                ("anthropic-ratelimit-requests-remaining", "0"),
                ("anthropic-ratelimit-requests-reset", "2027-01-15T08:00:05Z"),
                ("anthropic-ratelimit-input-tokens-limit", "10000"),
                ("anthropic-ratelimit-input-tokens-remaining", "8000"),
                ("anthropic-ratelimit-output-tokens-limit", "2000"),
                ("anthropic-ratelimit-output-tokens-remaining", "2000"),
                ("anthropic-fast-input-tokens-limit", "3000"),
                ("anthropic-fast-input-tokens-remaining", "1500"),
            ],
        );
        for (i, pct) in [100., 20., 0., 50.].into_iter().enumerate() {
            assert_eq!(y["windows"][i]["used"], pct);
        }
        assert_eq!(y["windows"][3]["minutes"], 1);
    }
    #[test]
    fn strict_headers() {
        for v in ["-1", "1.5", "11", "2e1", "+4", "123456789012345678901"] {
            assert!(sample(200, &[(MAX, "10"), (LEFT, v)]).is_null());
        }
        for v in [
            "0s",
            "35",
            "1h2h",
            "2ms1m",
            "1ss",
            "20m0",
            "2026-12-16T00:00:01",
            "2026-12-15T22:00:00Z",
            "99999999d",
            "500s\r\nbad",
        ] {
            assert!(reset(v, NOW).is_none());
        }
        assert!(sample(200, &[(MAX, "10"), (LEFT, "2"), (LEFT, "2")]).is_null());
        assert!(sample(
            200,
            &[(MAX, "10"), ("anthropic-ratelimit-requests-remaining", "2")]
        )
        .is_null());
        assert!(sample(200, &[(MAX, "0"), (LEFT, "0")]).is_null());
        assert!(
            sample(429, &[(MAX, "10"), (LEFT, "2"), ("Retry-After", "30")])["windows"][0]["reset"]
                .is_null()
        );
    }
    #[test]
    fn gateway_not_membership() {
        let fields = [
            (USED, "12.5"),
            (MIN, "300"),
            ("x-codex-primary-reset-at", "1800001800"),
            ("x-codex-secondary-used-percent", "100"),
            ("x-codex-secondary-window-minutes", "10080"),
            ("x-codex-secondary-reset-after-seconds", "90000"),
            (MAX, "20"),
            (LEFT, "0"),
        ];
        let x = sample(429, &fields);
        assert_eq!(x["source"], "gateway");
        assert_eq!(x["windows"].as_array().unwrap().len(), 2);
        assert_eq!(x["windows"][0]["reset"], NOW + 1800000);
        assert_eq!(x["windows"][1]["reset"], NOW + 90000000);
        assert!(sample(401, &fields).is_null());
        for v in [
            "-1", "100.001", "NaN", "Infinity", "1e5", "32,5", "3, 5", "4%",
        ] {
            assert!(sample(200, &[(USED, v), (MIN, "300")]).is_null())
        }
        for v in ["0", "2147483648", ""] {
            assert!(sample(200, &[(USED, "1"), (MIN, v)]).is_null())
        }
        assert!(sample(
            200,
            &[
                (USED, "1"),
                (MIN, "300"),
                ("x-codex-primary-reset-after-seconds", "18001")
            ]
        )
        .is_null());
        assert!(sample(
            200,
            &[
                (USED, "1"),
                (MIN, "300"),
                ("x-codex-secondary-used-percent", "2"),
                ("x-codex-secondary-window-minutes", "300")
            ]
        )
        .is_null());
    }
}
