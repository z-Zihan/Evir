//! Knowledge FTS5 index (KNOW-2): the v1 retriever shipped every search as a
//! full in-memory scan of all chunks on the JS side. This module maintains an
//! FTS5 index inside the same per-profile SQLite database so search becomes a
//! DB-side candidate prefilter — the JS scorer only sees chunks that actually
//! match a query token, preserving the v1 scoring/no-result semantics.
//!
//! Index maintenance rides the generic entity commands: every write/delete of
//! `knowledge_chunks` through `entity_put*`/`entity_delete*`/`entity_clear`/
//! `entity_apply` syncs the matching `knowledge_fts` rows in the SAME
//! transaction, so the index can never drift from `app_entities`.
//!
//! Tokenization mirrors the TS `tokenize()` (retrieval.ts): word tokens
//! (≥2 alphanumeric chars) plus CJK bigrams, space-joined; FTS5's unicode61
//! tokenizer then only needs to split on spaces.

use rusqlite::Connection;
use serde_json::Value;

mod candidates;
pub(crate) use candidates::{load_candidates, CandidateSet};

const FTS_TABLE: &str = "knowledge_fts";
const CHUNK_ENTITY: &str = "knowledge_chunks";
/// Cap on candidates returned to the JS scorer (bm25-ranked).
const MAX_CANDIDATES: i64 = 256;

fn is_cjk(code: u32) -> bool {
    matches!(code,
        0x1100..=0x11FF   // Hangul Jamo
        | 0x3040..=0x309F // Hiragana
        | 0x30A0..=0x30FF // Katakana
        | 0x3400..=0x4DBF // CJK Extension A
        | 0x4E00..=0x9FFF // CJK Unified
        | 0xAC00..=0xD7AF // Hangul syllables
    )
}

/// Mirror of the TS tokenizer: word runs (≥2 alphanumeric) + CJK bigrams.
pub fn tokenize_index_text(heading: &str, text: &str) -> String {
    let combined = format!("{heading} {text}").to_lowercase();
    let mut tokens: Vec<String> = Vec::new();
    let mut word = String::new();
    let mut cjk_run: Vec<char> = Vec::new();

    let flush_word = |word: &mut String, tokens: &mut Vec<String>| {
        if word.chars().count() >= 2 {
            tokens.push(word.clone());
        }
        word.clear();
    };

    for character in combined.chars() {
        if is_cjk(character as u32) {
            flush_word(&mut word, &mut tokens);
            cjk_run.push(character);
            continue;
        }
        if !cjk_run.is_empty() {
            for index in 0..cjk_run.len().saturating_sub(1) {
                tokens.push(cjk_run[index..index + 2].iter().collect());
            }
            if cjk_run.len() == 1 {
                // Single CJK char runs make no bigram; index the char alone so
                // single-char documents remain findable.
                tokens.push(cjk_run[0].to_string());
            }
            cjk_run.clear();
        }
        if character.is_alphanumeric() || character == '_' || character == '-' {
            word.push(character);
        } else {
            flush_word(&mut word, &mut tokens);
        }
    }
    flush_word(&mut word, &mut tokens);
    if !cjk_run.is_empty() {
        for index in 0..cjk_run.len().saturating_sub(1) {
            tokens.push(cjk_run[index..index + 2].iter().collect());
        }
        if cjk_run.len() == 1 {
            tokens.push(cjk_run[0].to_string());
        }
    }
    tokens.join(" ")
}

fn chunk_index_tokens(data: &Value) -> Option<String> {
    let heading = data.get("heading").and_then(Value::as_str).unwrap_or("");
    let text = data.get("text").and_then(Value::as_str).unwrap_or("");
    if text.is_empty() {
        return None;
    }
    Some(tokenize_index_text(heading, text))
}

/// Version 4 recorded completion before backfilling, so even a marked database
/// can have a partial index. Version 5 repairs that once and gives unindexed
/// chunk IDs a stable, indexed lookup for updates and deletes.
pub fn init(conn: &Connection) -> rusqlite::Result<()> {
    let tx = conn.unchecked_transaction()?;
    let ready: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version = 5)
         AND (SELECT count(*) FROM sqlite_schema WHERE type = 'table'
              AND name IN ('knowledge_fts', 'knowledge_fts_keys')) = 2",
        [],
        |row| row.get(0),
    )?;
    // A v4 binary can rebuild the FTS table without updating the v5 key
    // mapping. Its full DELETE removes the empty marker at reserved rowid 0.
    if ready
        && tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM knowledge_fts WHERE rowid = 0)",
            [],
            |row| row.get::<_, bool>(0),
        )?
    {
        return tx.commit();
    }

    tx.execute_batch(
        "CREATE VIRTUAL TABLE IF NOT EXISTS knowledge_fts USING fts5(
            chunk_id UNINDEXED, base_id UNINDEXED, tokens);
         CREATE TABLE IF NOT EXISTS knowledge_fts_keys(
            id INTEGER PRIMARY KEY, chunk_id TEXT NOT NULL UNIQUE, source_id TEXT NOT NULL);
         DELETE FROM knowledge_fts;
         DELETE FROM knowledge_fts_keys;
         INSERT INTO knowledge_fts(rowid, chunk_id, base_id, tokens) VALUES (0, '', '', '');",
    )?;
    rebuild(&tx)?;
    tx.execute_batch(
        "INSERT OR IGNORE INTO schema_migrations(version, applied_at)
            VALUES (4, unixepoch() * 1000), (5, unixepoch() * 1000);",
    )?;
    tx.commit()
}

