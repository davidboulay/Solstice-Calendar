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

/// Scopes for a calendar account, kept to least privilege — exactly what the
/// engine calls and nothing more:
/// - `calendar.events`: events list/CRUD + attendee RSVP (the app's core).
/// - `calendar.calendarlist.readonly`: read the calendar list (names, colours,
///   access role, default reminders). The app never creates, shares or deletes
///   a calendar, so no write scope on calendars themselves.
/// - `userinfo.email`: the account's own address, for labelling it and for
///   matching the "me" attendee when responding to invitations.
/// - `calendar.events.freebusy`: read other people's availability when picking a
///   time ("See the availability on Google calendars you have access to" — the
///   query, not the access; someone who doesn't share free/busy with you still
///   comes back empty). The narrowest of the four scopes `freeBusy.query`
///   accepts, and non-sensitive, so it needs no verification review.
/// - `meetings.space.settings`: read a meeting's Gemini note-taking, recording
///   and transcription settings from the Meet space (the Calendar API carries
///   nothing about them). This is the Meet scope on the verified consent
///   screen, and Google classes it as non-sensitive; `meetings.space.readonly`
///   would be narrower but is sensitive and was never verified, so asking for
///   it showed new users the unverified-app warning. We only read with it:
///   writes are refused anyway — a Meet link minted by Google Calendar belongs
///   to Calendar, and `spaces.patch` answers a third-party app with 403
///   "Permission denied on resource Space" even for the organizer. Accounts
///   that consented to `meetings.space.readonly` keep reading fine.
/// - the two contacts scopes: guest autocomplete, so one account consent also
///   powers it (the standalone `google_meet::SCOPE` connection remains only as
///   a legacy fallback).
///
/// This set must stay identical to the scope list configured on the OAuth
/// consent screen — Google's verification checks that they match exactly.
/// Accounts consented under the older, broader `calendar` scope keep working
/// until they are reconnected.
pub const ENGINE_SCOPE: &str = "https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.events.freebusy https://www.googleapis.com/auth/calendar.calendarlist.readonly https://www.googleapis.com/auth/meetings.space.settings https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/contacts.readonly https://www.googleapis.com/auth/contacts.other.readonly";
