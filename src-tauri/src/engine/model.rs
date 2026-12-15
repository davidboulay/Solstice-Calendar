//! Domain model for the native sync engine.
//!
//! Provider-agnostic types shared by the Google and iCloud backends and the
//! local store. Kept deliberately small and serde-friendly; provider-specific
//! wire formats live in their own modules and map into these.

use serde::{Deserialize, Serialize};

/// A connected calendar account. There may be several per provider (e.g. a
/// personal and a work Google account) — the single-token limitation of the old
/// path is gone; every account carries its own credentials.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Account {
    pub id: AccountId,
    pub provider: Provider,
    /// The account's primary address (Google account email / iCloud Apple ID).
    /// Also the identity we match against attendee lists when responding to
    /// invitations, so RSVP always targets the right account.
    pub email: String,
    pub display_name: String,
    /// A disabled account keeps its credentials but stops syncing and its
    /// calendars are hidden app-wide until re-enabled.
    #[serde(default = "default_true")]
    pub enabled: bool,
}

fn default_true() -> bool {
    true
}

/// Stable, opaque account identifier (uuid string). Newtype so it can't be
/// confused with a calendar id or a raw email.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct AccountId(pub String);

/// The supported backends. Generic CalDAV is intentionally dropped in the
/// modernized engine. `Local` calendars live only in the store — no remote,
/// no sync.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Provider {
    Google,
    ICloud,
    /// Microsoft (Outlook.com / Microsoft 365) via Microsoft Graph.
    Outlook,
    Local,
}

/// A calendar within an account.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Calendar {
    pub id: CalendarId,
    pub account_id: AccountId,
    /// Provider-native id: Google calendarId, or the iCloud collection URL.
    pub remote_id: String,
    pub name: String,
    /// Hex color if the provider supplies one.
    pub color: Option<String>,
    pub read_only: bool,
    /// The user's own calendar, rather than one shared with them. Google's
    /// accessRole distinguishes these ("owner" vs "writer"/"reader"), and
    /// read_only can't: a calendar shared with write access is writable but
    /// still isn't yours. iCloud and local calendars are always the user's own.
    pub is_owner: bool,
    /// The account's main calendar — Google's `primary`, Graph's
    /// `isDefaultCalendar`. Distinct from `is_owner`: a team calendar you created
    /// and share with others is owned by you and still isn't the one your own
    /// invitations land on. CalDAV has no such flag, so iCloud calendars all read
    /// as primary rather than guessing.
    pub is_primary: bool,
    /// Outlook only: the `onlineMeetingProvider` to ask Graph for when the user
    /// wants a Teams link here, or None when this calendar can't have one.
    /// See `ms::api::teams_provider`. Always None for other providers.
    pub teams_provider: Option<String>,
    /// Whether the user has this calendar shown/enabled.
    pub selected: bool,
    /// Minutes-before-start the provider applies when an event uses its default
    /// reminders (Google `calendarList.defaultReminders`). Empty for iCloud
    /// (VALARMs are always explicit on the event).
    pub default_reminders: Vec<i32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct CalendarId(pub String);

/// Per-calendar incremental-sync cursor. Google uses `sync_token`; iCloud uses
/// `sync_token` (RFC 6578) plus `ctag` as a cheap "did anything change?" gate.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct SyncState {
    pub sync_token: Option<String>,
    pub ctag: Option<String>,
    /// Unix millis of the last successful sync.
    pub last_synced_ms: Option<i64>,
    /// Unix millis of the last successful FULL (windowed) walk. Google syncs are
    /// incremental after the baseline; a periodic full pass re-slides the window
    /// and prunes rows the provider no longer returns (deleted/split series).
    pub last_full_sync_ms: Option<i64>,
}

/// A stored event. `payload` holds the normalized event as JSON (the same shape
/// the RPC layer already serves) so the store stays schema-stable while the
/// event model evolves; the columns beside it are what we query/sync on.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EventRecord {
    pub calendar_id: CalendarId,
    /// iCalendar UID (stable across providers).
    pub uid: String,
    /// RFC5545 RECURRENCE-ID for a single overridden instance; None for the
    /// master or a non-recurring event.
    pub recurrence_id: Option<String>,
    /// Provider etag for conditional writes (If-Match) and change detection.
    pub etag: Option<String>,
    pub updated_ms: Option<i64>,
    /// Occurrence bounds (UTC unix millis) used for range queries. For a
    /// recurring master this is the first occurrence / DTSTART; expansion into
    /// individual instances happens above the store.
    pub start_ms: Option<i64>,
    pub end_ms: Option<i64>,
    pub status: EventStatus,
    pub payload: serde_json::Value,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum EventStatus {
    Confirmed,
    Tentative,
    Cancelled,
}

/// A pending local mutation. Each is applied and retried independently, so one
/// un-pushable change (a rejected RSVP, a transient network error) is
/// quarantined instead of wedging the whole calendar.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OutboxJob {
    pub id: i64,
    pub calendar_id: CalendarId,
    pub op: OutboxOp,
    pub attempts: u32,
    pub last_error: Option<String>,
    /// Unix millis before which we won't retry (exponential backoff).
    pub next_retry_at_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum OutboxOp {
    Create { payload: serde_json::Value },
    Update { uid: String, payload: serde_json::Value },
    Delete { uid: String },
    /// RSVP is its own op so it can never be mistaken for a full-event edit —
    /// the historical cause of "shared properties can only be changed by the
    /// organizer" rejections and stuck syncs.
    Respond {
        uid: String,
        recurrence_id: Option<String>,
        status: ResponseStatus,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ResponseStatus {
    Accepted,
    Declined,
    Tentative,
    NeedsAction,
}
