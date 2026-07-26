//! Sync reconciliation: fold fetched changes into the local store.
//!
//! The network-driven orchestrator (mint token → page through the provider →
//! reconcile → advance the cursor → drain the outbox) is layered on top; the
//! core reconcile step lives here as a small, pure-over-the-store function so
//! it's testable without a network and shared by both providers.

use anyhow::Result;

use super::model::{CalendarId, EventRecord, EventStatus, SyncState};
use super::store::Store;

#[derive(Debug, Default, PartialEq, Eq)]
pub struct ReconcileStats {
    pub upserted: usize,
    pub deleted: usize,
}

/// Apply a batch of fetched event records to the store: cancellations become
/// deletes (tombstones from an incremental sync), everything else is upserted.
/// Provider-agnostic — Google and CalDAV both map their wire format into
/// `EventRecord` first, then hand the batch here.
pub fn reconcile_events(store: &Store, events: &[EventRecord]) -> Result<ReconcileStats> {
    let mut stats = ReconcileStats::default();
    for e in events {
        if e.status == EventStatus::Cancelled {
            store.delete_event(&e.calendar_id, &e.uid, e.recurrence_id.as_deref())?;
            stats.deleted += 1;
        } else {
            store.upsert_event(e)?;
            stats.upserted += 1;
        }
    }
    Ok(stats)
}

/// Persist a new incremental cursor after a completed sync walk. Only overwrites
/// fields the provider actually returned, so a page that carried no new token
/// (e.g. mid-walk) doesn't clobber the existing one.
pub fn advance_cursor(
    store: &Store,
    cal: &CalendarId,
    sync_token: Option<String>,
    ctag: Option<String>,
    now_ms: i64,
) -> Result<()> {
    let mut state = store.sync_state(cal)?;
    if sync_token.is_some() {
        state.sync_token = sync_token;
    }
    if ctag.is_some() {
        state.ctag = ctag;
    }
    state.last_synced_ms = Some(now_ms);
    store.put_sync_state(cal, &state)?;
    Ok(())
}

/// Google returns HTTP 410 when a stored `syncToken` has expired. The caller
/// clears the cursor and re-runs a full windowed sync. Exposed as a helper so
/// the policy lives with the rest of the sync logic.
pub fn clear_cursor_for_full_resync(store: &Store, cal: &CalendarId) -> Result<()> {
    store.put_sync_state(cal, &SyncState::default())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::model::{Account, AccountId, Calendar, Provider};

    fn setup() -> (Store, CalendarId) {
        let s = Store::open_in_memory().unwrap();
        let acc = Account {
            id: AccountId("google:me".into()),
            provider: Provider::Google,
            email: "me@example.com".into(),
            display_name: "Me".into(),
            enabled: true,
        };
        s.upsert_account(&acc, 0).unwrap();
        let cal = Calendar {
            id: CalendarId("google:me::primary".into()),
            account_id: acc.id.clone(),
            remote_id: "primary".into(),
            name: "Personal".into(),
            color: None,
            read_only: false,
            selected: true,
            default_reminders: vec![],
        };
        s.upsert_calendar(&cal).unwrap();
        (s, cal.id)
    }

    fn ev(cal: &CalendarId, uid: &str, status: EventStatus) -> EventRecord {
        EventRecord {
            calendar_id: cal.clone(),
            uid: uid.into(),
            recurrence_id: None,
            etag: None,
            updated_ms: Some(1),
            start_ms: Some(1_000),
            end_ms: Some(2_000),
            status,
            payload: serde_json::json!({ "summary": uid }),
        }
    }

    #[test]
    fn upserts_then_tombstone_deletes() {
        let (s, cal) = setup();
        let stats = reconcile_events(
            &s,
            &[
                ev(&cal, "a", EventStatus::Confirmed),
                ev(&cal, "b", EventStatus::Confirmed),
            ],
        )
        .unwrap();
        assert_eq!(stats, ReconcileStats { upserted: 2, deleted: 0 });
        assert_eq!(s.events_in_range(&[cal.clone()], 0, 10_000).unwrap().len(), 2);

        // An incremental page later cancels one → it's removed.
        let stats = reconcile_events(&s, &[ev(&cal, "a", EventStatus::Cancelled)]).unwrap();
        assert_eq!(stats, ReconcileStats { upserted: 0, deleted: 1 });
        let left = s.events_in_range(&[cal.clone()], 0, 10_000).unwrap();
        assert_eq!(left.len(), 1);
        assert_eq!(left[0].uid, "b");
    }

    #[test]
    fn advance_cursor_only_overwrites_present_fields() {
        let (s, cal) = setup();
        advance_cursor(&s, &cal, Some("tok1".into()), None, 100).unwrap();
        // A later mid-walk page with no token must not wipe the stored one.
        advance_cursor(&s, &cal, None, Some("ctag9".into()), 200).unwrap();
        let st = s.sync_state(&cal).unwrap();
        assert_eq!(st.sync_token.as_deref(), Some("tok1"));
        assert_eq!(st.ctag.as_deref(), Some("ctag9"));
        assert_eq!(st.last_synced_ms, Some(200));

        clear_cursor_for_full_resync(&s, &cal).unwrap();
        assert!(s.sync_state(&cal).unwrap().sync_token.is_none());
    }
}
