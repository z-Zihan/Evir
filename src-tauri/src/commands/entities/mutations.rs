//! Shared mutation primitives. The entity and search index always commit or
//! roll back together, including single-record writes from the desktop UI.
use rusqlite::{params, Connection, Result, Transaction};
use serde_json::Value;

use crate::commands::infra::system_time_now_ms;
use crate::knowledge_fts;

pub(super) fn atomic(
    conn: &Connection,
    apply: impl FnOnce(&Transaction<'_>) -> Result<()>,
) -> Result<()> {
    let tx = conn.unchecked_transaction()?;
    apply(&tx)?;
    tx.commit()
}

pub(super) fn put(tx: &Transaction<'_>, entity: &str, id: &str, data: &Value) -> Result<()> {
    let encoded = serde_json::to_string(data)
        .map_err(|error| rusqlite::Error::ToSqlConversionFailure(Box::new(error)))?;
    tx.prepare_cached(
        "INSERT INTO app_entities(entity, id, data, updated_at) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(entity, id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at",
    )?.execute(params![entity, id, encoded, system_time_now_ms()])?;
    knowledge_fts::on_entity_put(tx, entity, id, data)
}

pub(super) fn delete(tx: &Transaction<'_>, entity: &str, id: &str) -> Result<()> {
    tx.prepare_cached("DELETE FROM app_entities WHERE entity = ?1 AND id = ?2")?
        .execute([entity, id])?;
    knowledge_fts::on_entity_delete(tx, entity, id)
}

pub(super) fn clear(tx: &Transaction<'_>, entity: &str) -> Result<()> {
    tx.execute("DELETE FROM app_entities WHERE entity = ?1", [entity])?;
    knowledge_fts::on_entity_clear(tx, entity)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn index_failure_rolls_back_writes_deletes_and_clears() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE app_entities(entity TEXT, id TEXT, data TEXT, updated_at INTEGER, PRIMARY KEY(entity, id));
             CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY, applied_at INTEGER);",
        ).unwrap();
        knowledge_fts::init(&conn).unwrap();
        let entity = "knowledge_chunks";
        let chunk = json!({"baseId": "b1", "text": "old text"});
        atomic(&conn, |tx| put(tx, entity, "c1", &chunk)).unwrap();
        conn.execute_batch("DROP TABLE knowledge_fts").unwrap();

        assert!(atomic(&conn, |tx| put(
            tx,
            entity,
            "c1",
            &json!({"text":"changed"})
        ))
        .is_err());
        assert!(atomic(&conn, |tx| delete(tx, entity, "c1")).is_err());
        assert!(atomic(&conn, |tx| clear(tx, entity)).is_err());
        let data: String = conn
            .query_row("SELECT data FROM app_entities WHERE id = 'c1'", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(data, chunk.to_string());
        knowledge_fts::init(&conn).unwrap();
        let matches =
            knowledge_fts::search_candidates(&conn, &["old".into()], &["b1".into()]).unwrap();
        assert_eq!(matches[0].chunk_id, "c1");
    }
}
