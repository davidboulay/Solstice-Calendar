# CosmiCal — Migration WIP Handoff

Snapshot for continuing in a fresh session. Last shipped: **v0.4.0** (published to
`davidboulay/CosmiCal`, with `.deb` / `.AppImage` / `.rpm` artifacts).

## Project

- **CosmiCal** = fork of `t4t5/rencal`. Native COSMIC-desktop calendar.
- Stack: Tauri v2 (Rust) + React 19 + TypeScript + Tailwind. taurpc → `src/rpc/bindings.ts`.
- Repo lives at `/home/davidboulay/Claude/rencal`. Remotes: `origin` = `davidboulay/CosmiCal`
  (the fork — commit/release here), `upstream` = `t4t5/rencal`.
- **Overarching initiative:** complete migration from **caldir → the native engine**
  ("full engine, drop caldir"), Google + iCloud only.
- Engine: SQLite store (`<data>/CosmiCal/engine/engine.db`), per-account Google OAuth +
  iCloud CalDAV, incremental sync. `isEngineEnabled()` (localStorage "useEngine" !== "false")
  routes engine↔caldir in `src/lib/cal-source.ts`. Engine is the default.

## Task board

- [x] #1 Reminders on the engine
- [~] #2 Recurring-series edits on the engine ← still in progress (see below)
- [x] #3 Event search on the engine
- [x] #4 Contacts + places autocomplete on the engine
- [ ] #5 Local calendars on the engine
- [ ] #6 Sync UX parity (mass-delete preview) on the engine
- [ ] #7 Move settings storage off caldir
- [ ] #8 Cutover: make engine the only path, remove caldir
- [x] #9 Merge duplicate events across calendars (Fantastical-style)

## Remaining work

### #2 Recurring — loose ends

- **iCloud recurring edits** (this / all / future via EXDATE / override / split). Only
  Google is wired. See `split_recurring_series_at` in `src-tauri/src/engine/engine.rs`
  (returns "not supported for this provider yet" for iCloud).
- **Sync-time prune of stale/duplicate series.** `collapseDuplicateEvents` in
  `src/hooks/cal-events/useDayRangeLayout.ts` now _hides_ visually-identical tiles, but
  stale occurrence rows (e.g. duplicate "Raman/Michael/David Weekly" from a split whose
  original series wasn't truncated, or a master deleted on Google) still live in the store.
  Real fix: during Google sync, drop occurrences whose master 404s / was superseded.

### #5 Local calendars (largest remaining)

- Engine store currently holds only provider-synced calendars. Need a local-calendar
  concept + CRUD. caldir has `create_local_calendar(name, color)` — mirror on the engine
  (`src-tauri/src/routes/engine.rs` + `engine.rs` + store schema) and route via cal-source.

### #6 Sync UX parity — mass-delete preview

- caldir has `sync_preview` + an `allow_mass_delete` guard; engine `sync()` has neither.
  Add a preview + confirmation before a sync that would delete a large number of events.

### #7 Settings storage off caldir

- Move remaining settings reads/writes onto the engine/`rencal-config` so nothing depends
  on caldir for settings.

### #8 Cutover — remove caldir

- Make the engine the only path; drop the `useEngine` flag + caldir fallback.
- **Relocate `google_meet` + `places` out of `src-tauri/src/routes/caldir/`** — the engine
  routes currently _delegate_ to them (`crate::routes::caldir::google_meet::search_contacts`,
  `::places::search`), which is backwards for a caldir removal. Move to a neutral module.
  Note `google_meet::create_event_with_meet` calls `load_caldir()` — that entanglement must
  be untangled too.

## Key gotchas / conventions

- **Engine recurring model (important):** Google sync uses `singleEvents=true`, so the store
  holds only _expanded per-occurrence rows_, never the recurring master. `create_event` /
  `update_event` must NOT upsert the returned master (it duplicates the first occurrence) —
  detect an RRULE, skip the store write, and call `sync_google_account` to expand. Store rows
  are keyed by **iCalUID** (`<id>@google.com`), but the frontend `event.id` is the Google
  **event id** (`<id>`, no domain) — delete stored rows by iCalUID, not `input.id`. Recurrence
  is display-only on read (`to_rpc_event` sets it null); RRULE is fetched on demand via
  `get_event(recurring_event_id)` → `google_recurrence` (now also parses EXDATEs).
- **Dev run:** `cd /home/davidboulay/Claude/rencal && pnpm tauri dev` (background). NEVER run
  `cargo`/`cargo run --example gen_types` while the tauri watcher is running — they fight over
  the build lock and kill dev. Cadence for Rust changes: **stop dev → cargo/gen_types →
  relaunch dev**. Clean stop: `for p in $(pgrep -f "target/debug/rencal|vite/bin/vite|tauri dev" | grep -v $$); do kill -9 "$p"; done`.
- **RPC bindings:** after changing taurpc route signatures, regenerate with
  `cd src-tauri && cargo run --example gen_types` (writes `src/rpc/bindings.ts`). Requires
  dev stopped.
- **`gh` default repo:** set to `davidboulay/CosmiCal`. Without it, `gh` reads the `upstream`
  remote (`t4t5/rencal`) and shows the WRONG releases/tags (this caused a false "downgrade"
  scare — upstream is at v0.5.x, the fork was at v0.3.1 → 0.4.0).
- **Release flow:** `.github/workflows/release.yml` triggers on push to `main`. `check-version`
  reads `package.json` version → if a tag `v<version>` already exists it SKIPS. So bump the
  three manifests (`package.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml` +
  `Cargo.lock` rencal entry) and let CI create the tag+release — do NOT push the tag yourself
  (that makes CI skip the build).
- **Security constraints (still in force):** Google `client_secret` lives ONLY in the n8n
  proxy (`n8n.lojel.com/webhook/cosmical/google/oauth/token`), never in the binary/repo. Do
  not scan home for credential files. Redact tokens when reading config/session files. The
  public OAuth CLIENT_ID and PROXY_URL are non-secret by design.
- `noUnusedLocals` / `noUnusedParameters` are ON (tsc flags unused imports/params, including
  unused destructured props).

## Recently shipped polish (v0.4.0)

Custom recurrence editor ("Custom…" in RepeatSelect → `CustomRecurrenceDialog`), save-confirm
dialog for non-recurring edits, Monday-aligned week framing + left-edge now-dot, overlap/
cascade layout for crowded slots, duplicate-tile collapse, RSVP states (you/guests-declined =
faded fill + strikethrough; organizer-declined = outline-only + ⚠️).
