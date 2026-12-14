//! Read-only view of the engine's SQLite store for the reminder loop.
//!
//! The daemon can't link the app crate, so it queries `engine.db` directly.
//! Only the columns/JSON keys the reminder loop needs are read; the schema is
//! append-only, so this stays stable.

use std::path::PathBuf;

use rusqlite::{Connection, OpenFlags};
use serde_json::Value;

/// One event occurrence relevant to reminders.
#[derive(Debug, Clone)]
pub struct EngineEvent {
    /// Stable key for per-event dedup (uid + recurrence instance).
    pub key: String,
    pub summary: String,
    pub location: Option<String>,
    /// UTC unix millis of the start.
    pub start_ms: i64,
    pub all_day: bool,
    /// Minutes-before-start (negative = after start).
    pub reminders: Vec<i32>,
    /// The user declined this event → suppress its reminder.
    pub declined: bool,
    /// Video-call link, if any. Part of the row shape; the daemon itself
    /// doesn't read it (the app's Meet overlay path does its own query).
    #[allow(dead_code)]
    pub conference_url: Option<String>,
}

/// `<data>/Solstice/engine/engine.db` (pre-1.0: `<data>/CosmiCal/…`). The app
/// migrates by renaming on startup; the daemon just reads whichever exists.
pub fn engine_db_path() -> Option<PathBuf> {
    let data = dirs::data_dir()?;
    let new = data.join("Solstice").join("engine").join("engine.db");
    if new.exists() {
        return Some(new);
    }
    let old = data.join("CosmiCal").join("engine").join("engine.db");
    if old.exists() {
        return Some(old);
    }
    Some(new)
}

/// Events whose start falls in `[from_ms, to_ms)`. Returns empty (not an error)
/// when the engine DB doesn't exist yet — e.g. no accounts connected.
pub fn events_in_range(from_ms: i64, to_ms: i64) -> Result<Vec<EngineEvent>, rusqlite::Error> {
    let Some(path) = engine_db_path() else {
        return Ok(Vec::new());
    };
    if !path.exists() {
        return Ok(Vec::new());
    }

    let conn = Connection::open_with_flags(
        &path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_URI,
    )?;
    // The GUI may be mid-write; wait briefly rather than erroring the tick.
    conn.busy_timeout(std::time::Duration::from_secs(2))?;
    query_events(&conn, from_ms, to_ms)
}

/// Whether `table` has `column` (the daemon may meet a store the app hasn't
/// migrated yet, e.g. right after an upgrade).
fn has_column(conn: &Connection, table: &str, column: &str) -> Result<bool, rusqlite::Error> {
    conn.query_row(
        "SELECT COUNT(*) FROM pragma_table_info(?1) WHERE name = ?2",
        [table, column],
        |r| r.get::<_, i64>(0),
    )
    .map(|n| n > 0)
}

/// The reminder query. Skips events in hidden calendars (`selected = 0`) and
/// paused accounts (`enabled = 0`): the UI doesn't show them, so they must
/// not notify either.
fn query_events(
    conn: &Connection,
    from_ms: i64,
    to_ms: i64,
) -> Result<Vec<EngineEvent>, rusqlite::Error> {
    let account_filter = if has_column(conn, "accounts", "enabled")? {
        " AND a.enabled != 0"
    } else {
        ""
    };
    let mut stmt = conn.prepare(&format!(
        "SELECT e.uid, e.recurrence_id, e.start_ms, e.payload, a.email
         FROM events e
         JOIN calendars c ON c.id = e.calendar_id
         JOIN accounts a ON a.id = c.account_id
         WHERE e.status != 'cancelled'
           AND e.start_ms IS NOT NULL
           AND e.start_ms >= ?1 AND e.start_ms < ?2
           AND c.selected != 0{account_filter}"
    ))?;

    let rows = stmt.query_map([from_ms, to_ms], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, i64>(2)?,
            r.get::<_, String>(3)?,
            r.get::<_, String>(4)?,
        ))
    })?;

    let mut out = Vec::new();
    for row in rows {
        let (uid, recurrence_id, start_ms, payload, email) = row?;
        let p: Value = serde_json::from_str(&payload).unwrap_or(Value::Null);

        let reminders = p["reminders"]
            .as_array()
            .map(|a| a.iter().filter_map(|v| v.as_i64().map(|n| n as i32)).collect())
            .unwrap_or_default();

        let declined = p["attendees"]
            .as_array()
            .map(|a| {
                a.iter().any(|att| {
                    att["email"].as_str().map(|e| e.eq_ignore_ascii_case(&email)).unwrap_or(false)
                        && att["response_status"].as_str() == Some("declined")
                })
            })
            .unwrap_or(false);

        let key = if recurrence_id.is_empty() {
            uid
        } else {
            format!("{uid}::{recurrence_id}")
        };

        out.push(EngineEvent {
            key,
            summary: p["summary"].as_str().unwrap_or("").to_string(),
            location: p["location"].as_str().map(str::to_string),
            start_ms,
            all_day: p["all_day"].as_bool().unwrap_or(false),
            reminders,
            declined,
            conference_url: p["conference_url"].as_str().map(str::to_string),
        });
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn db(with_enabled: bool) -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        let enabled_col = if with_enabled { ", enabled INTEGER NOT NULL DEFAULT 1" } else { "" };
        conn.execute_batch(&format!(
            "CREATE TABLE accounts (id TEXT PRIMARY KEY, email TEXT NOT NULL{enabled_col});
             CREATE TABLE calendars (id TEXT PRIMARY KEY, account_id TEXT NOT NULL,
                                     selected INTEGER NOT NULL DEFAULT 1);
             CREATE TABLE events (calendar_id TEXT NOT NULL, uid TEXT NOT NULL,
                                  recurrence_id TEXT NOT NULL DEFAULT '', status TEXT NOT NULL,
                                  start_ms INTEGER, payload TEXT NOT NULL);"
        ))
        .unwrap();
        conn
    }

    fn add(conn: &Connection, account: &str, cal: &str, selected: i64, uid: &str) {
        conn.execute(
            "INSERT OR IGNORE INTO accounts (id, email) VALUES (?1, 'me@x.com')",
            [account],
        )
        .unwrap();
        conn.execute(
            "INSERT OR IGNORE INTO calendars (id, account_id, selected) VALUES (?1, ?2, ?3)",
            rusqlite::params![cal, account, selected],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO events (calendar_id, uid, status, start_ms, payload)
             VALUES (?1, ?2, 'confirmed', 1000, '{\"summary\":\"x\"}')",
            [cal, uid],
        )
        .unwrap();
    }

    #[test]
    fn hidden_calendars_and_paused_accounts_do_not_notify() {
        let conn = db(true);
        add(&conn, "acct-on", "cal-shown", 1, "shown");
        add(&conn, "acct-on", "cal-hidden", 0, "hidden");
        add(&conn, "acct-off", "cal-paused", 1, "paused");
        conn.execute("UPDATE accounts SET enabled = 0 WHERE id = 'acct-off'", [])
            .unwrap();
        let keys: Vec<String> =
            query_events(&conn, 0, 2000).unwrap().into_iter().map(|e| e.key).collect();
        assert_eq!(keys, vec!["shown".to_string()]);
    }

    #[test]
    fn store_without_enabled_column_still_works() {
        let conn = db(false);
        add(&conn, "acct", "cal", 1, "a");
        add(&conn, "acct", "cal-hidden", 0, "b");
        let keys: Vec<String> =
            query_events(&conn, 0, 2000).unwrap().into_iter().map(|e| e.key).collect();
        assert_eq!(keys, vec!["a".to_string()]);
    }
}
