//! Run with cargo run --manifest-path src-tauri/Cargo.toml --example knowledge_fts_bench.
//! Times index initialization only, using synthetic data and an in-memory database.
use evir_lib::knowledge_fts;
use rusqlite::{params, Connection};
use std::time::Instant;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let conn = Connection::open_in_memory()?;
    conn.execute_batch(
        "CREATE TABLE app_entities(entity TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL,
         updated_at INTEGER NOT NULL, PRIMARY KEY(entity, id));
         CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);",
    )?;
    let count = 2_000;
    let mut insert =
        conn.prepare("INSERT INTO app_entities VALUES ('knowledge_chunks', ?1, ?2, 1)")?;
    for index in 0..count {
        let chunk = serde_json::json!({
            "id": index.to_string(), "baseId": "base", "documentId": "doc", "sourceId": "source",
            "ordinal": index, "updatedAt": 1,
            "text": format!("{} {index}", "deployment notes 数据库连接池配置 ".repeat(24)),
        });
        insert.execute(params![index.to_string(), chunk.to_string()])?;
    }
    drop(insert);
    for pass in 0..4 {
        let changes = conn.total_changes();
        let start = Instant::now();
        knowledge_fts::init(&conn)?;
        let elapsed = start.elapsed();
        let writes = conn.total_changes() - changes;
        let indexed: i32 = conn.query_row(
            "SELECT count(*) FROM knowledge_fts WHERE knowledge_fts MATCH 'deployment'",
            [],
            |row| row.get(0),
        )?;
        assert_eq!(indexed, count);
        println!("pass={pass} chunks={count} changes={writes} elapsed={elapsed:?}");
    }
    Ok(())
}
