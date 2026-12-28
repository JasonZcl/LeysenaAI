//! Assemble one Codex turn. Deltas are incremental, completed items and the
//! turn snapshot contain whole messages. Never append those copies twice.
use super::{text, Failure, Reply, Result, V};
use std::collections::HashMap;

const MAX_BYTES: usize = 32 * 1024 * 1024;

fn publish(out: &mut Reply, part: &str, update: &mut impl FnMut(&str)) -> Result<()> {
    if out.body.len().saturating_add(part.len()) > MAX_BYTES {
        return Err("会员回复超过 32 MB".into());
    }
    if !part.is_empty() {
        out.body.push_str(part);
        update(part);
    }
    Ok(())
}

#[derive(Default)]
struct Message {
    text: String,
    // A final phase can stream immediately. If a delta arrived before its
    // metadata, wait for the item to identify it before publishing any text.
    phase: Option<Phase>,
    complete: bool,
}

#[derive(Clone, Copy, PartialEq)]
enum Phase {
    Answer,
    Progress,
}

#[derive(Default)]
pub(super) struct Turn {
    items: HashMap<String, Message>,
    current: Option<String>,
    bytes: usize,
    searched: bool,
    search_failed: bool,
}

impl Turn {
    pub(super) fn verify_search(&self) -> Result<()> {
        if self.searched && !self.search_failed {
            Ok(())
        } else {
            Err("未收到会员服务已完成的联网搜索记录，正文仅供参考".into())
        }
    }

    pub(super) fn event(
        &mut self,
        event: &V,
        thread: &str,
        turn: &str,
        out: &mut Reply,
        update: &mut impl FnMut(&str),
    ) -> Result<bool> {
        let method = text(event, "method");
        let params = &event["params"];
        if !event["id"].is_null() && !event["method"].is_null() {
            return Err("会员对话不支持额外工具审批".into());
        }
        // Older CLI versions omit turn IDs. Each request still has its own
        // ephemeral thread, including when the app-server process is reused.
        let id = if method == "turn/completed" {
            text(&params["turn"], "id")
        } else {
            text(params, "turnId")
        };
        if params["threadId"] != thread || (!id.is_empty() && !turn.is_empty() && id != turn) {
            return Ok(false);
        }
        match method {
            // Retry notifications belong to the server's existing turn.
            // A terminal error may be the last message sent for that turn.
            "error" if params["willRetry"] == false => {
                return Err(Failure::from_error(&params["error"]).message("turn/start"));
            }
            "item/started" | "item/completed" => {
                self.item(&params["item"], method == "item/completed", out, update)?;
            }
            "item/agentMessage/delta" => {
                let key = match text(params, "itemId") {
                    "" => self.current.as_deref().unwrap_or(""),
                    id => id,
                };
                let delta = text(params, "delta");
                let item = self.items.entry(key.to_owned()).or_default();
                if item.complete || item.phase == Some(Phase::Progress) {
                    return Ok(false);
                }
                self.bytes = self.bytes.saturating_add(delta.len());
                if self.bytes > MAX_BYTES {
                    return Err("会员回复超过 32 MB".into());
                }
                item.text.push_str(delta);
                if key.is_empty() || item.phase == Some(Phase::Answer) {
                    item.phase = Some(Phase::Answer);
                    publish(out, delta, update)?;
                }
            }
            "thread/tokenUsage/updated" => {
                let tokens = &params["tokenUsage"]["last"];
                out.input = tokens["inputTokens"].as_i64().or(out.input);
                out.output = tokens["outputTokens"].as_i64().or(out.output);
                out.cached = tokens["cachedInputTokens"].as_i64().or(out.cached);
            }
            "turn/completed" => {
                let result = &params["turn"];
                if !result["error"].is_null() {
                    return Err(Failure::from_error(&result["error"]).message(method));
                }
                if result["status"] != "completed" {
                    return Err("会员对话未完成，请重试".into());
                }
                for item in result["items"].as_array().into_iter().flatten() {
                    self.item(item, true, out, update)?;
                }
                // Some versions only send deltas. Accept one unambiguous
                // unclassified answer, never combine unrelated tool frames.
                if out.body.is_empty() {
                    let mut pending = self
                        .items
                        .values()
                        .filter(|m| !m.complete && m.phase.is_none() && !m.text.is_empty());
                    if let Some(item) = pending.next().filter(|_| pending.next().is_none()) {
                        publish(out, &item.text, update)?;
                    }
                }
                if out.body.trim().is_empty() {
                    return Err("会员对话未返回完整答复，请重试".into());
                }
                return Ok(true);
            }
            _ => {}
        }
        Ok(false)
    }

