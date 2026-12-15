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
            match (e.recurrence_id.as_deref(), occurrence_id(e)) {
                // Normal case: the tombstone names its occurrence.
                (Some(rid), _) => store.delete_event(&e.calendar_id, &e.uid, Some(rid))?,
                // An occurrence tombstone with no recurrence-id. Google sends
                // these when a series is flattened or shortened: the instance is
                // identified by its own event id and `originalStartTime` is
                // absent, so there is no key to match a row on. Falling through
                // to the uid-wide delete below wiped every row of the event —
                // including the single event a flatten had just left behind.
                (None, Some(id)) => {
                    store.delete_event_by_provider_id(&e.calendar_id, id)?;
                }
                // The whole event (or whole series) is cancelled: every row goes.
                (None, None) => store.delete_event(&e.calendar_id, &e.uid, None)?,
            }
            stats.deleted += 1;
        } else {
            store.upsert_event(e)?;
            stats.upserted += 1;
        }
    }
    Ok(stats)
}

/// The provider event id of a record that describes ONE occurrence of a series,
/// or None when it describes a whole event.
///
/// Two independent signals, either of which is enough: the payload's
/// `recurring_event_id` (the semantic one — this row belongs to a series), and
/// the shape of the id itself, which for a Google occurrence is the master id
/// suffixed with the instance stamp (`_20260805T130000Z`, or `_20260805` for an
/// all-day one).
fn occurrence_id(e: &EventRecord) -> Option<&str> {
    let id = e.payload.get("id").and_then(|v| v.as_str())?;
    let is_series_member = e
        .payload
        .get("recurring_event_id")
        .is_some_and(|v| v.is_string());
    if is_series_member || has_instance_suffix(id) {
        Some(id)
    } else {
        None
    }
}

/// `…_20260805T130000Z` or `…_20260805` — Google's instance-id suffix.
fn has_instance_suffix(id: &str) -> bool {
    let Some((base, stamp)) = id.rsplit_once('_') else {
        return false;
    };
    if base.is_empty() {
        return false;
    }
    let b = stamp.as_bytes();
    let date = b.len() >= 8 && b[..8].iter().all(u8::is_ascii_digit);
    match b.len() {
        8 => date,
        16 => date && b[8] == b'T' && b[9..15].iter().all(u8::is_ascii_digit) && b[15] == b'Z',
        _ => false,
    }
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
            is_owner: true,
            is_primary: true,
            teams_provider: None,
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
        assert_eq!(s.events_in_range(std::slice::from_ref(&cal), 0, 10_000).unwrap().len(), 2);

        // An incremental page later cancels one → it's removed.
        let stats = reconcile_events(&s, &[ev(&cal, "a", EventStatus::Cancelled)]).unwrap();
        assert_eq!(stats, ReconcileStats { upserted: 0, deleted: 1 });
        let left = s.events_in_range(std::slice::from_ref(&cal), 0, 10_000).unwrap();
        assert_eq!(left.len(), 1);
        assert_eq!(left[0].uid, "b");
    }

    /// Rebuilt from a real log: flattening a 5-occurrence series produced one
    /// confirmed single event plus five cancelled occurrences, every one of them
    /// WITHOUT an originalStartTime — so every one mapped to rid=None. Each
    /// tombstone then deleted the whole uid, taking the survivor with it, and
    /// the event vanished from the app while living on happily at Google.
    #[test]
    fn flattened_series_keeps_the_surviving_event() {
        let (s, cal) = setup();
        let uid = "series@google.com";

        // The series as it was synced: five occurrences, each with its own id.
        let stamps = [
            "20260805T130000Z",
            "20260812T130000Z",
            "20260819T130000Z",
            "20260826T130000Z",
            "20260902T130000Z",
        ];
        let occurrences: Vec<EventRecord> = stamps
            .iter()
            .enumerate()
            .map(|(i, st)| {
                let mut e = ev(&cal, uid, EventStatus::Confirmed);
                e.recurrence_id = Some(format!("2026-0{}-05T15:00:00+02:00", i + 8));
                e.start_ms = Some(1_000 + i as i64);
                e.payload = serde_json::json!({
                    "id": format!("master_{st}"),
                    "recurring_event_id": "master",
                });
                e
            })
            .collect();
        reconcile_events(&s, &occurrences).unwrap();
        assert_eq!(s.events_in_range(std::slice::from_ref(&cal), 0, 10_000).unwrap().len(), 5);

        // The flatten writes the survivor: no recurrence-id, plain master id.
        let mut survivor = ev(&cal, uid, EventStatus::Confirmed);
        survivor.payload = serde_json::json!({ "id": "master" });
        s.upsert_event(&survivor).unwrap();

        // …then the delta arrives: five cancellations, all rid=None.
        let tombstones: Vec<EventRecord> = stamps
            .iter()
            .map(|st| {
                let mut e = ev(&cal, uid, EventStatus::Cancelled);
                e.payload = serde_json::json!({
                    "id": format!("master_{st}"),
                    "recurring_event_id": "master",
                });
                e
            })
            .collect();
        reconcile_events(&s, &tombstones).unwrap();

        let left = s.events_in_range(std::slice::from_ref(&cal), 0, 10_000).unwrap();
        assert_eq!(left.len(), 1, "the flattened event must survive its own tombstones");
        assert_eq!(left[0].payload["id"], "master");
    }

    /// Cancelling a whole series still removes all of it: the tombstone names
    /// the event itself, not an occurrence, so the uid-wide delete is right.
    #[test]
    fn cancelling_a_whole_series_removes_every_occurrence() {
        let (s, cal) = setup();
        let uid = "series@google.com";
        for (i, st) in ["20260805T130000Z", "20260812T130000Z"].iter().enumerate() {
            let mut e = ev(&cal, uid, EventStatus::Confirmed);
            e.recurrence_id = Some(format!("2026-08-{:02}T15:00:00+02:00", 5 + i * 7));
            e.start_ms = Some(1_000 + i as i64);
            e.payload = serde_json::json!({ "id": format!("master_{st}") });
            s.upsert_event(&e).unwrap();
        }
        let mut dead = ev(&cal, uid, EventStatus::Cancelled);
        dead.payload = serde_json::json!({ "id": "master" }); // no instance suffix
        reconcile_events(&s, &[dead]).unwrap();
        assert!(s.events_in_range(std::slice::from_ref(&cal), 0, 10_000).unwrap().is_empty());
    }

    #[test]
    fn instance_suffix_recognition() {
        assert!(has_instance_suffix("abc_20260805T130000Z"));
        assert!(has_instance_suffix("abc_20260805")); // all-day occurrence
        assert!(!has_instance_suffix("abc"));
        assert!(!has_instance_suffix("abc_def"));
        assert!(!has_instance_suffix("_20260805"));
        assert!(!has_instance_suffix("abc_2026080")); // too short
        assert!(!has_instance_suffix("abc_20260805T1300Z")); // wrong length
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
