//! Responses streams text deltas followed by snapshots at part, item and
//! response level. Publish only the missing suffix, never a revised action.
use super::{text, Result, V};
use std::{collections::HashMap, ops::Range};

const MISMATCH: &str = "模型返回的完整回复与流式内容不一致，已停止处理";

#[derive(Default)]
pub(super) struct Output {
    by_index: HashMap<u64, usize>,
    by_id: HashMap<String, usize>,
    items: Vec<Item>,
}

#[derive(Default)]
struct Item {
    linked: bool,
    hidden: bool,
    done: bool,
    parts: HashMap<u64, Part>,
}

struct Part {
    span: Range<usize>,
    done: bool,
}

fn visible(item: &V) -> bool {
    matches!(text(item, "type"), "" | "message")
        && matches!(text(item, "role"), "" | "assistant")
        && !matches!(text(item, "phase"), "commentary" | "partial_answer")
}

fn part_text(part: &V) -> Option<&str> {
    match text(part, "type") {
        "" | "output_text" | "text" => part["text"].as_str(),
        _ => None,
    }
}

impl Item {
    fn append(
        &mut self,
        body: &str,
        added: &mut String,
        index: u64,
        content: &str,
        snapshot: bool,
    ) -> Result<()> {
        if self.hidden {
            return Ok(());
        }
        let end = body.len() + added.len();
        let part = self.parts.entry(index).or_insert(Part {
            span: end..end,
            done: false,
        });
        let suffix = if snapshot && !part.span.is_empty() {
            content
                .strip_prefix(body.get(part.span.clone()).ok_or(MISMATCH)?)
                .ok_or(MISMATCH)?
        } else {
            content
        };
        if !suffix.is_empty() {
            if part.done || self.done || part.span.end != end {
                return Err(MISMATCH.into());
            }
            added.push_str(suffix);
            part.span.end += suffix.len();
        }
        part.done |= snapshot;
        Ok(())
    }
}

impl Output {
    // Compatible gateways can omit the output index or item ID from a delta.
    // Resolve both, including when the first event only carried one of them.
    fn item(&mut self, event: &V) -> Result<&mut Item> {
        let index = event["output_index"].as_u64();
        let id = event["item_id"]
            .as_str()
            .unwrap_or_else(|| text(&event["item"], "id"));
        let indexed = index.and_then(|i| self.by_index.get(&i)).copied();
        let identified = self.by_id.get(id).copied();
        if indexed.is_some() && identified.is_some() && indexed != identified {
            return Err(MISMATCH.into());
        }
        let anonymous = index.is_none() && id.is_empty();
        if anonymous && self.items.len() > 1 {
            let mut open = self.items.iter_mut().filter(|item| !item.done);
            return open
                .next()
                .filter(|_| open.next().is_none())
                .ok_or_else(|| MISMATCH.into());
        }
        let key = if let Some(key) = indexed.or(identified) {
            key
        } else if self.items.len() == 1
            && (anonymous || self.by_index.is_empty() && self.by_id.is_empty())
        {
            0
        } else {
            self.items.push(Item::default());
            self.items.len() - 1
        };
        let item = &mut self.items[key];
        // Once paired, neither identifier may be reused for another item.
        if index.is_some() && !id.is_empty() {
            if item.linked && indexed != identified {
                return Err(MISMATCH.into());
            }
            item.linked = true;
        }
        if let Some(i) = index {
            self.by_index.insert(i, key);
        }
        if !id.is_empty() && identified.is_none() {
            self.by_id.insert(id.to_owned(), key);
        }
        Ok(item)
    }

