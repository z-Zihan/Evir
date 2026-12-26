use super::*;

pub(super) fn connection() -> Connection {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(
        "CREATE TABLE app_entities(entity TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, \
         updated_at INTEGER NOT NULL, PRIMARY KEY(entity, id));\
         CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);",
    )
    .unwrap();
    init(&conn).unwrap();
    conn
}

pub(super) fn chunk(id: &str, base: &str, text: &str) -> Value {
    serde_json::json!({
        "id": id, "baseId": base, "sourceId": "s1", "documentId": "d1",
        "ordinal": 0, "text": text, "updatedAt": 1,
    })
}

#[test]
fn tokenize_mirrors_ts_word_and_cjk_bigram_behavior() {
    let tokens = tokenize_index_text("部署 Deploy", "发布说明 release notes 发布流程");
    assert_eq!(
        tokens,
        "部署 deploy 发布 布说 说明 release notes 发布 布流 流程"
    );
}

#[test]
fn put_delete_and_search_stay_in_sync() {
    let conn = connection();
    on_entity_put(
        &conn,
        CHUNK_ENTITY,
        "c1",
        &chunk("c1", "b1", "database indexing strategy"),
    )
    .unwrap();
    on_entity_put(
        &conn,
        CHUNK_ENTITY,
        "c2",
        &chunk("c2", "b1", "unrelated cooking recipe"),
    )
    .unwrap();
    on_entity_put(
        &conn,
        CHUNK_ENTITY,
        "c3",
        &chunk("c3", "b2", "database indexing again"),
    )
    .unwrap();

    let hits = search_candidates(&conn, &["database".to_string()], &["b1".to_string()]).unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].chunk_id, "c1");

    // Base filter excludes other bases' chunks.
    let all = search_candidates(
        &conn,
        &["database".to_string()],
        &["b1".to_string(), "b2".to_string()],
    )
    .unwrap();
    assert_eq!(all.len(), 2);

    // Delete removes from the index.
    on_entity_delete(&conn, CHUNK_ENTITY, "c1").unwrap();
    let after = search_candidates(&conn, &["database".to_string()], &["b1".to_string()]).unwrap();
    assert!(after.is_empty());

    // Clear drops everything.
    on_entity_clear(&conn, CHUNK_ENTITY).unwrap();
    let cleared = search_candidates(&conn, &["database".to_string()], &["b2".to_string()]).unwrap();
    assert!(cleared.is_empty());
}

#[test]
fn cjk_bigram_queries_match_cjk_documents() {
    let conn = connection();
    on_entity_put(
        &conn,
        CHUNK_ENTITY,
        "c1",
        &chunk("c1", "b1", "知识库检索策略分为两级"),
    )
    .unwrap();
    let hits = search_candidates(
        &conn,
        &["知识".to_string(), "检索".to_string()],
        &["b1".to_string()],
    )
    .unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].chunk_id, "c1");
}

#[test]
fn init_backfills_from_existing_chunks() {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(
        "CREATE TABLE app_entities(entity TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, \
         updated_at INTEGER NOT NULL, PRIMARY KEY(entity, id));\
         CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);",
    )
    .unwrap();
    let existing = chunk("old1", "b1", "legacy indexed chunk about tokens");
    conn.execute(
        "INSERT INTO app_entities(entity, id, data, updated_at) VALUES (?1, ?2, ?3, ?4)",
        rusqlite::params![
            CHUNK_ENTITY,
            "old1",
            serde_json::to_string(&existing).unwrap(),
            1
        ],
    )
    .unwrap();
    init(&conn).unwrap();
    let hits = search_candidates(&conn, &["legacy".to_string()], &["b1".to_string()]).unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].chunk_id, "old1");
}

#[test]
fn non_chunk_entities_are_ignored() {
    let conn = connection();
    assert!(on_entity_put(&conn, "messages", "m1", &serde_json::json!({"text": "x"})).is_ok());
    assert!(on_entity_delete(&conn, "settings", "s").is_ok());
    assert!(on_entity_clear(&conn, "plans").is_ok());
}

