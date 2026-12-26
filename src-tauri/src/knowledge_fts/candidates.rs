//! Materialize only the ranked chunks and the distinct metadata they refer to.
//! Each lookup uses the app_entities primary key on the same connection.
use std::collections::HashSet;

use rusqlite::{Connection, OptionalExtension, Result, Statement};
use serde::Serialize;
use serde_json::Value;

use super::{search_candidates, CHUNK_ENTITY};

#[derive(Serialize)]
pub(crate) struct CandidateSet {
    /// False when none of the requested bases could be searched.
    pub(super) searched: bool,
    pub(super) chunks: Vec<Value>,
    pub(super) documents: Vec<Value>,
    pub(super) sources: Vec<Value>,
    pub(super) bases: Vec<Value>,
}

fn records<'a>(
    statement: &mut Statement<'_>,
    entity: &str,
    ids: impl Iterator<Item = &'a str>,
) -> Result<Vec<Value>> {
    let mut seen = HashSet::new();
    let mut values = Vec::new();
    for id in ids {
        if !seen.insert(id) {
            continue;
        }
        let encoded: Option<String> = statement
            .query_row([entity, id], |row| row.get(0))
            .optional()?;
        if let Some(data) = encoded {
            let value: Value = serde_json::from_str(&data).map_err(|error| {
                rusqlite::Error::FromSqlConversionFailure(
                    0,
                    rusqlite::types::Type::Text,
                    Box::new(error),
                )
            })?;
            if value.get("id").and_then(Value::as_str) == Some(id) {
                values.push(value);
            }
        }
    }
    Ok(values)
}

pub(crate) fn load_candidates(
    conn: &Connection,
    tokens: &[String],
    base_ids: &[String],
) -> Result<CandidateSet> {
    let tx = conn.unchecked_transaction()?;
    let mut lookup =
        tx.prepare_cached("SELECT data FROM app_entities WHERE entity = ?1 AND id = ?2")?;
    // Projects keep their bindings when a base is disabled. Resolve the current
    // state before BM25 truncation so disabled hits never consume the budget.
    let enabled: Vec<String> = records(
        &mut lookup,
        "knowledge_bases",
        base_ids.iter().map(String::as_str),
    )?
    .into_iter()
    .filter(|base| base["enabled"] == true)
    .filter_map(|base| base["id"].as_str().map(str::to_owned))
    .collect();
    let hits = search_candidates(&tx, tokens, &enabled)?;
    let mut chunks = records(
        &mut lookup,
        CHUNK_ENTITY,
        hits.iter().map(|hit| hit.chunk_id.as_str()),
    )?;
    let allowed: HashSet<_> = enabled.iter().map(String::as_str).collect();
    chunks.retain(|chunk| {
        chunk["baseId"]
            .as_str()
            .is_some_and(|id| allowed.contains(id))
    });
    let ids = |key: &'static str| chunks.iter().filter_map(move |chunk| chunk[key].as_str());
    let documents = records(&mut lookup, "knowledge_documents", ids("documentId"))?;
    let sources = records(&mut lookup, "knowledge_sources", ids("sourceId"))?;
    let matched: HashSet<_> = ids("baseId").collect();
    let bases = enabled
        .iter()
        .filter(|id| matched.contains(id.as_str()))
        .map(|id| serde_json::json!({"id": id, "enabled": true}))
        .collect();
    drop(lookup);
    tx.commit()?;
    Ok(CandidateSet {
        searched: !enabled.is_empty() && !tokens.is_empty(),
        chunks,
        documents,
        sources,
        bases,
    })
}

#[cfg(test)]
mod tests {
    use super::super::on_entity_put;
    use super::super::tests::{chunk, connection, save_chunk};
    use super::*;

    fn save_base(conn: &Connection, id: &str, enabled: bool) {
        let data = serde_json::json!({"id": id, "enabled": enabled, "name": "Local base"});
        conn.execute(
            "INSERT OR REPLACE INTO app_entities VALUES ('knowledge_bases', ?1, ?2, 1)",
            rusqlite::params![id, data.to_string()],
        )
        .unwrap();
    }

