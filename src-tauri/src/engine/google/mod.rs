//! Google Calendar API v3 client for the sync engine.
//!
//! OAuth (PKCE loopback + n8n proxy exchange) and attendee-only RSVP are reused
//! from the crate-level `google_meet` module; this module adds the calendar
//! listing and *incremental* event sync (syncToken, tombstones, 410 handling)
//! the engine needs. Per-account: every call takes an access token minted from
//! that specific account's refresh token, so multi-account is correct by
//! construction.

pub mod api;
pub mod oauth;

/// Scope for a full calendar account: read/write calendars + events (covers
/// calendarList, events list/CRUD, and attendee RSVP). Broader than the
/// Meet-only `google_meet::SCOPE`, which can't list calendars.
pub const ENGINE_SCOPE: &str =
    "https://www.googleapis.com/auth/calendar https://www.googleapis.com/auth/userinfo.email";
