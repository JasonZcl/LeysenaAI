//! Local, read-only quote task compatible with the original scheduled prompts.
use crate::store::Result;
use chrono::{Datelike, FixedOffset, NaiveDateTime, Timelike, Utc};
use std::{collections::HashMap, time::Duration};
const ROOT: &str = "https://qt.gtimg.cn/q=";
pub fn matches(prompt: &str) -> bool {
    prompt.to_ascii_lowercase().contains(ROOT)
        && ["交易日", "行情", "播报"]
            .iter()
            .all(|w| prompt.contains(w))
}
fn symbols(prompt: &str) -> Result<Vec<String>> {
    let lowercase = prompt.to_ascii_lowercase();
    let (_, tail) = lowercase.split_once(ROOT).ok_or("缺少行情地址")?;
    let codes = tail
        .split(|c: char| !c.is_ascii_alphanumeric() && !",/?&._%-".contains(c))
        .next()
        .unwrap_or("");
    let mut out = vec![];
    for ticker in codes.split(',') {
        if ticker.len() != 8
            || !(ticker.starts_with("sh") || ticker.starts_with("sz"))
            || !ticker[2..].bytes().all(|b| b.is_ascii_digit())
        {
            return Err("仅支持地址中的沪深股票代码".into());
        }
        if !out.iter().any(|s| s == ticker) {
            out.push(ticker.to_owned())
        }
        if out.len() > 128 {
            return Err("每轮最多 128 个代码".into());
        }
    }
    Ok(out)
}
fn phase(t: NaiveDateTime) -> Result<&'static str> {
    // Same dated local calendar as the desktop project at 488c705.
    if t.year() != 2026 {
        return Err(format!("没有已核对的 {} 年交易日历，已跳过", t.year()));
    }
    if t.weekday().number_from_monday() > 5
        || matches!(
            (t.month(), t.day()),
            (1, 1..=3)
                | (2, 15..=23)
                | (4, 4..=6)
                | (5, 1..=5)
                | (6, 19..=21)
                | (9, 25..=27)
                | (10, 1..=7)
        )
    {
        return Err("休市日，跳过播报".into());
    }
    match t.num_seconds_from_midnight() {
        33300..33900 => Ok("集合竞价参考价"),
        33900..34200 => Ok("开盘前"),
        34200..41400 | 46800..53820 => Ok("连续交易"),
        41400..=43200 => Ok("午间休市，上午最后有效行情"),
        53820..=54000 => Ok("收盘集合竞价参考值"),
        _ => Err("不在播报时段".into()),
    }
}
fn table(raw: &str, codes: &[String], start: NaiveDateTime, now: NaiveDateTime) -> Result<String> {
    let mut quotes: HashMap<&str, (NaiveDateTime, String)> = HashMap::new();
    for row in raw.split(';') {
        let Some((id, rest)) = row
            .trim()
            .strip_prefix("v_")
            .and_then(|x| x.split_once("=\""))
        else {
            continue;
        };
        if !codes.iter().any(|s| s == id) {
            continue;
        }
        let fields = rest.trim_end_matches('"').split('~').collect::<Vec<_>>();
        if fields.len() < 33 || fields[2] != &id[2..] {
            continue;
        }
        let (Ok(price), Ok(before), Ok(change), Ok(stamp)) = (
            fields[3].parse::<f64>(),
            fields[4].parse::<f64>(),
            fields[32].parse::<f64>(),
            NaiveDateTime::parse_from_str(fields[30], "%Y%m%d%H%M%S"),
        ) else {
            continue;
        };
        if !price.is_finite()
            || !before.is_finite()
            || !change.is_finite()
            || price <= 0.
            || before <= 0.
            || stamp.date() != start.date()
            || stamp > now
            || quotes.get(id).is_some_and(|q| q.0 >= stamp)
        {
            continue;
        }
        let name = fields[1]
            .chars()
            .filter(|c| c.is_alphanumeric() || *c == '*')
            .collect::<String>();
        quotes.insert(
            id,
            (
                stamp,
                format!(
                    "| {name} ({id}) | {price:.2} | {change:+.2}% | {} |",
                    stamp.time()
                ),
            ),
        );
    }
    if quotes.is_empty() {
        return Err("没有通过时间和价格校验的当日报价".into());
    }
    let mut body=format!("# 股票行情\n\n北京时间 {} · {}\n\n| 股票 | 最新价（元） | 当日涨跌幅 | 报价时间 |\n| --- | ---: | ---: | --- |\n",start.format("%F %T"),phase(start)?);
    for id in codes {
        if let Some((_, line)) = quotes.get(id.as_str()) {
            body.push_str(line)
        } else {
            body.push_str(&format!("| {id} | 暂未获取 | — | — |"))
        }
        body.push('\n')
    }
    body.push_str(&format!("\n[腾讯批量行情]({ROOT}{})", codes.join(",")));
    Ok(body)
}
pub async fn run(client: &reqwest::Client, prompt: &str) -> Result<String> {
    let clock = || {
        Utc::now()
            .with_timezone(&FixedOffset::east_opt(28800).unwrap())
            .naive_local()
    };
    let start = clock();
    phase(start)?;
    let codes = symbols(prompt)?;
    let resp = client
        .get(format!("{ROOT}{}", codes.join(",")))
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .map_err(|_| "行情连接失败")?;
    let bytes = crate::network::bounded(resp, 2 * 1024 * 1024).await?;
    let (text, _, _) = encoding_rs::GB18030.decode(&bytes);
    table(&text, &codes, start, clock())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn legacy_calendar_and_quotes() {
        let t = NaiveDateTime::parse_from_str("20261222103010", "%Y%m%d%H%M%S").unwrap();
        let codes = symbols("https://qt.gtimg.cn/q=sh600000,sz000001,sh600000 播报").unwrap();
        assert_eq!(codes.len(), 2);
        assert!(symbols("https://qt.gtimg.cn/q=sh600000&bad").is_err());
        let mut data = vec![""; 33];
        data[1] = "样例";
        data[2] = "600000";
        data[3] = "10";
        data[4] = "9";
        data[32] = "11.11";
        data[30] = "20261222103000";
        let val = table(&format!("v_sh600000=\"{}\";", data.join("~")), &codes, t, t).unwrap();
        assert!(val.contains("样例"));
        assert!(val.contains("暂未获取"));
        assert!(phase(t.with_year(2027).unwrap()).is_err());
    }
}
