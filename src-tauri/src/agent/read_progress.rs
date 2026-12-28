//! Detect cycles of *unchanged observations*, not user intent, task length
//! or model wording. Only look at repeatable, read-only project operations.
use crate::store::{text, Result};
use serde_json::{json, Value as V};
use sha2::{Digest, Sha256};
use std::collections::VecDeque;

const WINDOW: usize = 64;
const WARN: usize = 3;
const STOP: usize = 5;

#[derive(Default)]
pub(super) struct ReadProgress {
    recent: VecDeque<[u8; 32]>,
    repeats: usize,
}

impl ReadProgress {
    pub(super) fn observe(&mut self, action: &V, result: &V) -> Result<&'static str> {
        let path = text(action, "path");
        let observation = match text(action, "tool") {
            // Byte counts and fully_read track the application's cache. They
            // can change even when the exact same lines have just been read.
            "read_file" if result["content"].is_string() => json!([
                "read_file",
                result["path"],
                result["start_line"],
                result["content"],
                result["total_bytes"],
                result["truncated"]
            ]),
            "read_file" => json!([
                "read_file",
                path,
                action["start_line"].as_u64().unwrap_or(1),
                result
            ]),
            "list_files" => json!(["list_files", path, result]),
            "search" => json!(["search", path, action["query"], result]),
            "read_reports" => json!(["read_reports", action["page"], result]),
            // A repeated open now selects the same child. Compare the actual
            // observation, ignoring transient counters and user-facing titles.
            "browser"
                if matches!(
                    text(action, "op"),
                    "snapshot" | "tabs" | "scroll" | "switch" | "open" | "login" | "reload"
                ) && result["denied"] != true =>
            {
                json!([
                    "browser",
                    action["op"],
                    action["tabId"],
                    action["url"],
                    action["direction"],
                    result
                ])
            }
            _ => {
                // Delegation, browser operations, commands and mutations may
                // all invalidate earlier evidence. Never infer their effects.
                self.recent.clear();
                self.repeats = 0;
                return Ok("");
            }
        };
        let fingerprint: [u8; 32] = Sha256::digest(observation.to_string()).into();
        if !self.recent.contains(&fingerprint) {
            self.repeats = 0;
            if self.recent.len() == WINDOW {
                self.recent.pop_front();
            }
            self.recent.push_back(fingerprint);
            return Ok("");
        }
        self.repeats += 1;
        if action["tool"] == "browser" {
            if self.repeats >= STOP {
                return Err("网页连续返回相同结果，已停止重复访问。可在右侧查看页面，或在网页任务下导入已下载的 ZIP。".into());
            }
            if self.repeats >= WARN {
                return Ok("【网页进度提醒】连续操作未获得新内容。不要重复 open、刷新、读取相同页面或重复要求登录。根据已有页面进行有效操作，无法继续请 finish 说明实际阻碍和未完成部分。\n");
            }
        }
        if self.repeats >= STOP {
            return Err("多次检查得到相同结果，提醒模型后仍在重复读取，已停止本轮。可展开步骤查看已检查的文件，补充具体目标后继续。".into());
        }
        if self.repeats >= WARN {
            Ok("【进度提醒】连续检查没有获得新信息。请根据已有证据决定下一步。需要更多信息时只检查尚未核实的范围，证据充分或无法继续时用 finish 总结发现和待确认事项。请勿重复读取、绕过权限或以无关操作代替检查。\n")
        } else {
            Ok("")
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(line: u64, content: &str) -> V {
        json!({"path":"a.rs","start_line":line,"content":content,"total_bytes":128})
    }

    #[test]
    fn warns_before_stopping_alternating_duplicate_observations() {
        let mut checks = ReadProgress::default();
        let action = json!({"tool":"read_file","path":"a.rs"});
        for (index, line) in [1, 2, 1, 2, 1, 2, 1].into_iter().enumerate() {
            let mut result = read(line, "same");
            result["read_bytes"] = json!(10 * index);
            result["fully_read"] = json!(index > 3);
            let message = checks.observe(&action, &result);
            match index {
                0..=3 => assert!(message.unwrap().is_empty()),
                4..=5 => assert!(message.unwrap().contains("finish")),
                _ => assert!(message.unwrap_err().contains("已停止")),
            }
        }
    }

    #[test]
    fn changed_evidence_and_operations_do_not_exhaust_the_task() {
        let mut checks = ReadProgress::default();
        let action = json!({"tool":"read_file"});
        for i in 0..200 {
            let result = read(1, &i.to_string());
            for _ in 0..3 {
                assert_eq!(checks.observe(&action, &result).unwrap(), "");
            }
        }
        assert_eq!(checks.recent.len(), WINDOW);
        for tool in [
            "write_file",
            "run_command",
            "delegate",
            "browser",
            "artifacts",
        ] {
            checks.observe(&json!({"tool":tool}), &json!({})).unwrap();
            assert!(checks.recent.is_empty());
            assert_eq!(checks.repeats, 0);
        }
    }

    #[test]
    fn repeated_browser_open_snapshot_cycles_stop_without_counting_new_evidence() {
        let mut checks = ReadProgress::default();
        let mut open = json!({"tool":"browser","op":"open","url":"https://example.org/"});
        let read = json!({"tool":"browser","op":"snapshot"});
        let blank = json!({"ok":true,"elements":[],"text":""});
        for i in 0..5 {
            let value = json!({"text":i});
            assert_eq!(checks.observe(&read, &value).unwrap(), "");
        }
        for i in 0..7 {
            open["title"] = json!(format!("第 {i} 次尝试"));
            let result = checks.observe(if i % 2 == 0 { &open } else { &read }, &blank);
            match i {
                0..=3 => assert_eq!(result.unwrap(), ""),
                4..=5 => assert!(result.unwrap().contains("finish")),
                _ => assert!(result.unwrap_err().contains("停止重复访问")),
            }
        }
        checks
            .observe(
                &json!({"tool":"browser","op":"click","id":1}),
                &json!({"ok":true}),
            )
            .unwrap();
        assert_eq!(checks.observe(&read, &blank).unwrap(), "");
    }

    #[test]
    fn failed_queries_are_compared_with_their_requested_scope() {
        let mut checks = ReadProgress::default();
        for i in 0..12 {
            let action = json!({"tool":"search","path":"src","query":i.to_string()});
            assert_eq!(checks.observe(&action, &json!({"matches":[]})).unwrap(), "");
        }
        let bad = json!({"tool":"read_file","path":"not-found"});
        for _ in 0..=WARN {
            checks.observe(&bad, &json!({"error":"missing"})).unwrap();
        }
        assert_eq!(checks.repeats, WARN);
        checks
            .observe(
                &json!({"tool":"read_file","path":"other"}),
                &json!({"error":"missing"}),
            )
            .unwrap();
        assert_eq!(checks.repeats, 0);
    }
}
