//! SQLite-backed structured entity storage: the `db_*` and `entity_*`
//! commands over the `app_entities` table, plus the SQL allowlist validators
//! (`has_statement_tail`, `validate_query_sql`, `validate_update_sql`) that
//! keep queries read-only and single-statement and updates single-DML.

use serde::Deserialize;
use serde_json::Value;
use tauri::{AppHandle, Manager};

use crate::storage::{self, DatabaseState};

use super::infra::{app_data_dir, validate_entity, with_connection};

mod mutations;
mod sql;
use sql::{validate_query_sql, validate_update_sql};

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub(crate) enum EntityMutation {
    Write {
        entity: String,
        id: String,
        data: Value,
    },
    Delete {
        entity: String,
        id: String,
    },
    Clear {
        entity: String,
    },
}

#[tauri::command(async)]
pub(crate) fn db_init(app: AppHandle) -> Result<String, String> {
    let data_dir = app_data_dir(&app)?;
    let registry =
        crate::profiles::ensure_registry(&data_dir).map_err(|error| error.to_string())?;
    let active = crate::profiles::active_profile(&registry).map_err(|error| error.to_string())?;
    let db_path = crate::profiles::profile_db_path(&data_dir, &active.id);
    let new_conn = storage::init_db_at(&db_path).map_err(|error| error.to_string())?;
    let state = app.state::<DatabaseState>();
    let mut conn = state
        .conn
        .lock()
        .map_err(|_| "database lock is poisoned".to_owned())?;
    *conn = new_conn;
    Ok(db_path.to_string_lossy().into_owned())
}

#[tauri::command(async)]
pub(crate) fn db_query(
    app: AppHandle,
    sql: String,
    params: Vec<Value>,
) -> Result<Vec<Value>, String> {
    validate_query_sql(&sql)?;
    with_connection(&app, |conn| storage::execute_query(conn, &sql, &params))
}

#[tauri::command(async)]
pub(crate) fn db_update(app: AppHandle, sql: String, params: Vec<Value>) -> Result<usize, String> {
    validate_update_sql(&sql)?;
    with_connection(&app, |conn| storage::execute_update(conn, &sql, &params))
}

#[tauri::command(async)]
pub(crate) fn entity_get(
    app: AppHandle,
    entity: String,
    id: String,
) -> Result<Option<Value>, String> {
    validate_entity(&entity)?;
    with_connection(&app, |conn| {
        let mut statement =
            conn.prepare("SELECT data FROM app_entities WHERE entity = ?1 AND id = ?2")?;
        let mut rows = statement.query(rusqlite::params![entity, id])?;
        let Some(row) = rows.next()? else {
            return Ok(None);
        };
        let data: String = row.get(0)?;
        serde_json::from_str(&data).map(Some).map_err(|error| {
            rusqlite::Error::FromSqlConversionFailure(
                0,
                rusqlite::types::Type::Text,
                Box::new(error),
            )
        })
    })
}

#[tauri::command(async)]
pub(crate) fn entity_list(app: AppHandle, entity: String) -> Result<Vec<Value>, String> {
    validate_entity(&entity)?;
    with_connection(&app, |conn| {
        let mut statement = conn.prepare(
            "SELECT data FROM app_entities WHERE entity = ?1 ORDER BY updated_at DESC, id ASC",
        )?;
        let rows = statement.query_map(rusqlite::params![entity], |row| {
            let data: String = row.get(0)?;
            serde_json::from_str(&data).map_err(|error| {
                rusqlite::Error::FromSqlConversionFailure(
                    0,
                    rusqlite::types::Type::Text,
                    Box::new(error),
                )
            })
        })?;
        rows.collect()
    })
}

#[tauri::command(async)]
pub(crate) fn entity_put(
    app: AppHandle,
    entity: String,
    id: String,
    data: Value,
) -> Result<(), String> {
    validate_entity(&entity)?;
    with_connection(&app, |conn| {
        mutations::atomic(conn, |tx| mutations::put(tx, &entity, &id, &data))
    })
}

#[tauri::command(async)]
pub(crate) fn entity_put_many(
    app: AppHandle,
    entity: String,
    records: Vec<Value>,
) -> Result<(), String> {
    validate_entity(&entity)?;
    with_connection(&app, |conn| {
        mutations::atomic(conn, |tx| {
            for record in records {
                let id = record
                    .get(if entity == "settings" { "name" } else { "id" })
                    .and_then(Value::as_str)
                    .ok_or_else(|| rusqlite::Error::InvalidParameterName("record id".to_owned()))?;
                mutations::put(tx, &entity, id, &record)?;
            }
            Ok(())
        })
    })
}

#[tauri::command(async)]
pub(crate) fn entity_delete(app: AppHandle, entity: String, id: String) -> Result<(), String> {
    validate_entity(&entity)?;
    with_connection(&app, |conn| {
        mutations::atomic(conn, |tx| mutations::delete(tx, &entity, &id))
    })
}

#[tauri::command(async)]
pub(crate) fn entity_delete_many(
    app: AppHandle,
    entity: String,
    ids: Vec<String>,
) -> Result<(), String> {
    validate_entity(&entity)?;
    with_connection(&app, |conn| {
        mutations::atomic(conn, |tx| {
            for id in ids {
                mutations::delete(tx, &entity, &id)?;
            }
            Ok(())
        })
    })
}

#[tauri::command(async)]
pub(crate) fn entity_clear(app: AppHandle, entity: String) -> Result<(), String> {
    validate_entity(&entity)?;
    with_connection(&app, |conn| {
        mutations::atomic(conn, |tx| mutations::clear(tx, &entity))
    })
}

#[tauri::command(async)]
pub(crate) fn entity_apply(app: AppHandle, mutations: Vec<EntityMutation>) -> Result<(), String> {
    for mutation in &mutations {
        let entity = match mutation {
            EntityMutation::Write { entity, .. }
            | EntityMutation::Delete { entity, .. }
            | EntityMutation::Clear { entity } => entity,
        };
        validate_entity(entity)?;
    }
    with_connection(&app, |conn| {
        mutations::atomic(conn, |tx| {
            for mutation in mutations {
                match mutation {
                    EntityMutation::Write { entity, id, data } => {
                        mutations::put(tx, &entity, &id, &data)?
                    }
                    EntityMutation::Delete { entity, id } => mutations::delete(tx, &entity, &id)?,
                    EntityMutation::Clear { entity } => mutations::clear(tx, &entity)?,
                }
            }
            Ok(())
        })
    })
}

/// Fetch bounded FTS results and their provenance in one IPC round trip.
#[tauri::command(async)]
pub(crate) fn knowledge_fts_search(
    app: AppHandle,
    tokens: Vec<String>,
    base_ids: Vec<String>,
) -> Result<crate::knowledge_fts::CandidateSet, String> {
    with_connection(&app, |conn| {
        crate::knowledge_fts::load_candidates(conn, &tokens, &base_ids)
    })
}
