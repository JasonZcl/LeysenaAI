//! Interpret only execution records, never the mere presence of a tool name
//! in an echoed request or in assistant text.
use crate::store::{text, Result};
use serde_json::{json, Value};

#[derive(Default)]
struct Execution {
    success: bool,
    failed: bool,
}
impl Execution {
    fn record(&mut self, success: bool) {
        self.success |= success;
        self.failed |= !success;
    }
}

#[derive(Default)]
pub(super) struct Evidence {
    search: Execution,
    compute: Execution,
    pub links: Vec<String>,
    pub files: Vec<Value>,
}

fn entries(v: &Value) -> impl Iterator<Item = &Value> {
    v.as_array().into_iter().flatten()
}

pub(super) fn completed(v: &Value) -> bool {
    matches!(text(v, "status"), "completed" | "success" | "succeeded")
        && v["error"].is_null()
        && v["error_code"].is_null()
}

pub(super) fn execution_completed(item: &Value) -> bool {
    // Conversations ends executions with completed_at, often without a status.
    (completed(item)
        || item["status"].is_null()
            && (!text(item, "completed_at").is_empty()
                || item["completed_at"].as_i64().is_some_and(|n| n > 0)))
        && item["error"].is_null()
        && item["error_code"].is_null()
        && item["info"]["error"].is_null()
        && item["info"]["error_code"].is_null()
}

pub(super) fn rejected_result(v: &Value) -> bool {
    !v["error"].is_null()
        || !v["error_code"].is_null()
        || v["is_error"] == true
        || matches!(
            text(v, "status"),
            "failed"
                | "error"
                | "in_progress"
                | "running"
                | "queued"
                | "cancelled"
                | "canceled"
                | "incomplete"
                | "expired"
                | "timeout"
        )
}

fn url(v: &Value) -> Option<&str> {
    ["url", "uri", "link"]
        .into_iter()
        .find_map(|k| v[k].as_str())
        .filter(|u| u.starts_with("https://") || u.starts_with("http://"))
}

impl Evidence {
    fn source(&mut self, item: &Value) -> bool {
        let Some(link) = url(item) else { return false };
        if self.links.len() < 20 && !self.links.iter().any(|s| s == link) {
            self.links.push(link.to_owned());
        }
        true
    }

    fn search_results(&mut self, item: &Value) {
        for result in entries(item) {
            if rejected_result(result) {
                self.search.failed = true;
            } else if self.source(result) {
                self.search.success = true;
            }
        }
    }

    fn annotations(&mut self, part: &Value, chat: bool) {
        for a in entries(&part["annotations"]) {
            match text(a, "type") {
                "url_citation" => {
                    // Several Chat APIs only return nested search citations.
                    // For Responses a citation is not the tool call.
                    let found = self.source(a) || self.source(&a["url_citation"]);
                    self.search.success |= chat && found;
                }
                "container_file_citation"
                    if !text(a, "container_id").is_empty() && !text(a, "file_id").is_empty() =>
                {
                    self.files.push(json!({"container":a["container_id"],"file":a["file_id"],"name":a["filename"]}));
                }
                _ => {}
            }
        }
    }

