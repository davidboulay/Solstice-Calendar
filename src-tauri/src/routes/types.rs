//! Shared RPC wire types: the event/calendar vocabulary the frontend consumes.
//! Provider-agnostic — the engine maps its records into these.

use serde::{Deserialize, Serialize};
use specta::Type;

/// JSCalendar/RFC 8984-shaped event time. Lossless: zoned events keep their
/// IANA zone identity, all-day stays date-only, UTC and floating round-trip
/// faithfully.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum RpcEventTime {
    /// All-day event. ISO date "YYYY-MM-DD".
    Date { date: String },
    /// Genuine UTC instant. ISO 8601 with Z suffix.
    DatetimeUtc { instant: String },
    /// Floating local time (no zone). ISO 8601 wall-clock without offset.
    DatetimeFloating { wallclock: String },
    /// Wall-clock + IANA zone — the canonical shape for authored timed events.
    DatetimeZoned { wallclock: String, tzid: String },
}

#[derive(Clone, Serialize, Deserialize, Type)]
pub struct RpcRecurrence {
    pub rrule: String,
    pub exdates: Vec<RpcEventTime>,
}

#[derive(Clone, Serialize, Deserialize, Type)]
pub enum TimeFormat {
    #[serde(rename = "24h")]
    H24,
    #[serde(rename = "12h")]
    H12,
}

#[derive(Clone, Serialize, Deserialize, Type)]
pub enum ResponseStatus {
    #[serde(rename = "accepted")]
    Accepted,
    #[serde(rename = "declined")]
    Declined,
    #[serde(rename = "tentative")]
    Tentative,
    #[serde(rename = "needs-action")]
    NeedsAction,
}

#[derive(Clone, Serialize, Deserialize, Type)]
pub struct EventAttendee {
    pub name: Option<String>,
    pub email: String,
    pub response_status: Option<ResponseStatus>,
}

#[derive(Serialize, Deserialize, Type)]
pub struct CalendarEvent {
    pub id: String,
    pub recurring_event_id: Option<String>,
    pub summary: String,
    pub description: Option<String>,
    pub location: Option<String>,
    pub start: RpcEventTime,
    pub end: RpcEventTime,
    pub status: String,
    pub recurrence: Option<RpcRecurrence>,
    pub master_recurrence: Option<RpcRecurrence>,
    pub reminders: Vec<i32>,
    pub organizer: Option<EventAttendee>,
    pub attendees: Vec<EventAttendee>,
    pub conference_url: Option<String>,
    /// Google's `guestsCanModify`: an attendee may edit the event itself, and
    /// the change reaches everyone. Absent (or non-Google) reads as false, which
    /// is Google's own default.
    pub guests_can_modify: bool,
    /// Google's `guestsCanInviteOthers`, whose default is *true* — so refusing
    /// to let an attendee add a guest was us being wrong, not Google.
    pub guests_can_invite_others: bool,
    pub calendar_slug: String,
    pub color: Option<String>,
    /// RFC 3339 timestamp of the event's last modification (DTSTAMP/LAST-MODIFIED).
    /// Used by the frontend to cheaply detect content changes for reload dedup.
    pub updated: Option<String>,
}

#[derive(Serialize, Deserialize, Type)]
pub struct GoogleMeetStatus {
    /// Always true: the public client id + OAuth proxy are baked in.
    pub configured: bool,
    /// A refresh token is stored (user has consented).
    pub connected: bool,
    /// Per-feature toggles (only meaningful when connected).
    pub meet_enabled: bool,
    pub contacts_enabled: bool,
}

/// A Google contact returned for invitee autocomplete.
#[derive(Clone, Serialize, Deserialize, Type)]
pub struct GoogleContact {
    pub name: Option<String>,
    pub email: String,
}

/// Input for creating an event
#[derive(Clone, Serialize, Deserialize, Type)]
pub struct CreateEventInput {
    pub calendar_slug: String,
    pub summary: String,
    pub description: Option<String>,
    pub location: Option<String>,
    pub start: RpcEventTime,
    pub end: RpcEventTime,
    pub recurrence: Option<RpcRecurrence>,
    pub reminders: Vec<i32>,
    pub attendees: Vec<EventAttendee>,
    /// Conference/video-call URL to persist on the event.
    #[serde(default)]
    pub conference_url: Option<String>,
    /// Auto-create a Google Meet link on the provider (Google only). The engine
    /// adds a conferenceData.createRequest and reads back the minted link.
    #[serde(default)]
    pub create_google_meet: bool,
    /// Auto-provision a Microsoft Teams meeting (Outlook only). The engine
    /// sets isOnlineMeeting and reads back the join URL.
    #[serde(default)]
    pub create_teams_meeting: bool,
}

/// Input for updating an event
#[derive(Clone, Serialize, Deserialize, Type)]
pub struct UpdateEventInput {
    pub id: String,
    pub calendar_slug: String,
    /// If set and different from calendar_slug, moves the event to this calendar
    pub new_calendar_slug: Option<String>,
    pub summary: String,
    pub description: Option<String>,
    pub location: Option<String>,
    pub start: RpcEventTime,
    pub end: RpcEventTime,
    pub recurrence: Option<RpcRecurrence>,
    /// Turn a repeating series into a single event.
    ///
    /// Not inferable from `recurrence: None`: the same update path edits a
    /// single occurrence of a series, where the occurrence legitimately carries
    /// no rule of its own and sending `recurrence: null` would flatten the
    /// whole series behind the user's back. So the intent is explicit.
    #[serde(default)]
    pub clear_recurrence: bool,
    /// The user removed a pasted conference link (as opposed to this event
    /// simply never having had one).
    ///
    /// Only then is `extendedProperties.private.conference` written back as "".
    /// Doing it on every save would mean patching that map on almost every
    /// event, and Google doesn't document whether a patch merges the map or
    /// replaces it — so it could quietly drop private properties other apps
    /// (Zoom, Asana, Calendly add-ons) keep on the same event.
    #[serde(default)]
    pub clear_conference: bool,
    pub reminders: Vec<i32>,
    pub attendees: Vec<EventAttendee>,
    /// Conference/video-call URL to persist on the event.
    #[serde(default)]
    pub conference_url: Option<String>,
    /// Auto-create a Google Meet link on save (Google only), for adding a Meet
    /// to an existing event. The engine reads back the minted link.
    #[serde(default)]
    pub create_google_meet: bool,
    /// Auto-provision a Microsoft Teams meeting on save (Outlook only).
    #[serde(default)]
    pub create_teams_meeting: bool,
}

/// Input for splitting a recurring series at a given instance ("this and
/// future events").
///
/// Truncates the master's RRULE to end before `split_start`, then creates a new
/// master starting at `split_start` (carrying the original master's other fields)
/// with `new_recurrence`.
#[derive(Clone, Serialize, Deserialize, Type)]
pub struct SplitRecurringSeriesInput {
    pub calendar_slug: String,
    /// UID of the master event to split.
    pub master_uid: String,
    /// Start time of the instance from which the new series begins.
    pub split_start: RpcEventTime,
    /// End time of the new master (matches the duration the instance had).
    pub split_end: RpcEventTime,
    /// Recurrence rule for the new series. None means a single non-recurring event.
    pub new_recurrence: Option<RpcRecurrence>,
}

