<div align="center">

<img src="src-tauri/icons/128x128.png" alt="" width="104" height="104">

<h1>Solstice Calendar</h1>

**A calm, fast calendar for the Linux desktop.** Google, Microsoft, iCloud and local calendars<br>
on a native sync engine that keeps working offline, in a warm design with three palettes.

[![Release](https://img.shields.io/github/v/release/davidboulay/Solstice-Calendar?style=flat-square&color=B0392A&labelColor=1c1c1e&label=release&cacheSeconds=3600)](https://github.com/davidboulay/Solstice-Calendar/releases/latest)
[![Build](https://img.shields.io/github/actions/workflow/status/davidboulay/Solstice-Calendar/release.yml?branch=main&style=flat-square&label=build&labelColor=1c1c1e)](https://github.com/davidboulay/Solstice-Calendar/actions/workflows/release.yml)
[![Platforms](https://img.shields.io/badge/deb%20%C2%B7%20rpm%20%C2%B7%20Arch%20%C2%B7%20AppImage-4C8055?style=flat-square&labelColor=1c1c1e&label=Linux)](#get-solstice)
[![License](https://img.shields.io/badge/license-MIT-6b7280?style=flat-square&labelColor=1c1c1e)](LICENSE)

[**Install**](#get-solstice) · [Features](#features) · [Shortcuts](#keyboard-shortcuts) · [Sync](#how-sync-works) · [Privacy](#privacy) · [Troubleshooting](#troubleshooting) · [Build](#build-from-source)

</div>

<br>

Solstice puts your week on one quiet screen: the next meeting and its Join button
at the top of the sidebar, a week grid that reads at a glance, and the details of
any event in a panel beside it. Press <kbd>Ctrl</kbd>+<kbd>K</kbd> to search every
calendar, or type a sentence like _"Lunch with Ana Fri 12:30 at Café Lisboa"_ to
create an event.

Sync runs on a **native engine** written in Rust: each account signs in on its own,
changes arrive incrementally into a local SQLite store, and the app opens
instantly and keeps working when you're offline. Reminders come from a small
background service, so they fire even when the window is closed.

<a href="docs/media/week-day.jpg?raw=true"><img src="docs/media/week-day.jpg" width="100%" alt="Solstice Day: the week view with a sidebar showing Up next, a mini calendar and the calendar list, a red pill marking 10:40 in the time column, and the Quarterly planning event open in the panel on the right with its guests, notes and a Join with Google Meet button"></a>

<a href="docs/media/week-night.jpg?raw=true"><img src="docs/media/week-night.jpg" width="32%" alt="The same week in Solstice Night: dark brown surfaces, muted event tiles and the same open event panel"></a> <a href="docs/media/slate-night.jpg?raw=true"><img src="docs/media/slate-night.jpg" width="32%" alt="The same week in Slate Night: blue-grey surfaces with a blue accent for today and the current time"></a> <a href="docs/media/pine-night.jpg?raw=true"><img src="docs/media/pine-night.jpg" width="32%" alt="The same week in Pine Night: deep green-black surfaces with a green accent"></a>

<sub>**Solstice Day**, then the same week at night in **Solstice**, **Slate** and **Pine**. Click a picture to see it full size. Every name, event and address in these pictures is made up ([how](#screenshots)).</sub>

## Features

### The week, at a glance

- **Up next**: the sidebar opens on what's happening now and what's next today,
  each with its calendar's color and name, and a **Join** button for the current
  meeting. The same event on two calendars shows once, with a split color dot.
- **Week, 3-day and month views**: titles first on every tile, a current-time
  line with the time in a red pill, quiet hour rules, a tint for weekends, and
  the day's **weather** in each column header.
- **Event panel**: title, date and recurrence, place, a **Join** button that names
  the provider (Google Meet, Microsoft Teams, Zoom…), guests with their replies,
  notes, and a pinned _Going?_ row to answer. Editing is one click away.
- **Create, move and resize with the mouse**: drag an empty slot to rough out an
  event (15-minute snapping), drag a tile to reschedule it, drag its edge to
  change its length.

### Search or create, from the keyboard

<a href="docs/media/search.jpg?raw=true"><img src="docs/media/search.jpg" width="100%" alt="The search window in the middle of the screen over the week view: the typed sentence Lunch with Ana Fri 12:30 at Café Lisboa, a Create row with chips for Fri 18 Dec, 12:30 to 13:30 and Café Lisboa, and two matching events below"></a>

<kbd>Ctrl</kbd>+<kbd>K</kbd> opens a search window in the middle of the screen. Type
to search every calendar; type a sentence with a date or a time and the first row
creates it, with chips that show what Solstice understood before you press
<kbd>Enter</kbd>. <kbd>Ctrl</kbd>+<kbd>N</kbd> (or <kbd>C</kbd>) opens a blank event.

### Sync, done properly

- **Google, Microsoft (Outlook.com and Microsoft 365), iCloud and local
  calendars**, each account signed in on its own and named the way you want
  (_Work_, _Personal_).
- **Recurring events in full**: change or delete one occurrence, the whole
  series, or _this and following events_, on every provider.
- **Invitations**: a badge counts the ones waiting; answer _Yes_, _No_ or
  _Maybe_ from the list or the event panel, on the account that was invited.
- **Meeting links**: add a real Google Meet or Microsoft Teams link when you
  create an event, then join it or copy it from the panel. Every _Join_ button
  carries the provider's logo.
- **A guard against mass deletions**: if a sync would remove ten or more events,
  and more than half of a calendar, Solstice holds the deletions back and asks first.
- **Last refreshed and next refresh**, with a countdown, beside the sync button.

### Living with it

- **Reminders that fire with the window closed**, from a small systemd user
  service, plus an optional **full-screen alert** before a video meeting with
  _Join_ and _Dismiss_.
- **Time zones**: up to two extra zones beside the grid and in event details,
  each with a label you choose (_NYC_ rather than _GMT−5_), and live clocks in
  the sidebar.
- **Show someone's time**: lay a colleague's busy blocks over your own week to
  arrange something around their day.
- **Tray icon** with today's date, in four styles; closing the window keeps
  Solstice in the tray. Optional start at login.
- **Updates itself** from GitHub Releases, with the `.deb` or the Arch package:
  one click and your password, and Solstice restarts in the new version.

### Three palettes, light and dark

<a href="docs/media/slate-day.jpg?raw=true"><img src="docs/media/slate-day.jpg" width="49%" alt="The week view in the Slate palette, light: pale blue-grey surfaces with a steel-blue accent"></a> <a href="docs/media/pine-day.jpg?raw=true"><img src="docs/media/pine-day.jpg" width="49%" alt="The week view in the Pine palette, light: pale green-grey surfaces with a deep green accent"></a>

<sub>**Slate** and **Pine** by day, next to the original **Solstice**. Each has a Day and a Night version, or follows the system's dark mode.</sub>

Calendar colors are translated into the app's own palette (Google's _Tomato_
becomes _Clay_, _Peacock_ becomes _Lagoon_), so every calendar keeps its
identity while the whole screen reads as one family. Event tiles keep the same
colors in every palette. The typeface is **Inter Tight**, with tabular figures
for every time, date and count.

<a href="docs/media/month.jpg?raw=true"><img src="docs/media/month.jpg" width="100%" alt="The month view: five weeks of days with colored dots, times and titles, an all-day band for Q3 planning week, a striped tile for an invitation not yet answered, and +1 more links on busy days"></a>

<sub>**Month view**. The striped tile is an invitation you haven't answered yet.</sub>

## Get Solstice

Solstice is built for Linux on x86-64. Each [release](https://github.com/davidboulay/Solstice-Calendar/releases/latest)
ships a `.deb`, an `.rpm`, an Arch package and an AppImage.

### Debian / Ubuntu / Pop!\_OS

Download the `.deb` from the [latest release](https://github.com/davidboulay/Solstice-Calendar/releases/latest)
and install it with `apt`, which also installs the dependencies:

```bash
gh release download --repo davidboulay/Solstice-Calendar --pattern '*.deb'
sudo apt install ./Solstice_*_amd64.deb
```

No `gh`? Download the `.deb` from the [latest release](https://github.com/davidboulay/Solstice-Calendar/releases/latest)
page in your browser, then run the `apt install` line from the same folder.

**Updating**: Solstice checks GitHub Releases itself. When a new version is out
it offers to install it (the system asks for your password), then restarts.

### Arch / Manjaro / Omarchy

Every release has a ready-built `solstice-calendar-bin-<version>-1-x86_64.pkg.tar.zst`.
`pacman` installs it with its dependencies:

```bash
gh release download --repo davidboulay/Solstice-Calendar --pattern '*.pkg.tar.zst'
sudo pacman -U solstice-calendar-bin-*-x86_64.pkg.tar.zst
```

No `gh`? Download the `.pkg.tar.zst` from the [latest release](https://github.com/davidboulay/Solstice-Calendar/releases/latest)
page instead, then run the `pacman -U` line from the same folder.

Or build the package yourself from a checkout:

| Command                 | Needs                          | Produces                                       |
| ----------------------- | ------------------------------ | ---------------------------------------------- |
| `just package-arch`     | Rust, Node, pnpm, `base-devel` | a package built from source                    |
| `just package-arch-bin` | nothing beyond `makepkg`       | a repack of the release `.deb`, as CI makes it |

All three install the same files as the `.deb`: the same binary path, the same
reminder service and user unit, which Solstice enables on first launch.

**Updating**: with the release package (`solstice-calendar-bin`), Solstice
installs new releases itself, like on Debian: it downloads the next package and
runs `pacman -U` behind the system password dialog. A package you built from
source updates the way you built it; `just publish-arch` keeps a local pacman
repository, so your own builds arrive with `sudo pacman -Syu`.

### Fedora, openSUSE and others

Install the `.rpm` with `sudo dnf install ./Solstice-*.rpm`, or run the
`.AppImage` on any distribution. Neither updates itself: Solstice shows the new
version and how to get it.

## Keyboard shortcuts

| Action                   | Keys                                                                       |
| ------------------------ | -------------------------------------------------------------------------- |
| Search or create         | <kbd>Ctrl</kbd>+<kbd>K</kbd> · <kbd>Ctrl</kbd>+<kbd>F</kbd> · <kbd>/</kbd> |
| New event                | <kbd>Ctrl</kbd>+<kbd>N</kbd> · <kbd>C</kbd>                                |
| Go to today              | <kbd>T</kbd>                                                               |
| Previous / next day      | <kbd>←</kbd> <kbd>→</kbd> · <kbd>H</kbd> <kbd>L</kbd>                      |
| Previous / next week     | <kbd>↑</kbd> <kbd>↓</kbd> · <kbd>K</kbd> <kbd>J</kbd>                      |
| Previous / next event    | <kbd>Shift</kbd>+<kbd>Tab</kbd> · <kbd>Tab</kbd>                           |
| Week / month view        | <kbd>W</kbd> · <kbd>M</kbd>                                                |
| Show or hide the sidebar | <kbd>Ctrl</kbd>+<kbd>B</kbd>                                               |
| Switch Day / Night       | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>T</kbd>                              |
| Settings                 | <kbd>Ctrl</kbd>+<kbd>,</kbd>                                               |
| All shortcuts            | <kbd>?</kbd>                                                               |

## How sync works

<a href="docs/media/settings.jpg?raw=true"><img src="docs/media/settings.jpg" width="600" alt="The Settings window, Calendars page: a sidebar with General, Date and Time, Accounts, Calendars, Reminders, Weather, Appearance and About, and on the right the calendars grouped under Google, iCloud, Outlook and Local, with Work marked as the default"></a>

<sub>**Settings → Calendars**: one window, a page per topic.</sub>

|                                 | Google                                            | Microsoft                           | iCloud                                                    | Local |
| ------------------------------- | ------------------------------------------------- | ----------------------------------- | --------------------------------------------------------- | ----- |
| **Sign-in**                     | OAuth in your browser                             | OAuth in your browser               | [App-specific password](https://support.apple.com/102654) | none  |
| **Protocol**                    | Google Calendar API                               | Microsoft Graph                     | CalDAV                                                    | —     |
| **Updates**                     | incremental (sync tokens), plus a daily full pass | the calendar view, on every refresh | only calendars whose CTag changed                         | —     |
| **Meeting links**               | Google Meet                                       | Microsoft Teams                     | —                                                         | —     |
| **Contacts in the guest field** | yes                                               | yes (people you work with)          | —                                                         | —     |

- **One store for everything.** Every account syncs into one SQLite database
  that holds _occurrences_, with recurring series already expanded. The interface
  reads only from it, which is why it opens at once and works offline.
- **Your edits go out at once**; changes made elsewhere arrive on the next
  refresh (every 5 minutes by default; _Settings → General_).
- **Accounts stay separate.** Each has its own credentials and can be paused or
  removed without touching the others.

### Microsoft accounts

- **Outlook.com and Hotmail** accounts sign in straight away. Microsoft's
  consent page shows Solstice as _unverified_ (Microsoft only verifies apps
  published by a registered business); it doesn't limit anything.
- **Work and school (Microsoft 365)** accounts may need your IT admin to approve
  Solstice first: many organizations don't let people approve an unverified app
  themselves. Microsoft says so on the sign-in page.
- **Teams links** work on both. Work and school calendars get a Teams for work
  meeting; personal ones a Teams (free) meeting at `teams.live.com`. Calendars
  that can't host one, like _Birthdays_, don't offer the switch.

## Privacy

Solstice has no account of its own. The full [privacy policy](https://davidboulay.com/apps/solstice/privacy/)
explains what it handles; in short, it talks to:

- **your calendar providers** (Google, Microsoft, Apple), for the accounts you
  add;
- **[Open-Meteo](https://open-meteo.com)**, for the forecast and to look up the
  place you type, with no API key;
- **an IP location service** (ipwho.is, with geojs.io and ipapi.co as
  fallbacks), only while the weather location is on _Automatic_: type a place in
  _Settings → Weather_ to stop it;
- **GitHub**, to check for a new release;
- **an OAuth proxy**, for Google accounts only, when you sign in and when the
  sign-in is renewed (about once an hour): a small Cloudflare Worker
  ([`oauth-proxy/worker.js`](oauth-proxy/worker.js)) that adds Google's client
  secret, so the secret never ships in the app. Your sign-in tokens pass
  through it in memory only: it stores and logs nothing, and your events never
  pass through it.
- **Google Analytics**, once a day, for anonymous usage stats (below). You can
  turn them off.

Everything else stays on your computer:

| What                             | Where                                                    |
| -------------------------------- | -------------------------------------------------------- |
| Events, calendars, accounts      | `~/.local/share/Solstice/engine/` (SQLite)               |
| Sign-in tokens and app passwords | a `0600` file in the same folder, never logged           |
| Settings                         | `~/.config/solstice/config.toml`                         |
| Logs                             | `~/.local/share/org.solstice.calendar/logs/Solstice.log` |

### Anonymous usage stats

Once a day, Solstice sends anonymous stats about how it is used to Google
Analytics, so I can see which versions and features people use. They contain
no personal information: never your events, calendars, names or email
addresses. They are **on by default** and you can turn them off in **Settings →
About → Privacy**, which also shows the exact report. `DO_NOT_TRACK=1` or
`SOLSTICE_NO_TELEMETRY=1` turns them off too, and development builds never send
anything.

## Troubleshooting

- **No reminders?** Check the service: `systemctl --user status solstice-notifierd`.
  Its log is `journalctl --user -u solstice-notifierd`. Without the service,
  Solstice runs reminders itself while it's open. Details in
  [docs/notifications.md](docs/notifications.md).
- **Something wrong after a sync?** The app log above records every sync, with
  the reason for any failure. Attach its last lines to a [bug report](https://github.com/davidboulay/Solstice-Calendar/issues/new/choose).
- **A sync wants to delete many events?** That's the mass-deletion guard. Check
  the calendar on the provider's website, then confirm or cancel in Solstice.
- **The weather is for the wrong place?** Type your city in _Settings → Weather_.
  Some ad blockers block IP location lookups.

## How it's built

| Part                     | Built with                                                                                                                           |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| App shell, tray, windows | **Tauri v2** (Rust), WebKitGTK                                                                                                       |
| Interface                | **React 19**, Tailwind CSS v4, Radix / shadcn components                                                                             |
| Front ↔ back             | **taurpc**: typed RPC, TypeScript bindings generated from the Rust types                                                             |
| Sync engine              | Rust: Google Calendar API, Microsoft Graph and CalDAV, into **SQLite**                                                               |
| Event times              | an `EventTime` type that keeps zoned, UTC, floating and all-day times apart ([docs/event-time-system.md](docs/event-time-system.md)) |
| Reminders                | `solstice-notifierd`, a systemd user service that reads the store and calls `notify-send`                                            |
| Settings                 | `solstice-config`, shared by the app and the service                                                                                 |

```
src/                    React interface
  components/           sidebar, toolbar, week and month views, event panel, settings
  contexts/ hooks/ lib/ state, event-time helpers, the RPC facade (lib/cal-source.ts)
  themes/               the Solstice, Slate and Pine palettes, Day and Night
  demo/                 the made-up backend for the README screenshots
src-tauri/
  src/engine/           sync engine: store, google/, ms/, caldav/, recurring-event writes
  src/routes/           RPC procedures (engine, config, platform)
  src/tray.rs           the tray icon, drawn in four styles
  reminder-core/        reminder logic shared by the app and the service
  notifierd/            the reminder service
  solstice-config/      the config.toml crate
aur/                    PKGBUILDs (from source, and a repack of the .deb)
scripts/                Arch packaging, screenshots
```

## Build from source

You need Node 22, pnpm, Rust, [`just`](https://github.com/casey/just) and the
Tauri Linux libraries. On Arch: `base-devel rust pnpm just webkit2gtk-4.1 gtk3
libayatana-appindicator libnotify`.

```bash
pnpm install
just dev            # run with live reload
just check          # Rust build + clippy, then the TypeScript check
just test           # frontend tests
pnpm tauri build    # release bundles (.deb, .rpm, .AppImage)
```

The Google sign-in uses a public OAuth client ID and the URL of the OAuth proxy,
compiled in by default. Override them at build time with
`SOLSTICE_GOOGLE_CLIENT_ID` and `SOLSTICE_OAUTH_PROXY_URL`. No client secret is
ever in the binary.

A push to `main` with a new version in `package.json` makes a release: CI tags
it, builds the `.deb`, `.rpm` and AppImage, repacks the `.deb` for Arch and
attaches all four.

### Screenshots

The pictures in this README come from `just screenshots`. It runs the interface
in a headless Chrome against a stand-in backend
([`src/demo/mock-backend.ts`](src/demo/mock-backend.ts)) that serves a made-up
week, with the clock set to Thursday at 10:40. No real calendar is involved.
`just screenshots search` takes only one; the list of scenes is in
[`scripts/screenshots.mjs`](scripts/screenshots.mjs). You need Chrome or Chromium
and ImageMagick.

## Credits & license

Solstice began as a fork of [rencal](https://github.com/t4t5/rencal) by
[@t4t5](https://github.com/t4t5). Many thanks to that project for the foundation.

[MIT](LICENSE) © 2026 David Boulay; portions © 2026 t4t5, as in the upstream project.