    pub(super) fn accept(&mut self, event: &V, body: &str) -> Result<String> {
        let kind = text(event, "type");
        let mut added = String::new();
        let index = event["content_index"].as_u64().unwrap_or(0);
        match kind {
            "response.output_item.added" | "response.output_item.done" => {
                let data = &event["item"];
                let item = self.item(event)?;
                if !visible(data) {
                    if item.parts.values().any(|p| !p.span.is_empty()) {
                        return Err(MISMATCH.into());
                    }
                    item.hidden = true;
                }
                if kind == "response.output_item.done" {
                    if let Some(parts) = data["content"].as_array().filter(|_| !item.hidden) {
                        if item.parts.iter().any(|(&i, part)| {
                            !part.span.is_empty()
                                && parts.get(i as usize).and_then(part_text).is_none()
                        }) {
                            return Err(MISMATCH.into());
                        }
                        for (i, part) in parts.iter().enumerate() {
                            if let Some(content) = part_text(part) {
                                item.append(body, &mut added, i as u64, content, true)?;
                            }
                        }
                    }
                    item.done = true;
                }
            }
            "response.output_text.delta" => {
                self.item(event)?
                    .append(body, &mut added, index, text(event, "delta"), false)?;
            }
            "response.output_text.done" | "response.content_part.done" => {
                if let Some(content) = event["text"].as_str().or_else(|| part_text(&event["part"]))
                {
                    self.item(event)?
                        .append(body, &mut added, index, content, true)?;
                }
            }
            _ => {
                let snapshot = if kind == "response.completed" {
                    &event["response"]
                } else {
                    event
                };
                if let Some(items) = snapshot["output"]
                    .as_array()
                    .filter(|items| !items.is_empty())
                {
                    let mut full = String::new();
                    for item in items.iter().filter(|item| visible(item)) {
                        for part in item["content"]
                            .as_array()
                            .into_iter()
                            .flatten()
                            .filter_map(part_text)
                        {
                            full.push_str(part);
                        }
                    }
                    return full
                        .strip_prefix(body)
                        .map(str::to_owned)
                        .ok_or_else(|| MISMATCH.into());
                }
            }
        }
        Ok(added)
    }
}

#[cfg(test)]
mod tests {
    use crate::model::Reply;
    use serde_json::json;

    #[test]
    fn final_snapshot_completes_a_partial_stream_exactly_once() {
        for initial in ["", "你", "你好"] {
            let mut reply = Reply::default();
            let mut shown = String::new();
            let completed = json!({"type":"response.completed", "response":{"status":"completed",
                "usage":{"input_tokens":20,"output_tokens":5},
                "output":[{"type":"message","content":[{"type":"output_text","text":"你好"}]}]
            }});
            for event in [
                json!({"type":"response.output_text.delta","delta":initial}),
                completed.clone(),
                completed,
            ] {
                reply
                    .consume(&event.to_string(), &mut |s| shown.push_str(s))
                    .unwrap();
            }
            assert_eq!(reply.body, "你好");
            assert_eq!(shown, reply.body);
            assert_eq!((reply.input, reply.output), (Some(20), Some(5)));
            assert!(reply.action_complete());
        }
    }

    #[test]
    fn unindexed_output_items_remain_separate_when_only_ids_are_available() {
        let mut reply = Reply::default();
        for event in [
            json!({"type":"response.output_item.added","item":{"id":"progress","type":"message","phase":"commentary"}}),
            json!({"type":"response.output_text.delta","item_id":"progress","delta":"正在检查"}),
            json!({"type":"response.output_text.done","item_id":"title","text":"标题"}),
            json!({"type":"response.output_text.delta","item_id":"body","delta":"正"}),
            json!({"type":"response.output_text.done","item_id":"body","text":"正文"}),
            json!({"type":"response.completed","response":{"status":"completed","output":[]}}),
        ] {
            reply.consume(&event.to_string(), &mut |_| {}).unwrap();
        }
        assert_eq!(reply.body, "标题正文");
    }

    #[test]
    fn part_and_item_snapshots_fill_missing_events_without_repeating_text() {
        let mut reply = Reply::default();
        let mut shown = String::new();
        let item = json!({"type":"response.output_item.done","output_index":1,
            "item":{"type":"message","id":"a","content":[
                {"type":"output_text","text":"标题"},{"type":"output_text","text":"正文"}]}});
        for event in [
            json!({"type":"response.output_item.added","output_index":0,"item":{"id":"p","type":"message","phase":"commentary"}}),
            json!({"type":"response.output_text.delta","item_id":"p","delta":"检查中"}),
            json!({"type":"response.output_text.delta","item_id":"a","delta":"标"}),
            json!({"type":"response.content_part.done","output_index":1,"item_id":"a","part":{"type":"output_text","text":"标题"}}),
            item.clone(),
            item,
            json!({"type":"response.completed","response":{"status":"completed","output":[]}}),
        ] {
            reply
                .consume(&event.to_string(), &mut |s| shown.push_str(s))
                .unwrap();
        }
        assert_eq!(reply.body, "标题正文");
        assert_eq!(shown, reply.body);
        assert!(reply.action_complete());
    }