    fn native(&mut self, item: &Value) {
        match text(item, "type") {
            "web_search_call" | "deepseek_web_search_call" => {
                self.search.record(completed(item));
                for r in entries(&item["action"]["sources"]) {
                    self.source(r);
                }
            }
            "code_execution_call" | "code_interpreter_call" => {
                self.compute.record(
                    completed(item)
                        && !entries(&item["outputs"])
                            .any(|x| text(x, "type") == "error" || rejected_result(x)),
                );
            }
            "tool.execution" => {
                let ok = execution_completed(item);
                match text(item, "name") {
                    "web_search" | "web_search_premium" => self.search.record(ok),
                    "code_interpreter" => self.compute.record(ok),
                    _ => {}
                }
            }
            "web_search_tool_result" => {
                let content = &item["content"];
                self.search.record(
                    content.is_array()
                        && !rejected_result(item)
                        && (item["status"].is_null() || completed(item))
                        && entries(content)
                            .all(|r| r["type"] == "web_search_result" && !rejected_result(r)),
                );
                for r in entries(content) {
                    self.source(r);
                }
            }
            "code_execution_tool_result" | "bash_code_execution_tool_result" => {
                let content = &item["content"];
                self.compute.record(
                    matches!(
                        text(content, "type"),
                        "code_execution_result" | "bash_code_execution_result"
                    ) && (item["status"].is_null() || completed(item))
                        && !rejected_result(item)
                        && content["return_code"] == 0
                        && !rejected_result(content),
                );
            }
            "web_search_tool_result_error" => self.search.failed = true,
            "bash_code_execution_tool_result_error" | "code_execution_tool_result_error" => {
                self.compute.failed = true
            }
            _ => {}
        }
        self.annotations(item, false);
        for part in entries(&item["content"]) {
            self.annotations(part, false);
            if item["type"] == "message.output"
                && part["type"] == "tool_file"
                && part["tool"] == "code_interpreter"
            {
                if let Some(file) = crate::network::mistral_file_id(part) {
                    let mut name = text(part, "file_name").to_string();
                    if name.is_empty() {
                        name = "result".into();
                    }
                    let ext = text(part, "file_type");
                    if !ext.is_empty()
                        && ext.len() <= 10
                        && ext.bytes().all(|b| b.is_ascii_alphanumeric())
                        && !name
                            .to_lowercase()
                            .ends_with(&format!(".{}", ext.to_lowercase()))
                    {
                        name.push('.');
                        name.push_str(ext);
                    }
                    self.files
                        .push(json!({"container":"mistral-files","file":file,"name":name}));
                }
            }
            if part["type"] == "tool_reference" || part["type"] == "web_search_result" {
                self.source(part);
            }
        }
    }

    pub fn read(v: &Value) -> Self {
        let mut e = Self::default();
        for item in entries(&v["output"])
            .chain(entries(&v["outputs"]))
            .chain(entries(&v["content"]))
        {
            e.native(item);
        }
        // An optional tool can be skipped, but a started call without its
        // matching result is an interrupted tool turn. Claude may interleave
        // results for several server calls, so match both ID and kind.
        for call in entries(&v["content"]).filter(|x| x["type"] == "server_tool_use") {
            let (execution, kinds) = match text(call, "name") {
                "web_search" => (&mut e.search, &["web_search_tool_result"][..]),
                "code_execution" | "bash_code_execution" => (
                    &mut e.compute,
                    &[
                        "code_execution_tool_result",
                        "bash_code_execution_tool_result",
                    ][..],
                ),
                _ => continue,
            };
            let id = text(call, "id");
            execution.failed |= id.is_empty()
                || rejected_result(call)
                || !entries(&v["content"])
                    .any(|r| text(r, "tool_use_id") == id && kinds.contains(&text(r, "type")));
        }
        let candidate = &v["candidates"][0];
        let mut pending = 0usize;
        for part in entries(&candidate["content"]["parts"]) {
            if !part["executableCode"].is_null() {
                pending += 1;
            }
            if let Some(result) = part.get("codeExecutionResult") {
                pending = pending.saturating_sub(1);
                e.compute.record(
                    matches!(text(result, "outcome"), "OUTCOME_OK" | "OK")
                        && !rejected_result(result),
                );
            }
        }
        e.compute.failed |= pending != 0;
        for chunk in entries(&candidate["groundingMetadata"]["groundingChunks"]) {
            if e.source(&chunk["web"]) {
                e.search.success = true
            }
        }
        let msg = &v["choices"][0]["message"];
        e.annotations(msg, true);
        for level in [
            v,
            msg,
            &v["search_info"],
            &msg["search_info"],
            &v["output"]["search_info"],
        ] {
            for field in [
                "web_search",
                "search_results",
                "web_search_results",
                "search_result",
                "searchResult",
            ] {
                e.search_results(&level[field]);
            }
        }
        // DashScope, TokenHub and Ark can report an executed search count
        // even when the final answer has no citations. No request flag counts.
        let usage = &v["usage"];
        e.search.success |= [
            &usage["x_tools"]["search"]["count"],
            &usage["tool_usage"]["web_search_call"],
            &usage["tool_usage"]["web_search"],
            &usage["web_search_count"],
            &usage["search_usage"]["count"],
        ]
        .into_iter()
        .any(|count| count.as_u64().is_some_and(|n| n > 0));
        e
    }

