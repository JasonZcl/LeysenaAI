//! Keep only normalized controls from native discovery. A chat selection and a
//! scheduled job carry the chosen values, never the authority to add a level.
use super::{provider, render, Controls, Profile, Provider};
use crate::store::{self, err, text, Result};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value as V};

// Two refreshes can finish out of order, or a credential may change in flight.
pub fn begin(db: &Connection, id: &str) -> Result<String> {
    let ticket = store::id();
    db.execute(
        "INSERT INTO model_capabilities(profile,ticket) VALUES(?1,?2)
         ON CONFLICT(profile) DO UPDATE SET ticket=excluded.ticket",
        params![id, ticket],
    )
    .map_err(err)?;
    Ok(ticket)
}

fn compact(choice: &V) -> V {
    let options = choice.get("compatibility").unwrap_or(choice);
    let efforts: Vec<_> = options["supportedReasoningEfforts"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|level| text(level, "reasoningEffort"))
        .collect();
    let fast = options["serviceTiers"]
        .as_array()
        .is_some_and(|tiers| tiers.iter().any(|item| item["id"] == "fast"));
    json!({"levels":efforts, "fast":fast, "default":options["defaultReasoningEffort"],
        "declared":options["effortSource"] == "catalog"})
}

fn unpack<'a>(p: &Profile, model: &str, data: &'a V) -> Controls<'a> {
    let mut efforts: Vec<_> = data["levels"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(V::as_str)
        .filter(|id| crate::model::valid_option(id))
        .take(32)
        .collect();
    // Older builds cached speculative options. Only keep fallback values
    // that still exist in the current rules, including when offline.
    if provider(p) == Provider::Unknown && data["declared"] != true && !efforts.is_empty() {
        let fallback = super::gateway_rules(p, model);
        efforts.retain(|level| fallback.efforts.contains(level));
    }
    let default = data["default"].as_str().filter(|id| efforts.contains(id));
    Controls {
        efforts,
        default,
        fast: data["fast"] == true,
        declared: data["declared"] == true,
    }
}

pub fn finish(
    db: &Connection,
    id: &str,
    ticket: &str,
    p: &Profile,
    result: &mut V,
    refreshed: bool,
) -> Result<()> {
    let models = result["models"].as_array_mut().ok_or("模型目录格式无效")?;
    if refreshed {
        let mut controls = json!({});
        for model in models {
            if model.get("source").is_none() {
                controls[text(model, "model")] = compact(model);
            }
        }
        if db
            .execute(
                "UPDATE model_capabilities SET controls=?3 WHERE profile=?1 AND ticket=?2",
                params![id, ticket, controls.to_string()],
            )
            .map_err(err)?
            == 0
        {
            return Err("模型目录已更新，请重新刷新".into());
        }
    } else {
        let mut restored = false;
        for model in models {
            if let Some(data) = lookup(db, id, text(model, "model"))? {
                let controls = unpack(p, text(model, "model"), &data);
                render(model, provider(p) == Provider::Unknown, &controls);
                restored = true;
            }
        }
        if restored {
            result["notice"] = "暂时无法更新模型目录，正在使用此连接上次读取的设置。".into();
        }
    }
    Ok(())
}

fn lookup(db: &Connection, id: &str, model: &str) -> Result<Option<V>> {
    // Bind the model ID as data, never as a JSON path (IDs may contain dots).
    db.query_row(
        "SELECT m.value FROM model_capabilities c, json_each(c.controls) m
         WHERE c.profile=?1 AND m.key=?2",
        params![id, model],
        |row| row.get::<_, String>(0),
    )
    .optional()
    .map_err(err)?
    .map(|raw| serde_json::from_str(&raw).map_err(err))
    .transpose()
}

pub fn bind(db: &Connection, id: &str, p: &mut Profile) -> Result<()> {
    if let Some(options) = p.options.as_object_mut() {
        options.remove("_catalog");
    }
    if text(&p.options, "reasoningEffort").is_empty() && text(&p.options, "serviceTier").is_empty()
    {
        return Ok(());
    }
    if let Some(data) = lookup(db, id, &p.model)? {
        p.options["_catalog"] =
            json!({"model":p.model,"protocol":p.protocol,"url":p.url,"controls":data});
    }
    Ok(())
}

pub(super) fn bound(p: &Profile) -> Option<Controls<'_>> {
    let entry = &p.options["_catalog"];
    (entry["model"] == p.model && entry["protocol"] == p.protocol && entry["url"] == p.url)
        .then(|| unpack(p, &p.model, &entry["controls"]))
}