    #[test]
    fn anonymous_text_can_only_extend_one_unfinished_item() {
        let mut reply = Reply::default();
        for event in [
            json!({"type":"response.output_item.done","output_index":0,"item":{"type":"reasoning","id":"r"}}),
            json!({"type":"response.output_item.added","output_index":1,"item":{"type":"message","id":"a"}}),
            json!({"type":"response.output_text.delta","delta":"第一段"}),
        ] {
            reply.consume(&event.to_string(), &mut |_| {}).unwrap();
        }
        assert_eq!(reply.body, "第一段");
        reply
            .consume(
                r#"{"type":"response.output_item.added","output_index":2,"item":{"id":"b"}}"#,
                &mut |_| {},
            )
            .unwrap();
        assert!(reply
            .consume(
                r#"{"type":"response.output_text.delta","delta":"尾段"}"#,
                &mut |_| {}
            )
            .is_err());
        assert_eq!(reply.body, "第一段");
    }

    #[test]
    fn identifiers_and_finished_parts_cannot_be_reassigned() {
        for (index, id) in [(1, "a"), (0, "b"), (0, "a")] {
            let mut reply = Reply::default();
            reply.consume(
                r#"{"type":"response.output_text.done","output_index":0,"item_id":"a","text":"已结束"}"#,
                &mut |_|{}
            ).unwrap();
            let later = json!({"type":"response.output_text.delta","output_index":index,"item_id":id,"delta":"继续"});
            assert!(reply.consume(&later.to_string(), &mut |_| {}).is_err());
            assert_eq!(reply.body, "已结束");
        }
    }

    #[test]
    fn a_conflicting_item_or_late_commentary_never_authorizes_an_action() {
        for item in [
            json!({"type":"message","content":[{"type":"output_text","text":"不同"}]}),
            json!({"type":"message","phase":"commentary","content":[{"type":"output_text","text":"{}"}]}),
            json!({"type":"message","status":"incomplete"}),
            json!({"type":"message","content":[{"type":"refusal"}]}),
        ] {
            let mut reply = Reply::default();
            for event in [
                json!({"type":"response.output_text.delta","output_index":0,"delta":"{}"}),
                json!({"type":"response.output_item.done","output_index":0,"item":item}),
                json!({"type":"response.completed","response":{"status":"completed","output":[]}}),
            ] {
                let _ = reply.consume(&event.to_string(), &mut |_| {});
            }
            assert!(!reply.action_complete());
        }
    }

    #[test]
    fn an_inconsistent_snapshot_cannot_authorize_the_streamed_action() {
        let mut reply = Reply::default();
        reply
            .consume(
                r#"{"type":"response.output_text.delta","delta":"{}"}"#,
                &mut |_| {},
            )
            .unwrap();
        let finished = json!({"type":"response.completed","response":{"status":"completed",
            "output":[{"content":[{"text":"different"}]}]
        }});
        assert!(reply.consume(&finished.to_string(), &mut |_| {}).is_err());
        reply.consume("[DONE]", &mut |_| {}).unwrap();
        assert!(!reply.action_complete());
    }

    #[test]
    fn progress_and_reasoning_are_not_part_of_the_final_action() {
        let mut reply = Reply::default();
        let progress =
            json!({"type":"message","phase":"commentary","id":"p","content":[{"text":"检查"}]});
        let mut shown = String::new();
        for event in [
            json!({"type":"response.output_item.added","output_index":0,"item":progress}),
            json!({"type":"response.output_text.delta","output_index":0,"item_id":"p","delta":"检查"}),
            json!({"type":"response.output_text.done","output_index":0,"item_id":"p","text":"检查"}),
            json!({"type":"response.output_text.delta","output_index":2,"item_id":"a","delta":"{"}),
            json!({"type":"response.output_text.done","output_index":2,"item_id":"a","text":"{}"}),
            json!({"type":"response.completed","response":{"status":"completed","output":[progress,
                {"type":"reasoning","content":[{"type":"reasoning_text","text":"草稿"}]},
                {"type":"message","role":"assistant","content":[{"type":"output_text","text":"{}"}]}
            ]}}),
        ] {
            reply
                .consume(&event.to_string(), &mut |s| shown.push_str(s))
                .unwrap();
        }
        assert_eq!(shown, "{}");
        assert!(reply.action_complete());
    }
}
