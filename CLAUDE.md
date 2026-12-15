# Solstice Agent Guide

Solstice Calendar is a Tauri v2 calendar app for Linux, with a native sync
engine (Google + iCloud + local calendars) backed by SQLite.

## Commands

- `just typecheck`: check frontend TypeScript
- `just check`: check Rust/Tauri build (includes clippy -D warnings)
- `just gen-types`: regenerate TypeScript taurpc bindings

Run `just typecheck` after frontend changes.
Run `just check` after Rust / `src-tauri` changes.
Never run cargo while `pnpm tauri dev` is running — they fight over the build lock.

## Architecture

- Rust backend: `src-tauri/src/`
- React frontend: `src/`
- taurpc bindings: `src/rpc/bindings.ts` generated from Rust
- Frontend should use app-level types/helpers, not raw RPC types unless at the boundary.

Important backend paths:

- `src-tauri/src/lib.rs`: taurpc router setup
- `src-tauri/src/engine/`: the sync engine (store, Google, iCloud CalDAV, ICS editing)
- `src-tauri/src/routes/engine.rs`: engine RPC procedures
- `src-tauri/src/routes/types.rs`: shared RPC types
- `src-tauri/src/routes/config.rs`: settings (backed by `solstice-config` → `~/.config/solstice/config.toml`)
- `src-tauri/src/oauth/`: OAuth primitives
- `src-tauri/src/notifications.rs`: notification setup

Important frontend paths:

- `src/main.tsx`: entry point
- `src/windows/`: app/settings windows
- `src/components/chrome/`: title bar + toolbar (the Solstice window chrome)
- `src/lib/cal-source.ts`: the engine RPC facade the UI calls
- `src/lib/cal-events.ts`: RPC ↔ frontend event conversion
- `src/lib/event-time.ts`: event date/time helpers

## Engine rules

- The store holds **expanded occurrences only** — never upsert a recurring
  master (it duplicates the first occurrence). Google create/update detects an
  RRULE, skips the store write, and resyncs the account.
- Google rows are keyed by **iCalUID**; the frontend `event.id` is the Google
  event id. iCloud/local occurrences use composite `"<uid>#<recurrence-id>"`
  ids that `engine::split_occurrence_id` unpacks.
- Pull-side deletions above the mass-delete threshold are held back and
  surfaced via `engine.sync`'s return value; the UI confirms and re-syncs with
  an allow list.

## Frontend rules

- Use pnpm for dependencies.
- Use Tailwind v4 and shadcn components.
- Use `cn` for conditional classes.
- Prefer padding and flex gaps over margins.
- Use absolute imports with `@/`.
- Only use relative imports for same-directory files, e.g. `./Sibling`.
- Never use `../`.
- Never use TypeScript `any`.

## Rust / taurpc rules

- Avoid `i64` / `u64` in taurpc route types; Specta exports these as BigInt.
- Use `i32` / `u32` instead.
- For fixed string sets, use Rust enums with `#[serde(rename = "...")]` variants.
- Regenerate bindings with `just gen-types` when route types change.

## Event date/time rules

Read `docs/event-time-system.md` before changing event date/time logic.

Always use `EventTime` and helpers from `@/lib/event-time`.
Never parse, format, or convert event start/end values with native `Date` or raw ISO-string helpers.

## Navigation rules

To change `activeDate`, prefer `navigateToDate`.
Only use raw `setActiveDate` when intentionally suppressing navigation side effects.

Before changing infinite scroll behavior, read:

- `src/components/main/month-view/Grid.tsx`
- `src/components/main/week-view/WeekTimeGrid.tsx`

## Packaging rules

Two Linux packaging paths that must stay in step:

- deb/rpm: `bundle.linux.{deb,rpm}` in `src-tauri/tauri.conf.json` — tauri-bundler
  ships the reminder daemon and its user unit via the `files` map.
- Arch: `aur/PKGBUILD` (from source) and `aur/PKGBUILD-bin` (repack of the deb),
  driven by `just package-arch`, `just package-arch-bin`, `just publish-arch`.

Tauri has no pacman bundler target, so the PKGBUILDs install every file by hand.
If you change what the deb ships (a new resource, another binary, a unit file),
change the PKGBUILDs too or Arch silently loses it.

`scripts/make-arch-pkg.sh` owns the PKGBUILD-bin placeholder substitution and the
makepkg run. Both `just package-arch-bin` and the `arch-package` job in
`.github/workflows/release.yml` call it — keep it that way rather than inlining
the sed in either place, or the release asset and the local package will drift.
That job runs in an Arch container, repacks the .deb the `build` job made, and
attaches the .pkg.tar.zst to the release.

The in-app updater installs two formats, through `pkexec`: the release `.deb`
(`apt-get install`) and the release Arch package `solstice-calendar-bin`
(`pacman -U`, same package name, so it upgrades in place). After either it
restarts `solstice-notifierd`. `updater::detect_install_kind` gates it: on an
Arch package built from source (`solstice-calendar`, which conflicts with
`-bin`), the AppImage or an unknown system, `install_url` comes back null and
`install_hint` carries the manual route instead. Both update surfaces
(`src/components/settings/about/AboutPage.tsx`, `src/components/UpdateNotifier.tsx`)
must keep handling a null `install_url`. If the release asset names change
(`scripts/make-arch-pkg.sh`, the deb bundler), change `updater::asset_name` too.

## Feature-specific notes

Before modifying these areas, read the relevant source/docs first:

- Appearance (Solstice Day/Night, system follow): `src/themes/README.md`,
  `src/themes/manifest.ts`, `src/hooks/useTheme.ts`, `src/global.css`, `index.html`
- Natural language input: `src/lib/magic-parser.ts`
- Notifications: `docs/notifications.md`, `src-tauri/reminder-core/`