    pub fn verified_outputs(mut self, tool: &str) -> (Vec<String>, Vec<Value>) {
        // A completed calculation can cite a source without invoking search.
        // Keep those citations as attribution only, never as execution proof.
        if self.search.failed || !(self.search.success || self.compute.success) {
            self.links.clear();
        }
        if tool == "search" || !self.compute.success || self.compute.failed {
            self.files.clear();
        }
        (self.links, self.files)
    }

    // Ok(false) is an optional-tool answer with no evidence of any call.
    pub fn verify(&self, tool: &str) -> Result<bool> {
        if tool != "compute" && self.search.failed {
            return Err("服务报告搜索失败或尚未完成，正文仅供参考".into());
        }
        if tool != "search" && self.compute.failed {
            return Err("服务报告代码执行失败或尚未完成，正文仅供参考".into());
        }
        match tool {
            "search" if !self.search.success => {
                Err("未收到成功的联网搜索记录，无法确认已检索，正文仅供参考".into())
            }
            "compute" if !self.compute.success => {
                Err("未收到成功的代码执行记录，无法确认已计算，正文仅供参考".into())
            }
            _ => Ok(self.search.success || self.compute.success),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn successful_calculations_keep_citations_without_claiming_search() {
        let mut v = json!({"output":[
            {"type":"code_interpreter_call","status":"completed"},
            {"type":"message","content":[{"annotations":[
                {"type":"url_citation","url":"https://example.org/docs"},
                {"type":"container_file_citation","file_id":"report","container_id":"box"}
            ]}]}
        ]});
        let record = Evidence::read(&v);
        assert!(record.verify("search").is_err());
        assert_eq!(record.verify("compute"), Ok(true));
        let (links, files) = record.verified_outputs("compute");
        assert_eq!(links, ["https://example.org/docs"]);
        assert_eq!(files.len(), 1);
        v["output"][0] = Value::Null;
        let (links, files) = Evidence::read(&v).verified_outputs("auto");
        assert!(links.is_empty() && files.is_empty());
    }

    #[test]
    fn optional_calls_need_matching_results_and_only_verified_outputs_are_exposed() {
        let mut v = json!({"content":[
            {"type":"server_tool_use","name":"web_search","id":"s1"},
            {"type":"server_tool_use","name":"code_execution","id":"c1"},
            {"type":"bash_code_execution_tool_result","tool_use_id":"c1","content":{"type":"bash_code_execution_result","return_code":0}},
            {"type":"web_search_tool_result","tool_use_id":"s2","content":[{"type":"web_search_result","url":"https://example.org/"}]}
        ]});
        assert!(Evidence::read(&v).verify("auto").is_err());
        v["content"][3]["tool_use_id"] = "s1".into();
        assert_eq!(Evidence::read(&v).verify("auto"), Ok(true));
        v["content"][3]["content"][0]["is_error"] = true.into();
        assert!(Evidence::read(&v).verify("auto").is_err());
        let v = json!({"candidates":[{"content":{"parts":[{"executableCode":{"code":"1"}},{"codeExecutionResult":{"outcome":"OUTCOME_OK"}},{"executableCode":{"code":"2"}}]}}]});
        assert!(Evidence::read(&v).verify("auto").is_err());
        let v = json!({"output":[
            {"type":"web_search_call","status":"completed"},
            {"type":"message","content":[{"annotations":[
                {"type":"container_file_citation","file_id":"f","container_id":"box"},
                {"type":"url_citation","url":"https://example.org/"}
            ]}]}
        ]});
        for mode in ["search", "auto"] {
            let (links, files) = Evidence::read(&v).verified_outputs(mode);
            assert_eq!(links.len(), 1);
            assert!(files.is_empty());
        }
    }

    #[test]
    fn vendor_counts_are_scoped_and_nested_failures_take_priority() {
        for field in ["web_search", "web_search_call"] {
            let mut v = json!({"usage":{"tool_usage":{field:0}}});
            assert!(Evidence::read(&v).verify("search").is_err());
            v["usage"]["tool_usage"][field] = 1.into();
            assert_eq!(Evidence::read(&v).verify("search"), Ok(true));
            assert!(Evidence::read(&v).verify("compute").is_err());
            v["choices"] = json!([{"message":{"search_results":[{"url":"https://example.org","status":"failed"}]}}]);
            assert!(Evidence::read(&v).verify("search").is_err());
        }
    }

    #[test]
    fn mistral_files_keep_ids_and_extensions() {
        let v = json!({"outputs":[
          {"type":"tool.execution","name":"code_interpreter","completed_at":1770000000},
          {"type":"message.output","content":[
            {"type":"tool_file","tool":"code_interpreter","file_id":"abc-123","file_name":"result","file_type":"csv"},
            {"type":"tool_file","tool":"code_interpreter","file_id":"../escape","file_name":"other"}
          ]}
        ]});
        let e = Evidence::read(&v);
        assert_eq!(e.verify("compute"), Ok(true));
        assert_eq!(
            e.files,
            vec![json!({"container":"mistral-files","file":"abc-123","name":"result.csv"})]
        );
    }

    #[test]
    fn calls_are_scoped_and_failure_is_not_masked_by_citations() {
        let v = json!({"output":[{"type":"web_search_call","status":"completed"},
            {"type":"code_interpreter_call","status":"in_progress"},
            {"type":"message","content":[{"annotations":[{"type":"url_citation","url":"https://example.org"}]}]}]});
        let e = Evidence::read(&v);
        assert_eq!(e.verify("search"), Ok(true));
        assert!(e.verify("compute").is_err());
        assert!(e.verify("auto").is_err());
        assert_eq!(e.links, ["https://example.org"]);
        let e = Evidence::read(
            &json!({"choices":[{"message":{"content":"text"}}],"metadata":{"type":"web_search_call","status":"completed"},"usage":{"search_usage":{},"web_search_count":0}}),
        );
        assert_eq!(e.verify("auto"), Ok(false));
        assert!(e.verify("search").is_err());
    }

    #[test]
    fn reject_failed_or_incomplete_tool_responses() {
        for v in [
            json!({"content":[{"type":"web_search_tool_result","content":{"type":"web_search_tool_result_error","error_code":"max_uses_exceeded"}}]}),
            json!({"content":[{"type":"bash_code_execution_tool_result","content":{"type":"bash_code_execution_result","return_code":1}}]}),
            json!({"candidates":[{"content":{"parts":[{"codeExecutionResult":{"outcome":"OUTCOME_DEADLINE_EXCEEDED"}}]}}]}),
            json!({"outputs":[{"type":"tool.execution","name":"code_interpreter","status":"failed","completed_at":"today"}]}),
            json!({"output":[{"type":"web_search_call","status":"failed"}]}),
        ] {
            let e = Evidence::read(&v);
            for mode in ["search", "compute", "auto"] {
                assert!(e.verify(mode).is_err(), "{v}");
            }
        }
    }

    #[test]
    fn provider_specific_records_are_accepted_only_for_the_correct_tool() {
        for v in [
            json!({"web_search":[{"link":"https://example.org/"}]}),
            json!({"usage":{"x_tools":{"search":{"count":1}}}}),
            json!({"choices":[{"message":{"annotations":[{"type":"url_citation","url_citation":{"url":"https://example.org"}}]}}]}),
            json!({"choices":[{"message":{"search_results":[{"url":"https://example.org"}]}}]}),
            json!({"output":[{"type":"deepseek_web_search_call","status":"completed"}]}),
            json!({"outputs":[{"type":"tool.execution","name":"web_search","completed_at":"now"}]}),
        ] {
            let e = Evidence::read(&v);
            assert_eq!(e.verify("search"), Ok(true), "{v}");
            assert!(e.verify("compute").is_err());
        }
    }
}
