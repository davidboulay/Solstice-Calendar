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
/// calendarList, events list/CRUD, and attendee RSVP), plus the contacts
/// scopes so the same consent also powers contact autocomplete — connecting
/// an account is the only Google sign-in the app needs (the standalone
/// `google_meet::SCOPE` connection remains only as a legacy fallback).
/// Accounts consented before the contacts scopes were added keep working for
/// calendar/Meet but can't serve contact search until reconnected.
pub const ENGINE_SCOPE: &str = "https://www.googleapis.com/auth/calendar https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/contacts.readonly https://www.googleapis.com/auth/contacts.other.readonly";
