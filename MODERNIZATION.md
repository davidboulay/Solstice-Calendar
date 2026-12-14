# Solstice sync-engine modernization (historical)

> **Done.** This was the plan for replacing `caldir-core` with the native engine
> in `src-tauri/src/engine/`. The cutover shipped: `routes/caldir` and the
> `caldir-core` dependency are gone, and Microsoft Outlook (Graph) was added
> beside Google and iCloud. Kept for the reasoning behind the design. The
> outbox table described below exists in the store but is not drained yet,
> and Phase 4 (push via Google `watch`) has not started.

Replacing the `caldir-core` subprocess/pull engine with a native, incremental,
per-account engine for **Google** (Calendar API) and **Apple iCloud** (CalDAV).
Goal: Fantastical-class smoothness — fast incremental sync, reliable invitation
handling, and per-account correctness — on Linux/COSMIC.

## Why (what's wrong today)

- **Pull-only, non-incremental.** `caldir` re-lists the full ±1-year window per
  calendar on every poll; no sync tokens. Freshness is bounded and each check is
  expensive.
- **Writes wedge.** `apply_outgoing_diff` stops on the first un-pushable change,
  so one bad item (e.g. an RSVP on an event you don't organize) blocks the whole
  calendar and retries forever.
- **Invitations are broken for multi-account.** RSVP is bypassed to the Google
  API using a _single_ global token (`google_meet_refresh_token`), so accepting
  only ever works on one Google account; iCloud invites fall to a local update
  that bumps `SEQUENCE` and is rejected because you're not the organizer.
- **No per-account OAuth.** Everything Google shares one credential.

## Target architecture

The React UI talks to the backend over a stable taurpc surface, so this is a
**backend engine swap**, not a UI rewrite. New engine lives under
`src-tauri/src/engine/` and is built **alongside** `caldir` until proven, then
cut over. Calendar data is never destroyed in the process.

```
src-tauri/src/engine/
  mod.rs         facade the RPC layer calls (list/create/update/delete/rsvp/sync)
  model.rs       domain types: Account, Provider, Calendar, EventRecord, SyncState
  store/         local persistence (SQLite) — accounts, calendars, events,
                 per-calendar sync state, and a write OUTBOX
  google/        Google Calendar API v3 client
    oauth.rs     per-account OAuth (confidential exchange stays on the n8n proxy)
    api.rs       calendarList, events.list(syncToken), insert/patch/delete, RSVP
  caldav/        iCloud CalDAV client
    discovery.rs principal → calendar-home → calendars (PROPFIND)
    sync.rs      sync-collection REPORT (RFC 6578) + CTag fast-path
    write.rs     PUT/DELETE + iTIP scheduling (PARTSTAT) for invitations
  sync.rs        incremental poll orchestrator (per account, per calendar)
```

### Data model (SQLite)

- `accounts(id, provider, email, display_name, created_at)` — **one row per
  connected account**; multiple Google + multiple iCloud supported.
- `calendars(id, account_id, remote_id, name, color, read_only, selected)`
- `events(id, calendar_id, uid, recurrence_id, etag, updated, status, payload…)`
- `sync_state(calendar_id, sync_token, ctag, last_synced)` — enables incremental
  sync: Google `syncToken`, iCloud `sync-token`/`ctag`.
- `outbox(id, calendar_id, op, payload, attempts, last_error, next_retry_at)` —
  **the fix for wedging**: every local mutation is an isolated, retryable job.
  A failing item is quarantined and surfaced; it never blocks other changes or
  other calendars.

### Credentials & security

- Google confidential `client_secret` **stays only on the n8n proxy** — never in
  the binary or store (unchanged from today).
- **Per-account** Google refresh tokens and iCloud app-specific passwords are
  stored locally in the OS keyring (`keyring` crate) where available, falling
  back to the app config dir. Redacted in all logs.

## Freshness (chosen: fast incremental polling first)

- **Google:** `events.list` with the stored `syncToken` returns only deltas
  (tiny). Poll every ~30–60s → near-real-time, no infra, works behind NAT.
- **iCloud:** `PROPFIND` the calendar `CTag`; only if it changed, run a
  `sync-collection` REPORT with the stored `sync-token` for the delta.
- **True push (Phase 4, later):** Google `watch` → n8n webhook → app via a
  persistent channel. iCloud has no third-party push, so it stays fast-poll.

## Invitations (first-class)

- **Google:** patch the _attendee's_ `responseStatus` on the correct account's
  event (resolve the event on the account that actually holds the invite). No
  `SEQUENCE` bump, no full-event push.
- **iCloud:** iTIP scheduling — set `PARTSTAT`, `PUT` the VEVENT; iCloud emits
  the reply. Uses the scheduling inbox/outbox where the server advertises it.

## Phases

1. **Foundation + Google** — engine skeleton, SQLite store, per-account OAuth,
   Google API client (incremental list + CRUD + RSVP), poll loop. _(done)_
2. **iCloud CalDAV** — discovery, sync-collection/CTag, PUT/DELETE, iTIP RSVP.
3. **Cutover** — wire the taurpc routes to the engine behind a switch, migrate
   connected accounts (re-auth), verify, then remove `routes/caldir` + the
   `caldir-core` dependency.
4. **Push + polish** — Google `watch` relay, richer notifications, conflict
   handling, offline queue UX.

Work happens on the `modernize-engine` branch; `main` stays shippable.