    fn item(
        &mut self,
        data: &V,
        complete: bool,
        out: &mut Reply,
        update: &mut impl FnMut(&str),
    ) -> Result<()> {
        // Only completed items from the current turn count. A request,
        // progress notification or links in prose are not a search result.
        if data["type"] == "webSearch" && complete && !text(data, "id").is_empty() {
            let status = text(data, "status");
            if data["error"].is_null()
                && matches!(status, "" | "completed" | "success" | "succeeded")
            {
                self.searched = true;
            } else {
                self.search_failed = true;
            }
        }
        if data["type"] != "agentMessage" {
            return Ok(());
        }
        let key = match text(data, "id") {
            "" if complete => self.current.clone().unwrap_or_default(),
            id => id.to_owned(),
        };
        if !complete {
            self.current = Some(key.clone());
        } else if self.current.as_ref() == Some(&key) {
            self.current = None;
        }
        // A legacy delta may have no itemId even when the final snapshot has
        // an ID. Bind it only when it is the sole, unambiguous answer.
        if !key.is_empty()
            && self.items.len() == 1
            && self
                .items
                .get("")
                .is_some_and(|m| m.phase == Some(Phase::Answer))
        {
            if let Some(legacy) = self.items.remove("") {
                self.items.insert(key.clone(), legacy);
            }
        }
        let identified = !key.is_empty();
        let item = self.items.entry(key).or_default();
        let phase = match text(data, "phase") {
            "commentary" | "partial_answer" => Phase::Progress,
            "final_answer" => Phase::Answer,
            // Some servers set the phase only on item/completed. Wait for
            // that metadata instead of streaming a possible intermediate step.
            _ if !complete && identified => return Ok(()),
            _ => item.phase.unwrap_or(Phase::Answer),
        };
        if item.complete {
            if complete
                && (item.phase != Some(phase)
                    || phase == Phase::Answer
                        && data["text"].as_str().is_some_and(|s| s != item.text))
            {
                return Err("会员消息内容不一致，未执行操作".into());
            }
            return Ok(());
        }
        item.complete = complete;
        if phase == Phase::Progress {
            if item.phase == Some(Phase::Answer) && !item.text.is_empty() {
                return Err("会员消息阶段不一致，未执行操作".into());
            }
            item.phase = Some(phase);
            item.text.clear();
            return Ok(());
        }
        if complete {
            if let Some(full) = data["text"].as_str() {
                let delivered = if item.phase == Some(Phase::Answer) {
                    item.text.as_str()
                } else {
                    ""
                };
                let suffix = full
                    .strip_prefix(delivered)
                    .ok_or("会员消息内容不一致，未执行操作")?;
                publish(out, suffix, update)?;
                if item.text != full {
                    item.text.clear();
                    item.text.push_str(full);
                }
                item.phase = Some(phase);
                return Ok(());
            }
        }
        if item.phase.is_none() {
            publish(out, &item.text, update)?;
        }
        item.phase = Some(phase);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn event(method: &str, mut params: V) -> V {
        params["threadId"] = json!("thread");
        json!({"method":method,"params":params})
    }

    fn answer(text: &str) -> V {
        json!({"type":"agentMessage","id":"a","phase":"final_answer","text":text})
    }

    #[test]
    fn explicit_search_requires_a_completed_item_from_this_turn() {
        let mut turn = Turn::default();
        let mut out = Reply::default();
        let search = json!({"id":"s","type":"webSearch","query":"news"});
        let event = |method: &str, thread: &str| json!({"method":method,"params":{"threadId":thread,"turnId":"t","item":search}});
        for msg in [
            event("item/started", "thread"),
            event("item/completed", "other"),
        ] {
            turn.event(&msg, "thread", "t", &mut out, &mut |_| {})
                .unwrap();
            assert!(turn.verify_search().is_err());
        }
        turn.event(
            &event("item/completed", "thread"),
            "thread",
            "t",
            &mut out,
            &mut |_| {},
        )
        .unwrap();
        assert!(turn.verify_search().is_ok());
        let mut failure = event("item/completed", "thread");
        failure["params"]["item"]["status"] = "failed".into();
        turn.event(&failure, "thread", "t", &mut out, &mut |_| {})
            .unwrap();
        assert!(turn.verify_search().is_err());
    }

    #[test]
    fn legacy_deltas_and_identified_snapshots_share_one_answer() {
        for started in [false, true] {
            let mut turn = Turn::default();
            let mut out = Reply::default();
            let mut shown = String::new();
            let mut send = |v: V| {
                turn.event(&v, "thread", "t", &mut out, &mut |part| {
                    shown.push_str(part)
                })
                .unwrap()
            };
            if started {
                send(event("item/started", json!({"item":answer("")})));
            }
            send(event("item/agentMessage/delta", json!({"delta":"回"})));
            send(event("item/completed", json!({"item":answer("回复")})));
            assert!(send(event(
                "turn/completed",
                json!({"turn":{"status":"completed","items":[answer("回复")]}})
            )));
            assert_eq!(out.body, "回复");
            assert_eq!(shown, out.body);
        }
    }

    #[test]
    fn conflicting_completed_items_do_not_authorize_actions() {
        let mut turn = Turn::default();
        let mut out = Reply::default();
        let first = event("item/completed", json!({"item":answer("{}")}));
        let changed = event(
            "turn/completed",
            json!({"turn":{"status":"completed","items":[answer("different")]}}),
        );
        turn.event(&first, "thread", "t", &mut out, &mut |_| {})
            .unwrap();
        assert!(turn
            .event(&changed, "thread", "t", &mut out, &mut |_| {})
            .is_err());
    }
}
