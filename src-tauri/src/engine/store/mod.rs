//! Local SQLite store for the sync engine.
//!
//! Holds every connected account, its calendars, their events, per-calendar
//! incremental-sync cursors, and an outbox table (not drained today: writes go
//! straight to the provider). It's the offline source of
//! truth the UI reads from; provider clients reconcile it in the background.
//!
//! rusqlite is synchronous; calls are cheap and local, so we guard a single
//! connection with a mutex rather than pulling in an async pool.

use std::path::Path;
use std::sync::Mutex;

use anyhow::{Context, Result};
use rusqlite::{params, Connection, OptionalExtension};

use super::model::{
    Account, AccountId, Calendar, CalendarId, EventRecord, EventStatus, OutboxJob, OutboxOp,
    Provider, SyncState,
};

const SCHEMA: &str = r#"
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS accounts (
    id            TEXT PRIMARY KEY,
    provider      TEXT NOT NULL,
    email         TEXT NOT NULL,
    display_name  TEXT NOT NULL,
    created_at_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS calendars (
    id                TEXT PRIMARY KEY,
    account_id        TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    remote_id         TEXT NOT NULL,
    name              TEXT NOT NULL,
    color             TEXT,
    read_only         INTEGER NOT NULL DEFAULT 0,
    selected          INTEGER NOT NULL DEFAULT 1,
    default_reminders TEXT NOT NULL DEFAULT '[]',
    -- Whether this is the user's own calendar rather than one shared with them.
    -- Defaults to 1 so a pre-existing row keeps behaving as it did.
    is_owner          INTEGER NOT NULL DEFAULT 1,
    is_primary        INTEGER NOT NULL DEFAULT 1,
    teams_provider    TEXT
);

CREATE TABLE IF NOT EXISTS events (
    calendar_id   TEXT NOT NULL REFERENCES calendars(id) ON DELETE CASCADE,
    uid           TEXT NOT NULL,
    recurrence_id TEXT NOT NULL DEFAULT '',
    etag          TEXT,
    updated_ms    INTEGER,
    start_ms      INTEGER,
    end_ms        INTEGER,
    status        TEXT NOT NULL,
    payload       TEXT NOT NULL,
    PRIMARY KEY (calendar_id, uid, recurrence_id)
);
CREATE INDEX IF NOT EXISTS events_by_range ON events (calendar_id, start_ms, end_ms);

CREATE TABLE IF NOT EXISTS sync_state (
    calendar_id      TEXT PRIMARY KEY REFERENCES calendars(id) ON DELETE CASCADE,
    sync_token       TEXT,
    ctag             TEXT,
    last_synced_ms   INTEGER,
    last_full_sync_ms INTEGER
);

-- The authoritative ICS for a recurring event on a LOCAL calendar (no remote
-- holds it for us). Occurrence rows in `events` are expanded from this.
CREATE TABLE IF NOT EXISTS local_masters (
    calendar_id TEXT NOT NULL REFERENCES calendars(id) ON DELETE CASCADE,
    uid         TEXT NOT NULL,
    ics         TEXT NOT NULL,
    PRIMARY KEY (calendar_id, uid)
);

CREATE TABLE IF NOT EXISTS outbox (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    calendar_id      TEXT NOT NULL REFERENCES calendars(id) ON DELETE CASCADE,
    op               TEXT NOT NULL,
    attempts         INTEGER NOT NULL DEFAULT 0,
    last_error       TEXT,
    next_retry_at_ms INTEGER NOT NULL DEFAULT 0
);
"#;

pub struct Store {
    conn: Mutex<Connection>,
}

/// Apply additive schema migrations to a DB created by an older build. Each
/// `ADD COLUMN` fails harmlessly ("duplicate column name") once it exists, so
/// this is idempotent and safe to run on every open.
fn migrate(conn: &Connection) {
    let _ = conn.execute(
        "ALTER TABLE calendars ADD COLUMN default_reminders TEXT NOT NULL DEFAULT '[]'",
        [],
    );
    let _ = conn.execute(
        "ALTER TABLE calendars ADD COLUMN is_owner INTEGER NOT NULL DEFAULT 1",
        [],
    );
    let _ = conn.execute(
        "ALTER TABLE calendars ADD COLUMN is_primary INTEGER NOT NULL DEFAULT 1",
        [],
    );
    // NULL until the next calendar refresh reads Graph's answer; only Outlook
    // calendars ever set it.
    let _ = conn.execute("ALTER TABLE calendars ADD COLUMN teams_provider TEXT", []);
    let _ = conn.execute("ALTER TABLE sync_state ADD COLUMN last_full_sync_ms INTEGER", []);
    let _ = conn.execute(
        "ALTER TABLE accounts ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1",
        [],
    );

    // Versioned one-time backfills. Bump TARGET and add an arm when the stored
    // event shape changes in a way that needs a full re-fetch.
    const TARGET: i64 = 1;
    let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap_or(0);
    if version < 1 {
        // v1: events predating reminder support have empty reminders in their
        // payload. Clear sync cursors so the next sync re-fetches every event
        // and re-maps it with reminders.
        let _ = conn.execute("DELETE FROM sync_state", []);
    }
    if version < TARGET {
        let _ = conn.execute_batch(&format!("PRAGMA user_version = {TARGET}"));
    }
}

impl Store {
    /// Open (creating if needed) the store at `path` and apply the schema.
    pub fn open(path: impl AsRef<Path>) -> Result<Self> {
        let conn = Connection::open(path).context("open engine db")?;
        conn.execute_batch(SCHEMA).context("apply schema")?;
        migrate(&conn);
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    /// In-memory store, for tests.
    pub fn open_in_memory() -> Result<Self> {
        let conn = Connection::open_in_memory()?;
        conn.execute_batch(SCHEMA)?;
        migrate(&conn);
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Connection> {
        // A poisoned lock means a prior thread panicked mid-write; recover the
        // guard rather than cascade the panic — the DB itself is consistent.
        self.conn.lock().unwrap_or_else(|e| e.into_inner())
    }

    // --- accounts --------------------------------------------------------

    pub fn upsert_account(&self, account: &Account, created_at_ms: i64) -> Result<()> {
        // On reconnect, keep the stored display_name: it may be a custom label
        // the user chose (rename_account), which a re-auth must not clobber.
        self.lock().execute(
            "INSERT INTO accounts (id, provider, email, display_name, created_at_ms)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(id) DO UPDATE SET
               provider = excluded.provider,
               email = excluded.email",
            params![
                account.id.0,
                provider_str(account.provider),
                account.email,
                account.display_name,
                created_at_ms,
            ],
        )?;
        Ok(())
    }

    /// Set a user-chosen label on an account (shown in the sidebar and settings).
    pub fn rename_account(&self, id: &AccountId, display_name: &str) -> Result<()> {
        self.lock().execute(
            "UPDATE accounts SET display_name = ?2 WHERE id = ?1",
            params![id.0, display_name],
        )?;
        Ok(())
    }

    pub fn accounts(&self) -> Result<Vec<Account>> {
        let conn = self.lock();
        let mut stmt = conn.prepare(
            "SELECT id, provider, email, display_name, enabled FROM accounts ORDER BY email",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(Account {
                id: AccountId(r.get(0)?),
                provider: provider_from_str(&r.get::<_, String>(1)?),
                email: r.get(2)?,
                display_name: r.get(3)?,
                enabled: r.get::<_, i64>(4)? != 0,
            })
        })?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    /// Enable/disable an account without touching its credentials or data.
    pub fn set_account_enabled(&self, id: &AccountId, enabled: bool) -> Result<()> {
        self.lock().execute(
            "UPDATE accounts SET enabled = ?2 WHERE id = ?1",
            params![id.0, enabled as i64],
        )?;
        Ok(())
    }

    pub fn remove_account(&self, id: &AccountId) -> Result<()> {
        // ON DELETE CASCADE removes the account's calendars, events, sync
        // state and outbox rows.
        self.lock()
            .execute("DELETE FROM accounts WHERE id = ?1", params![id.0])?;
        Ok(())
    }

    // --- calendars -------------------------------------------------------

    pub fn upsert_calendar(&self, cal: &Calendar) -> Result<()> {
        let default_reminders = serde_json::to_string(&cal.default_reminders).unwrap_or("[]".into());
        self.lock().execute(
            "INSERT INTO calendars
               (id, account_id, remote_id, name, color, read_only, selected,
                default_reminders, is_owner, is_primary, teams_provider)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
             ON CONFLICT(id) DO UPDATE SET
               name = excluded.name,
               color = excluded.color,
               read_only = excluded.read_only,
               default_reminders = excluded.default_reminders,
               is_owner = excluded.is_owner,
               is_primary = excluded.is_primary,
               teams_provider = excluded.teams_provider",
            params![
                cal.id.0,
                cal.account_id.0,
                cal.remote_id,
                cal.name,
                cal.color,
                cal.read_only as i64,
                cal.selected as i64,
                default_reminders,
                cal.is_owner as i64,
                cal.is_primary as i64,
                cal.teams_provider,
            ],
        )?;
        Ok(())
    }

    pub fn calendars(&self) -> Result<Vec<Calendar>> {
        let conn = self.lock();
        let mut stmt = conn.prepare(
            "SELECT id, account_id, remote_id, name, color, read_only, selected,
                    default_reminders, is_owner, is_primary, teams_provider
             FROM calendars",
        )?;
        let rows = stmt.query_map([], |r| {
            let default_reminders: String = r.get(7)?;
            Ok(Calendar {
                id: CalendarId(r.get(0)?),
                account_id: AccountId(r.get(1)?),
                remote_id: r.get(2)?,
                name: r.get(3)?,
                color: r.get(4)?,
                read_only: r.get::<_, i64>(5)? != 0,
                selected: r.get::<_, i64>(6)? != 0,
                default_reminders: serde_json::from_str(&default_reminders).unwrap_or_default(),
                is_owner: r.get::<_, i64>(8)? != 0,
                is_primary: r.get::<_, i64>(9)? != 0,
                teams_provider: r.get(10)?,
            })
        })?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    pub fn set_calendar_selected(&self, id: &CalendarId, selected: bool) -> Result<()> {
        self.lock().execute(
            "UPDATE calendars SET selected = ?2 WHERE id = ?1",
            params![id.0, selected as i64],
        )?;
        Ok(())
    }

    /// Remove one calendar (events/sync state/outbox/local masters cascade).
    pub fn remove_calendar(&self, id: &CalendarId) -> Result<()> {
        self.lock()
            .execute("DELETE FROM calendars WHERE id = ?1", params![id.0])?;
        Ok(())
    }

    /// Remove an account's calendars that aren't in `keep` — i.e. calendars the
    /// provider no longer returns (deleted/unsubscribed server-side). Their
    /// events, sync state, and outbox rows cascade away. No-op when `keep` is
    /// empty, to avoid wiping everything on a transient empty listing.
    pub fn remove_calendars_not_in(&self, account_id: &AccountId, keep: &[CalendarId]) -> Result<()> {
        if keep.is_empty() {
            return Ok(());
        }
        let placeholders = keep.iter().map(|_| "?").collect::<Vec<_>>().join(",");
        let sql =
            format!("DELETE FROM calendars WHERE account_id = ? AND id NOT IN ({placeholders})");
        let mut args: Vec<&dyn rusqlite::ToSql> = Vec::with_capacity(keep.len() + 1);
        args.push(&account_id.0);
        for k in keep {
            args.push(&k.0);
        }
        self.lock().execute(&sql, args.as_slice())?;
        Ok(())
    }

    // --- events ----------------------------------------------------------

    pub fn upsert_event(&self, e: &EventRecord) -> Result<()> {
        self.lock().execute(
            "INSERT INTO events
               (calendar_id, uid, recurrence_id, etag, updated_ms, start_ms, end_ms, status, payload)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
             ON CONFLICT(calendar_id, uid, recurrence_id) DO UPDATE SET
               etag = excluded.etag,
               updated_ms = excluded.updated_ms,
               start_ms = excluded.start_ms,
               end_ms = excluded.end_ms,
               status = excluded.status,
               payload = excluded.payload",
            params![
                e.calendar_id.0,
                e.uid,
                e.recurrence_id.clone().unwrap_or_default(),
                e.etag,
                e.updated_ms,
                e.start_ms,
                e.end_ms,
                status_str(e.status),
                serde_json::to_string(&e.payload)?,
            ],
        )?;
        Ok(())
    }

    /// Delete an event (all overrides when `recurrence_id` is None, or a single
    /// overridden instance when set).
    pub fn delete_event(&self, cal: &CalendarId, uid: &str, recurrence_id: Option<&str>) -> Result<()> {
        match recurrence_id {
            Some(rid) => self.lock().execute(
                "DELETE FROM events WHERE calendar_id = ?1 AND uid = ?2 AND recurrence_id = ?3",
                params![cal.0, uid, rid],
            )?,
            None => self.lock().execute(
                "DELETE FROM events WHERE calendar_id = ?1 AND uid = ?2",
                params![cal.0, uid],
            )?,
        };
        Ok(())
    }

    /// Delete the one row carrying this provider event id, returning how many
    /// rows went. Occurrences of a series each carry their own id
    /// (`<masterId>_20260805T130000Z` on Google), so this addresses exactly one
    /// occurrence — unlike `delete_event(uid, None)`, which takes every row
    /// sharing the uid.
    pub fn delete_event_by_provider_id(&self, cal: &CalendarId, id: &str) -> Result<usize> {
        let n = self.lock().execute(
            "DELETE FROM events WHERE calendar_id = ?1 AND json_extract(payload, '$.id') = ?2",
            params![cal.0, id],
        )?;
        Ok(n)
    }

    /// Delete every stored row for an event across ALL calendars, matched by
    /// its iCalUID (`uid`) or its provider event id (payload `id`). The same
    /// event mirrored onto a room/resource calendar shares that id, so deleting
    /// the organizer's copy must drop the room copies too — and a stale copy on
    /// a read-only room calendar can only be removed locally.
    pub fn delete_event_everywhere(&self, id_or_uid: &str) -> Result<()> {
        self.lock().execute(
            "DELETE FROM events WHERE uid = ?1 OR json_extract(payload, '$.id') = ?1",
            params![id_or_uid],
        )?;
        Ok(())
    }

    /// Remove a calendar's events whose start falls in [from_ms, to_ms). Used
    /// by the CalDAV windowed refresh (calendar-query returns the current set;
    /// clearing the window first, then re-inserting, drops vanished events).
    pub fn delete_events_in_range(&self, cal: &CalendarId, from_ms: i64, to_ms: i64) -> Result<()> {
        self.lock().execute(
            "DELETE FROM events WHERE calendar_id = ?1 AND start_ms >= ?2 AND start_ms < ?3",
            params![cal.0, from_ms, to_ms],
        )?;
        Ok(())
    }

    /// Events on the given calendars overlapping [from_ms, to_ms). Rows with no
    /// stored bounds (e.g. a recurring master) are always included so the
    /// caller can expand them.
    pub fn events_in_range(
        &self,
        calendars: &[CalendarId],
        from_ms: i64,
        to_ms: i64,
    ) -> Result<Vec<EventRecord>> {
        if calendars.is_empty() {
            return Ok(Vec::new());
        }
        let conn = self.lock();
        let placeholders = vec!["?"; calendars.len()].join(",");
        let sql = format!(
            "SELECT calendar_id, uid, recurrence_id, etag, updated_ms, start_ms, end_ms, status, payload
             FROM events
             WHERE calendar_id IN ({placeholders})
               AND (start_ms IS NULL OR (start_ms < ?{to_idx} AND (end_ms IS NULL OR end_ms > ?{from_idx})))",
            to_idx = calendars.len() + 1,
            from_idx = calendars.len() + 2,
        );
        let mut stmt = conn.prepare(&sql)?;
        let mut binds: Vec<rusqlite::types::Value> =
            calendars.iter().map(|c| c.0.clone().into()).collect();
        binds.push(to_ms.into());
        binds.push(from_ms.into());
        let rows = stmt.query_map(rusqlite::params_from_iter(binds), row_to_event)?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    /// One event row, if present. `recurrence_id: None` matches the base row
    /// (empty recurrence_id).
    pub fn get_event(
        &self,
        cal: &CalendarId,
        uid: &str,
        recurrence_id: Option<&str>,
    ) -> Result<Option<EventRecord>> {
        let conn = self.lock();
        let rec = conn
            .query_row(
                "SELECT calendar_id, uid, recurrence_id, etag, updated_ms, start_ms, end_ms, status, payload
                 FROM events WHERE calendar_id = ?1 AND uid = ?2 AND recurrence_id = ?3",
                params![cal.0, uid, recurrence_id.unwrap_or("")],
                row_to_event,
            )
            .optional()?;
        Ok(rec)
    }

    // --- sync state ------------------------------------------------------

    pub fn sync_state(&self, cal: &CalendarId) -> Result<SyncState> {
        let conn = self.lock();
        let state = conn
            .query_row(
                "SELECT sync_token, ctag, last_synced_ms, last_full_sync_ms
                 FROM sync_state WHERE calendar_id = ?1",
                params![cal.0],
                |r| {
                    Ok(SyncState {
                        sync_token: r.get(0)?,
                        ctag: r.get(1)?,
                        last_synced_ms: r.get(2)?,
                        last_full_sync_ms: r.get(3)?,
                    })
                },
            )
            .optional()?;
        Ok(state.unwrap_or_default())
    }

    pub fn put_sync_state(&self, cal: &CalendarId, state: &SyncState) -> Result<()> {
        self.lock().execute(
            "INSERT INTO sync_state (calendar_id, sync_token, ctag, last_synced_ms, last_full_sync_ms)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(calendar_id) DO UPDATE SET
               sync_token = excluded.sync_token,
               ctag = excluded.ctag,
               last_synced_ms = excluded.last_synced_ms,
               last_full_sync_ms = excluded.last_full_sync_ms",
            params![
                cal.0,
                state.sync_token,
                state.ctag,
                state.last_synced_ms,
                state.last_full_sync_ms
            ],
        )?;
        Ok(())
    }

    // --- local recurring masters ------------------------------------------

    pub fn put_local_master(&self, cal: &CalendarId, uid: &str, ics: &str) -> Result<()> {
        self.lock().execute(
            "INSERT INTO local_masters (calendar_id, uid, ics) VALUES (?1, ?2, ?3)
             ON CONFLICT(calendar_id, uid) DO UPDATE SET ics = excluded.ics",
            params![cal.0, uid, ics],
        )?;
        Ok(())
    }

    pub fn local_master(&self, cal: &CalendarId, uid: &str) -> Result<Option<String>> {
        let conn = self.lock();
        let ics = conn
            .query_row(
                "SELECT ics FROM local_masters WHERE calendar_id = ?1 AND uid = ?2",
                params![cal.0, uid],
                |r| r.get(0),
            )
            .optional()?;
        Ok(ics)
    }

    pub fn delete_local_master(&self, cal: &CalendarId, uid: &str) -> Result<()> {
        self.lock().execute(
            "DELETE FROM local_masters WHERE calendar_id = ?1 AND uid = ?2",
            params![cal.0, uid],
        )?;
        Ok(())
    }

    // --- outbox ----------------------------------------------------------

    /// Queue a local mutation. Returns the new job id.
    pub fn enqueue(&self, cal: &CalendarId, op: &OutboxOp) -> Result<i64> {
        let conn = self.lock();
        conn.execute(
            "INSERT INTO outbox (calendar_id, op) VALUES (?1, ?2)",
            params![cal.0, serde_json::to_string(op)?],
        )?;
        Ok(conn.last_insert_rowid())
    }

    /// Jobs ready to run now (retry time reached), oldest first.
    pub fn due_jobs(&self, now_ms: i64) -> Result<Vec<OutboxJob>> {
        let conn = self.lock();
        let mut stmt = conn.prepare(
            "SELECT id, calendar_id, op, attempts, last_error, next_retry_at_ms
             FROM outbox WHERE next_retry_at_ms <= ?1 ORDER BY id",
        )?;
        let rows = stmt.query_map(params![now_ms], |r| {
            let op_json: String = r.get(2)?;
            Ok((
                r.get::<_, i64>(0)?,
                CalendarId(r.get::<_, String>(1)?),
                op_json,
                r.get::<_, i64>(3)? as u32,
                r.get::<_, Option<String>>(4)?,
                r.get::<_, i64>(5)?,
            ))
        })?;
        let mut jobs = Vec::new();
        for row in rows {
            let (id, calendar_id, op_json, attempts, last_error, next_retry_at_ms) = row?;
            jobs.push(OutboxJob {
                id,
                calendar_id,
                op: serde_json::from_str(&op_json)?,
                attempts,
                last_error,
                next_retry_at_ms,
            });
        }
        Ok(jobs)
    }

    pub fn remove_job(&self, id: i64) -> Result<()> {
        self.lock()
            .execute("DELETE FROM outbox WHERE id = ?1", params![id])?;
        Ok(())
    }

    /// Record a failed attempt and schedule the next retry. The job stays in the
    /// outbox, quarantined, so it never blocks other jobs or calendars.
    pub fn record_job_failure(&self, id: i64, error: &str, next_retry_at_ms: i64) -> Result<()> {
        self.lock().execute(
            "UPDATE outbox SET attempts = attempts + 1, last_error = ?2, next_retry_at_ms = ?3
             WHERE id = ?1",
            params![id, error, next_retry_at_ms],
        )?;
        Ok(())
    }
}

fn row_to_event(r: &rusqlite::Row<'_>) -> rusqlite::Result<EventRecord> {
    let payload: String = r.get(8)?;
    Ok(EventRecord {
        calendar_id: CalendarId(r.get(0)?),
        uid: r.get(1)?,
        recurrence_id: {
            let rid: String = r.get(2)?;
            if rid.is_empty() {
                None
            } else {
                Some(rid)
            }
        },
        etag: r.get(3)?,
        updated_ms: r.get(4)?,
        start_ms: r.get(5)?,
        end_ms: r.get(6)?,
        status: status_from_str(&r.get::<_, String>(7)?),
        payload: serde_json::from_str(&payload).unwrap_or(serde_json::Value::Null),
    })
}

fn provider_str(p: Provider) -> &'static str {
    match p {
        Provider::Google => "google",
        Provider::ICloud => "icloud",
        Provider::Outlook => "outlook",
        Provider::Local => "local",
    }
}
fn provider_from_str(s: &str) -> Provider {
    match s {
        "icloud" => Provider::ICloud,
        "outlook" => Provider::Outlook,
        "local" => Provider::Local,
        _ => Provider::Google,
    }
}
fn status_str(s: EventStatus) -> &'static str {
    match s {
        EventStatus::Confirmed => "confirmed",
        EventStatus::Tentative => "tentative",
        EventStatus::Cancelled => "cancelled",
    }
}
fn status_from_str(s: &str) -> EventStatus {
    match s {
        "tentative" => EventStatus::Tentative,
        "cancelled" => EventStatus::Cancelled,
        _ => EventStatus::Confirmed,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::model::ResponseStatus;

    fn acct() -> Account {
        Account {
            id: AccountId("google:me@example.com".into()),
            provider: Provider::Google,
            email: "me@example.com".into(),
            display_name: "Me".into(),
            enabled: true,
        }
    }
    fn cal(acc: &Account) -> Calendar {
        Calendar {
            id: CalendarId("google:me@example.com::primary".into()),
            account_id: acc.id.clone(),
            remote_id: "primary".into(),
            name: "Personal".into(),
            color: Some("#d33a30".into()),
            read_only: false,
            is_owner: true,
            is_primary: true,
            teams_provider: None,
            selected: true,
            default_reminders: vec![],
        }
    }

    #[test]
    fn accounts_calendars_roundtrip() {
        let s = Store::open_in_memory().unwrap();
        let a = acct();
        s.upsert_account(&a, 1).unwrap();
        s.upsert_calendar(&cal(&a)).unwrap();
        assert_eq!(s.accounts().unwrap().len(), 1);
        assert_eq!(s.calendars().unwrap().len(), 1);
        // Cascade: removing the account clears its calendars.
        s.remove_account(&a.id).unwrap();
        assert!(s.accounts().unwrap().is_empty());
        assert!(s.calendars().unwrap().is_empty());
    }

    #[test]
    fn events_range_query() {
        let s = Store::open_in_memory().unwrap();
        let a = acct();
        s.upsert_account(&a, 1).unwrap();
        let c = cal(&a);
        s.upsert_calendar(&c).unwrap();
        let ev = EventRecord {
            calendar_id: c.id.clone(),
            uid: "e1".into(),
            recurrence_id: None,
            etag: Some("v1".into()),
            updated_ms: Some(100),
            start_ms: Some(1_000),
            end_ms: Some(2_000),
            status: EventStatus::Confirmed,
            payload: serde_json::json!({ "summary": "Lunch" }),
        };
        s.upsert_event(&ev).unwrap();
        assert_eq!(s.events_in_range(&[c.id.clone()], 1_500, 3_000).unwrap().len(), 1);
        assert!(s.events_in_range(&[c.id.clone()], 3_000, 4_000).unwrap().is_empty());
    }

    #[test]
    fn outbox_isolates_and_backs_off() {
        let s = Store::open_in_memory().unwrap();
        let a = acct();
        s.upsert_account(&a, 1).unwrap();
        let c = cal(&a);
        s.upsert_calendar(&c).unwrap();
        let id = s
            .enqueue(
                &c.id,
                &OutboxOp::Respond {
                    uid: "e1".into(),
                    recurrence_id: None,
                    status: ResponseStatus::Accepted,
                },
            )
            .unwrap();
        assert_eq!(s.due_jobs(0).unwrap().len(), 1);
        // A failure keeps the job but pushes its retry into the future.
        s.record_job_failure(id, "boom", 10_000).unwrap();
        assert!(s.due_jobs(0).unwrap().is_empty());
        assert_eq!(s.due_jobs(10_000).unwrap().len(), 1);
        s.remove_job(id).unwrap();
        assert!(s.due_jobs(10_000).unwrap().is_empty());
    }
}
