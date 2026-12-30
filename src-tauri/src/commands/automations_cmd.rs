//! Local scheduled Automations ticker (Phase 4).
//!
//! Evaluates enabled `automations` records persisted in the active profile's
//! SQLite `app_entities` table every 30 seconds and emits `evir://automation-due`
//! events so the frontend executes due automations inside isolated Git
//! worktrees and routes outcomes into the Review Inbox. Zero idle polling in UI!

use std::collections::HashSet;
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::params;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredAutomation {
    id: String,
    #[serde(default)]
    project_id: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    prompt: String,
    #[serde(default)]
    cron_expr: String,
    #[serde(default)]
    isolation: String,
    #[serde(default)]
    approval_policy: String,
    #[serde(default)]
    model_id: Option<String>,
    #[serde(default)]
    enabled: bool,
    #[serde(default)]
    last_run_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AutomationDuePayload {
    pub automation_id: String,
    pub project_id: String,
    pub name: String,
    pub prompt: String,
    pub cron_expr: String,
    pub isolation: String,
    pub approval_policy: String,
    pub model_id: Option<String>,
    pub triggered_at: i64,
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn fired_this_minute() -> &'static Mutex<HashSet<(String, i64)>> {
    static FIRED: OnceLock<Mutex<HashSet<(String, i64)>>> = OnceLock::new();
    FIRED.get_or_init(|| Mutex::new(HashSet::new()))
}

fn parse_cron_field(field: &str, min: u32, max: u32) -> Result<Vec<u32>, String> {
    let mut values = Vec::new();
    for part in field.split(',') {
        let part = part.trim();
        if part.is_empty() {
            return Err(format!("empty cron field segment in '{field}'"));
        }
        let (range_part, step) = match part.split_once('/') {
            Some((lhs, rhs)) => {
                let step_val: u32 = rhs
                    .parse()
                    .map_err(|_| format!("invalid cron step '{rhs}'"))?;
                if step_val == 0 {
                    return Err("cron step must be >= 1".to_owned());
                }
                (lhs, step_val)
            }
            None => (part, 1),
        };
        let (start, end) = if range_part == "*" {
            (min, max)
        } else if let Some((lo, hi)) = range_part.split_once('-') {
            let s: u32 = lo
                .parse()
                .map_err(|_| format!("invalid cron range start '{lo}'"))?;
            let e: u32 = hi
                .parse()
                .map_err(|_| format!("invalid cron range end '{hi}'"))?;
            (s, e)
        } else {
            let v: u32 = range_part
                .parse()
                .map_err(|_| format!("invalid cron number '{range_part}'"))?;
            if part.contains('/') {
                (v, max)
            } else {
                (v, v)
            }
        };
        if start < min || end > max || start > end {
            return Err(format!("cron value out of range ({min}..={max}): '{part}'"));
        }
        let mut cur = start;
        while cur <= end {
            if !values.contains(&cur) {
                values.push(cur);
            }
            match cur.checked_add(step) {
                Some(next) => cur = next,
                None => break,
            }
        }
    }
    values.sort_unstable();
    Ok(values)
}

/// Validate a 5-field cron expression (`minute hour dom month dow`).
pub(crate) fn validate_cron_expr(expr: &str) -> Result<(), String> {
    let parts: Vec<&str> = expr.split_whitespace().collect();
    if parts.len() != 5 {
        return Err(format!("expected 5 cron fields, got {}", parts.len()));
    }
    parse_cron_field(parts[0], 0, 59)?;
    parse_cron_field(parts[1], 0, 23)?;
    parse_cron_field(parts[2], 1, 31)?;
    parse_cron_field(parts[3], 1, 12)?;
    parse_cron_field(parts[4], 0, 7)?;
    Ok(())
}

/// Convert Unix timestamp (seconds) into UTC `(year, month, day, hour, minute, dow)`
/// using Howard Hinnant's civil-from-days algorithm (zero external crate needed).
pub(crate) fn civil_from_unix(ts_secs: i64) -> (i32, u32, u32, u32, u32, u32) {
    let days = ts_secs.div_euclid(86_400);
    let rem = ts_secs.rem_euclid(86_400);
    let hour = (rem / 3_600) as u32;
    let minute = ((rem % 3_600) / 60) as u32;
    // 1970-01-01 was Thursday (4)
    let dow = (days + 4).rem_euclid(7) as u32;

    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = (y + if m <= 2 { 1 } else { 0 }) as i32;
    (year, m as u32, d as u32, hour, minute, dow)
}

/// Check whether a 5-field cron expression matches the given Unix second timestamp (UTC).
pub(crate) fn cron_matches_utc(expr: &str, ts_secs: i64) -> Result<bool, String> {
    let parts: Vec<&str> = expr.split_whitespace().collect();
    if parts.len() != 5 {
        return Err(format!("expected 5 cron fields, got {}", parts.len()));
    }
    let mins = parse_cron_field(parts[0], 0, 59)?;
    let hours = parse_cron_field(parts[1], 0, 23)?;
    let doms = parse_cron_field(parts[2], 1, 31)?;
    let months = parse_cron_field(parts[3], 1, 12)?;
    let dows = parse_cron_field(parts[4], 0, 7)?;

    let (_, month, day, hour, minute, dow) = civil_from_unix(ts_secs);
    let dow_match = dows.contains(&dow) || (dow == 0 && dows.contains(&7));
    Ok(mins.contains(&minute)
        && hours.contains(&hour)
        && doms.contains(&day)
        && months.contains(&month)
        && dow_match)
}

fn collect_due_automations(conn: &rusqlite::Connection, now_secs: i64) -> Vec<AutomationDuePayload> {
    let mut stmt = match conn.prepare("SELECT id, data FROM app_entities WHERE entity = ?1") {
        Ok(s) => s,
        Err(_) => return Vec::new(),
    };
    let rows = match stmt.query_map(params!["automations"], |row| {
        let id: String = row.get(0)?;
        let data: String = row.get(1)?;
        Ok((id, data))
    }) {
        Ok(iter) => iter.filter_map(|r| r.ok()).collect::<Vec<_>>(),
        Err(_) => return Vec::new(),
    };

    let current_minute = now_secs / 60;
    let mut due = Vec::new();
    let Ok(mut fired) = fired_this_minute().lock() else {
        return due;
    };
    fired.retain(|(_, min)| *min >= current_minute.saturating_sub(2));

    for (_id, raw) in rows {
        let Ok(auto) = serde_json::from_str::<StoredAutomation>(&raw) else {
            continue;
        };
        if !auto.enabled || auto.cron_expr.trim().is_empty() || auto.prompt.trim().is_empty() {
            continue;
        }
        if fired.contains(&(auto.id.clone(), current_minute)) {
            continue;
        }
        // Avoid re-firing if already executed within the last 55 seconds.
        if let Some(last_ms) = auto.last_run_at {
            if now_ms().saturating_sub(last_ms) < 55_000 {
                continue;
            }
        }
        if cron_matches_utc(&auto.cron_expr, now_secs).unwrap_or(false) {
            fired.insert((auto.id.clone(), current_minute));
            due.push(AutomationDuePayload {
                automation_id: auto.id,
                project_id: auto.project_id,
                name: auto.name,
                prompt: auto.prompt,
                cron_expr: auto.cron_expr,
                isolation: if auto.isolation.is_empty() {
                    "worktree".to_owned()
                } else {
                    auto.isolation
                },
                approval_policy: if auto.approval_policy.is_empty() {
                    "plan-only".to_owned()
                } else {
                    auto.approval_policy
                },
                model_id: auto.model_id,
                triggered_at: now_ms(),
            });
        }
    }
    due
}

#[tauri::command]
pub(crate) fn automations_validate_cron(cron_expr: String) -> Result<bool, String> {
    validate_cron_expr(&cron_expr)?;
    Ok(true)
}

pub(crate) fn tick_due_automations(app: &AppHandle) {
    if app.try_state::<crate::storage::DatabaseState>().is_none() {
        return;
    }
    let now_secs = now_ms() / 1_000;
    let due = crate::commands::infra::with_connection(app, |conn| {
        Ok(collect_due_automations(conn, now_secs))
    })
    .unwrap_or_default();

    for payload in due {
        let _ = app.emit("evir://automation-due", &payload);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_and_matches_standard_cron_expressions() {
        assert!(validate_cron_expr("*/15 * * * *").is_ok());
        assert!(validate_cron_expr("0 9 * * 1-5").is_ok());
        assert!(validate_cron_expr("30 2 1,15 * *").is_ok());
        assert!(validate_cron_expr("bad cron").is_err());
        assert!(validate_cron_expr("60 9 * * *").is_err());

        // 2026-01-05 09:30:00 UTC is a Monday (dow=1).
        // 2026-01-05 00:00:00 UTC = 1767571200
        let monday_0930: i64 = 1_767_571_200 + 9 * 3_600 + 30 * 60;
        assert!(cron_matches_utc("30 9 * * 1-5", monday_0930).unwrap());
        assert!(!cron_matches_utc("30 9 * * 0,6", monday_0930).unwrap());
        assert!(cron_matches_utc("*/15 9-10 * * *", monday_0930).unwrap());
        assert!(!cron_matches_utc("0 9 * * 1-5", monday_0930).unwrap());
    }

    #[test]
    fn collects_due_automations_and_deduplicates_within_same_minute() {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE app_entities (
                entity TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL,
                updated_at INTEGER NOT NULL, PRIMARY KEY(entity, id)
            );",
        )
        .unwrap();
        let monday_0930: i64 = 1_767_571_200 + 9 * 3_600 + 30 * 60;
        let auto_json = serde_json::json!({
            "id": "auto-1",
            "projectId": "proj-1",
            "name": "Morning Check",
            "prompt": "Audit dependencies",
            "cronExpr": "30 9 * * 1-5",
            "tz": "UTC",
            "isolation": "worktree",
            "approvalPolicy": "plan-only",
            "enabled": true
        })
        .to_string();
        conn.execute(
            "INSERT INTO app_entities (entity, id, data, updated_at) VALUES (?1, ?2, ?3, ?4)",
            params!["automations", "auto-1", auto_json, monday_0930 * 1_000],
        )
        .unwrap();

        let now_secs = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_secs() as i64;
        let (_y, m, d, h, min, dow) = civil_from_unix(now_secs);
        let exact_cron = format!("{min} {h} {d} {m} {dow}");
        let now_auto = serde_json::json!({
            "id": "auto-now",
            "projectId": "proj-1",
            "name": "Now Task",
            "prompt": "Run check",
            "cronExpr": exact_cron,
            "isolation": "worktree",
            "approvalPolicy": "plan-only",
            "enabled": true
        })
        .to_string();
        conn.execute(
            "INSERT INTO app_entities (entity, id, data, updated_at) VALUES (?1, ?2, ?3, ?4)",
            params!["automations", "auto-now", now_auto, now_ms()],
        )
        .unwrap();

        let first = collect_due_automations(&conn, now_secs);
        assert!(first.iter().any(|p| p.automation_id == "auto-now"));
        // Same minute must not double-fire.
        let second = collect_due_automations(&conn, now_secs);
        assert!(second.is_empty());
    }
}
