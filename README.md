<p align="center">
  <img src="src-tauri/icons/128x128.png" width="96" alt="Solstice" />
</p>

<h1 align="center">Solstice Calendar</h1>

<p align="center">
  <b>A fast, native-feeling calendar for Linux.</b><br>
  Two-way sync with Google and iCloud, local calendars, and a warm two-appearance design.
</p>

---

Solstice is a desktop calendar built with Tauri v2 (Rust) and React. Sync runs on a native engine: per-account OAuth for Google, CalDAV for iCloud, incremental updates into a local SQLite store — so the app is instant offline and every account signs in on its own.

## Features

- **Solstice Day & Night** — a light and a dark appearance sharing one warm palette, with an option to follow the system dark-mode setting live (Settings → Appearance).
- **Native sync engine** — Google (per-account sign-in, incremental sync) and iCloud (app-specific password, CalDAV), plus device-local calendars that never leave your machine.
- **Named accounts** — name each account as you connect it ("Work", "Personal"); the name labels its calendar group in the sidebar and can be changed anytime in Settings → Accounts.
- **Recurring events, fully** — edit or delete one occurrence, the whole series, or "this and future events" on Google, iCloud, and local calendars alike.
- **Safe sync** — a mass-delete guard holds back suspicious server-side wipes until you confirm them.
- **Invitations & RSVP** — accept / decline / maybe from the toolbar badge or the event panel, on the account that owns the calendar (multi-account safe).
- **Google Meet** — mint a real Meet link when creating an event; join with one click.
- **Create, move & resize with the mouse** — drag an empty slot to rough out an event (15-minute snapping), drag events to reschedule, drag edges to resize.
- **Multiple time zones** — up to two extra zones in the week-view rails and event details, with custom labels and live sidebar clocks.
- **Weather** — daily forecast in the week view via [Open-Meteo](https://open-meteo.com), no API key needed.
- **Runs in the background** — closing the window keeps Solstice in the tray so reminders keep firing; optional start-at-login.
- **Self-updating** — checks GitHub Releases and installs the newer `.deb` in place.

## Install (Debian/Ubuntu/Pop!\_OS)

Download the `.deb` from the [latest release](https://github.com/davidboulay/solstice-calendar/releases/latest) and install it:

```sh
sudo apt install ./Solstice_*_amd64.deb
```

An `.AppImage` and `.rpm` are also attached to each release.

### Updating

Solstice checks for new releases and can update itself: when one is available it offers to download and install the latest `.deb` (you'll be prompted for your password by PolicyKit), then relaunches automatically.

## Build from source

Requires Node 22, pnpm, Rust, and the usual Tauri Linux dependencies.

```sh
pnpm install
pnpm tauri dev      # run in development
pnpm tauri build    # produce a release bundle
```

The turnkey Google sign-in uses a public OAuth client id and an OAuth proxy URL that are compiled in by default; both are non-secret and can be overridden at build time via the `SOLSTICE_GOOGLE_CLIENT_ID` and `SOLSTICE_OAUTH_PROXY_URL` environment variables. No client secret is ever baked into the binary.

## Credits & license

Solstice began as a fork of [rencal](https://github.com/t4t5/rencal) by [@t4t5](https://github.com/t4t5) — huge thanks to that project for the foundation.

Licensed under the [MIT License](./LICENSE) (© 2026 t4t5 and contributors), in keeping with the upstream project.