pub(super) fn save_chunk(conn: &Connection, id: &str, data: &Value) {
    conn.execute(
        "INSERT INTO app_entities VALUES ('knowledge_chunks', ?1, ?2, 1)",
        rusqlite::params![id, data.to_string()],
    )
    .unwrap();
}

#[test]
fn repeated_init_does_not_rewrite_the_fts_index() {
    let conn = connection();
    let value = chunk("same", "b1", "deployment notes");
    save_chunk(&conn, "same", &value);
    on_entity_put(&conn, CHUNK_ENTITY, "same", &value).unwrap();
    let before = conn.total_changes();
    init(&conn).unwrap();
    assert_eq!(
        conn.total_changes(),
        before,
        "reopen should perform no writes"
    );
    assert_eq!(
        search_candidates(&conn, &["notes".into()], &["b1".into()])
            .unwrap()
            .len(),
        1
    );
}

#[test]
fn interrupted_upgrade_retries_and_repairs_partial_v4_index() {
    let conn = connection();
    conn.execute_batch("DELETE FROM schema_migrations WHERE version > 4")
        .unwrap();
    save_chunk(&conn, "old", &chunk("old", "b1", "durable document"));
    on_entity_put(
        &conn,
        CHUNK_ENTITY,
        "stale",
        &chunk("stale", "b1", "stale index"),
    )
    .unwrap();
    conn.execute_batch(
        "CREATE TRIGGER pause_upgrade BEFORE INSERT ON schema_migrations
        WHEN NEW.version > 4 BEGIN SELECT RAISE(ABORT, 'interrupted'); END;",
    )
    .unwrap();
    assert!(init(&conn).is_err());
    let search = |word: &str| search_candidates(&conn, &[word.into()], &["b1".into()]).unwrap();
    assert_eq!(search("stale").len(), 1);
    conn.execute_batch("DROP TRIGGER pause_upgrade").unwrap();
    init(&conn).unwrap();
    assert!(search("stale").is_empty());
    assert_eq!(search("durable")[0].chunk_id, "old");
}

#[test]
fn update_or_remove_text_replaces_only_the_target_chunk() {
    let conn = connection();
    for id in ["first", "second"] {
        on_entity_put(&conn, CHUNK_ENTITY, id, &chunk(id, "b1", "original")).unwrap();
    }
    on_entity_put(
        &conn,
        CHUNK_ENTITY,
        "first",
        &chunk("first", "b2", "replacement"),
    )
    .unwrap();
    let hits = search_candidates(&conn, &["original".into()], &["b1".into()]).unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].chunk_id, "second");
    assert_eq!(
        search_candidates(&conn, &["replacement".into()], &["b2".into()])
            .unwrap()
            .len(),
        1
    );
    on_entity_put(&conn, CHUNK_ENTITY, "first", &chunk("first", "b2", "")).unwrap();
    assert!(
        search_candidates(&conn, &["replacement".into()], &["b2".into()])
            .unwrap()
            .is_empty()
    );
}

#[test]
fn reopening_after_legacy_rebuild_restores_stable_keys() {
    let conn = connection();
    for (id, word) in [("b", "bravo"), ("a", "alpha")] {
        let data = chunk(id, "b1", word);
        save_chunk(&conn, id, &data);
        on_entity_put(&conn, CHUNK_ENTITY, id, &data).unwrap();
    }
    // Older builds replace the FTS rows in a different order, without touching
    // either the migration record or the new stable key table.
    conn.execute_batch(
        "DELETE FROM knowledge_fts;
        INSERT INTO knowledge_fts(rowid,chunk_id,base_id,tokens)
        VALUES (1,'a','b1','alpha'), (2,'b','b1','bravo');",
    )
    .unwrap();
    init(&conn).unwrap();
    on_entity_put(&conn, CHUNK_ENTITY, "a", &chunk("a", "b1", "changed")).unwrap();
    let hits = search_candidates(&conn, &["bravo".into()], &["b1".into()]).unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].chunk_id, "b");
}