fn rebuild(conn: &Connection) -> rusqlite::Result<()> {
    let mut statement = conn.prepare("SELECT id, data FROM app_entities WHERE entity = ?1")?;
    let mut rows = statement.query([CHUNK_ENTITY])?;
    while let Some(row) = rows.next()? {
        let encoded: String = row.get(1)?;
        if let Ok(data) = serde_json::from_str::<Value>(&encoded) {
            upsert_row(conn, &row.get::<_, String>(0)?, &data)?;
        }
    }
    Ok(())
}

fn upsert_row(conn: &Connection, id: &str, data: &Value) -> rusqlite::Result<()> {
    let Some(tokens) = chunk_index_tokens(data) else {
        return delete_row(conn, id);
    };
    let base_id = data.get("baseId").and_then(Value::as_str).unwrap_or("");
    let source_id = data.get("sourceId").and_then(Value::as_str).unwrap_or("");
    conn.prepare_cached(
        "INSERT INTO knowledge_fts_keys(chunk_id, source_id) VALUES (?1, ?2)
         ON CONFLICT(chunk_id) DO UPDATE SET source_id = excluded.source_id",
    )?
    .execute([id, source_id])?;
    conn.prepare_cached(
        "INSERT OR REPLACE INTO knowledge_fts(rowid, chunk_id, base_id, tokens)
         SELECT id, chunk_id, ?2, ?3 FROM knowledge_fts_keys WHERE chunk_id = ?1",
    )?
    .execute(rusqlite::params![id, base_id, tokens])?;
    Ok(())
}

fn delete_row(conn: &Connection, id: &str) -> rusqlite::Result<()> {
    conn.prepare_cached(
        "DELETE FROM knowledge_fts WHERE rowid = (SELECT id FROM knowledge_fts_keys WHERE chunk_id = ?1)",
    )?.execute([id])?;
    conn.prepare_cached("DELETE FROM knowledge_fts_keys WHERE chunk_id = ?1")?
        .execute([id])?;
    Ok(())
}

/// These hooks share the caller's entity transaction.
pub fn on_entity_put(
    conn: &Connection,
    entity: &str,
    id: &str,
    data: &Value,
) -> rusqlite::Result<()> {
    if entity == CHUNK_ENTITY {
        upsert_row(conn, id, data)?;
    }
    Ok(())
}

pub fn on_entity_delete(conn: &Connection, entity: &str, id: &str) -> rusqlite::Result<()> {
    if entity == CHUNK_ENTITY {
        delete_row(conn, id)?;
    }
    Ok(())
}

pub fn on_entity_clear(conn: &Connection, entity: &str) -> rusqlite::Result<()> {
    if entity == CHUNK_ENTITY {
        conn.execute_batch(
            "DELETE FROM knowledge_fts WHERE rowid != 0; DELETE FROM knowledge_fts_keys;",
        )?;
    }
    Ok(())
}

pub struct FtsCandidate {
    pub chunk_id: String,
    /// bm25 rank ascending = better match (SQLite convention: smaller is better).
    pub rank: f64,
}

/// Candidate prefilter: chunks matching ANY query token, filtered to the
/// given bases, bm25-ranked, capped. The JS scorer applies the v1 overlap
/// scoring and no-result honesty on this (much smaller) set.
pub fn search_candidates(
    conn: &Connection,
    tokens: &[String],
    base_ids: &[String],
) -> rusqlite::Result<Vec<FtsCandidate>> {
    if tokens.is_empty() || base_ids.is_empty() {
        return Ok(Vec::new());
    }
    // Quote each token for FTS5 MATCH syntax; tokens are our own word/bigram
    // alphabet (alphanumeric + CJK) so quoting is a pure safety net.
    let match_query = tokens
        .iter()
        .map(|token| format!("\"{}\"", token.replace('"', "")))
        .collect::<Vec<_>>()
        .join(" OR ");
    let placeholders = base_ids.iter().map(|_| "?").collect::<Vec<_>>().join(",");
    // Exclude disabled and unservable sources before the rank cutoff.
    // Read the current source state so toggles need no chunk reindexing.
    let sql = format!(
        "SELECT chunk_id, rank FROM {FTS_TABLE}
         WHERE {FTS_TABLE} MATCH ?1 AND base_id IN ({placeholders})
         AND (SELECT source_id FROM knowledge_fts_keys WHERE id = {FTS_TABLE}.rowid)
             NOT IN (SELECT id FROM app_entities WHERE entity = 'knowledge_sources'
                     AND (json_extract(data, '$.enabled') IS NOT 1
                          OR coalesce(json_extract(data, '$.servingState'),
                                      json_extract(data, '$.status')) IS NOT 'ready'))
         ORDER BY rank LIMIT {MAX_CANDIDATES}"
    );
    let mut params: Vec<&dyn rusqlite::ToSql> = vec![&match_query];
    for base_id in base_ids {
        params.push(base_id);
    }
    let mut statement = conn.prepare(&sql)?;
    let rows = statement.query_map(params.as_slice(), |row| {
        Ok(FtsCandidate {
            chunk_id: row.get(0)?,
            rank: row.get(1)?,
        })
    })?;
    rows.collect()
}

#[cfg(test)]
mod tests;