    #[test]
    fn disabled_bases_do_not_consume_the_candidate_budget() {
        let conn = connection();
        save_base(&conn, "disabled", false);
        save_base(&conn, "enabled", true);
        for (base, source) in [("disabled", "s1"), ("enabled", "s2")] {
            let data = serde_json::json!({
                "id": source, "baseId": base, "enabled": true, "servingState": "ready"
            });
            conn.execute(
                "INSERT INTO app_entities VALUES ('knowledge_sources', ?1, ?2, 1)",
                rusqlite::params![source, data.to_string()],
            )
            .unwrap();
        }
        for n in 0..256 {
            let id = n.to_string();
            let data = chunk(&id, "disabled", "deployment internal");
            save_chunk(&conn, &id, &data);
            on_entity_put(&conn, CHUNK_ENTITY, &id, &data).unwrap();
        }
        let mut data = chunk("guide", "enabled", "deployment guide for users");
        data["sourceId"] = "s2".into();
        save_chunk(&conn, "guide", &data);
        on_entity_put(&conn, CHUNK_ENTITY, "guide", &data).unwrap();

        let search = |word: &str| {
            load_candidates(
                &conn,
                &[word.into()],
                &["disabled".into(), "enabled".into(), "absent".into()],
            )
            .unwrap()
        };
        let results = search("deployment");
        assert!(results.searched);
        assert_eq!(results.chunks.len(), 1);
        assert_eq!(results.chunks[0]["id"], "guide");
        assert_eq!(results.sources.len(), 1);
        assert_eq!(
            results.bases,
            vec![serde_json::json!({"id": "enabled", "enabled": true})]
        );
        let missing = search("internal");
        assert!(missing.searched);
        assert!(missing.chunks.is_empty() && missing.bases.is_empty());

        save_base(&conn, "enabled", false);
        let disabled = search("deployment");
        assert!(!disabled.searched && disabled.chunks.is_empty() && disabled.bases.is_empty());
    }

    #[test]
    fn disabled_sources_cannot_crowd_out_servable_results() {
        let conn = connection();
        save_base(&conn, "b1", true);
        for (id, enabled) in [("s1", false), ("s2", true)] {
            let source = serde_json::json!({"id": id, "enabled": enabled, "status": "ready"});
            conn.execute(
                "INSERT INTO app_entities VALUES ('knowledge_sources', ?1, ?2, 1)",
                rusqlite::params![id, source.to_string()],
            )
            .unwrap();
        }
        for n in 0..256 {
            let id = n.to_string();
            let data = chunk(&id, "b1", "deployment");
            save_chunk(&conn, &id, &data);
            on_entity_put(&conn, CHUNK_ENTITY, &id, &data).unwrap();
        }
        let mut data = chunk("servable", "b1", "deployment guide");
        data["sourceId"] = "s2".into();
        save_chunk(&conn, "servable", &data);
        on_entity_put(&conn, CHUNK_ENTITY, "servable", &data).unwrap();
        let results = load_candidates(&conn, &["deployment".into()], &["b1".into()]).unwrap();
        assert_eq!(results.chunks.len(), 1);
        assert_eq!(results.chunks[0]["id"], "servable");

        // Serving state takes precedence over the old single status, without reindexing.
        conn.execute(
            "UPDATE app_entities SET data = json_set(data, '$.servingState', 'empty')
            WHERE entity = 'knowledge_sources' AND id = 's2'",
            [],
        )
        .unwrap();
        let hidden = load_candidates(&conn, &["deployment".into()], &["b1".into()]).unwrap();
        assert!(hidden.searched);
        assert!(hidden.chunks.is_empty());
    }

    #[test]
    fn candidate_payload_caps_chunks_and_deduplicates_metadata() {
        let conn = connection();
        save_base(&conn, "b1", true);
        for (entity, id) in [
            ("knowledge_sources", "s1"),
            ("knowledge_documents", "d1"),
            ("knowledge_documents", "other"),
        ] {
            let data = if entity == "knowledge_sources" {
                serde_json::json!({"id": id, "enabled": true, "servingState": "ready"})
            } else {
                serde_json::json!({"id": id})
            };
            conn.execute(
                "INSERT INTO app_entities VALUES (?1, ?2, ?3, 1)",
                rusqlite::params![entity, id, data.to_string()],
            )
            .unwrap();
        }
        for n in 0..300 {
            let id = n.to_string();
            let data = chunk(&id, "b1", "deployment notes");
            save_chunk(&conn, &id, &data);
            on_entity_put(&conn, CHUNK_ENTITY, &id, &data).unwrap();
        }
        let records = load_candidates(&conn, &["deployment".into()], &["b1".into()]).unwrap();
        assert_eq!(records.chunks.len(), 256);
        assert_eq!(records.documents, vec![serde_json::json!({"id": "d1"})]);
        assert_eq!(records.sources.len(), 1);
        assert_eq!(records.bases.len(), 1);
        let absent = load_candidates(&conn, &["deployment".into()], &["other".into()]).unwrap();
        assert!(!absent.searched);
        assert!(
            absent.chunks.is_empty()
                && absent.documents.is_empty()
                && absent.sources.is_empty()
                && absent.bases.is_empty()
        );
    }
}
