<p align="center">
  <img src="src-tauri/icons/128x128.png" width="96" alt="Solstice" />
</p>

<h1 align="center">Solstice Calendar</h1>

<p align="center">
  <b>A fast, native-feeling calendar for Linux.</b><br>
  Google, Outlook and iCloud sync on a local-first engine, in a warm two-appearance design.
</p>

---

<p align="center">
  <img src="docs/media/screenshot-day.png" width="49%" alt="Solstice Day — week view" />
  <img src="docs/media/screenshot-night.png" width="49%" alt="Solstice Night — week view" />
</p>

Solstice is a desktop calendar built with Tauri v2 (Rust) and React. Sync runs on a native engine — per-account OAuth for Google and Microsoft, CalDAV for iCloud, incremental updates into a local SQLite store — so the app is instant offline and every account signs in on its own.

## Design

- **Solstice Day & Night** — one warm palette in a light and a dark voice. Pick either, or follow the system dark-mode setting live (Settings → Appearance), with a one-click Day/Night toggle in the toolbar.
- **Your calendars, our colors** — Google's calendar colors are translated into the Solstice palette (Tomato becomes Clay, Banana becomes Wheat, Peacock becomes Lagoon…), so every calendar keeps its identity while the whole app reads as one family. Tile fills and text derive from each hue automatically in both appearances.
- **A calm, legible week** — titles first on every tile (time beneath, never overlapping), a pixel-exact now-line with its dot on today's column (it ripples when you jump to Now), quiet hour rules, and daily weather in the day headers.
- **Composed event details** — a Google-style read panel: title led by the calendar color, date/recurrence/secondary-zone lines, a filled Join button that names the provider (Meet, Teams, or just "Join meeting"), the guest list with RSVP badges, and a pinned Going? footer. Editing sits one pencil-click away with explicit Save/Cancel.
- Typeface: **Inter Tight** throughout, tabular numerals for every time, date and count.

## Sync & data

- **Native engine** — Google (per-account sign-in, incremental sync with a daily deep pass), Microsoft Outlook (MS Graph) and iCloud (app-specific password, CalDAV), plus device-local calendars that never leave your machine.
- **Recurring events, fully** — edit or delete one occurrence, the whole series, or "this and future events" on Google, Outlook, iCloud, and local calendars alike.
- **Safe sync** — a mass-delete guard holds back suspicious server-side wipes until you confirm them.
- **Named accounts** — name each account as you connect it ("Work", "Personal"); the name labels its calendar group in the sidebar and can be changed anytime.
- **Invitations & RSVP** — accept / decline / maybe from the toolbar badge or the event panel, on the account that owns the calendar (multi-account safe).
- **Meeting links** — mint a real Google Meet or Microsoft Teams link when creating an event (per-account toggle); join or copy it from the event panel.

## Living with it

- **Create, move & resize with the mouse** — drag an empty slot to rough out an event (15-minute snapping), drag events to reschedule, drag edges to resize; a natural-language composer for the keyboard-inclined.
- **Multiple time zones** — up to two extra zones in the week-view rails and event details; label any zone, including your own ("PARIS" instead of "GMT+2"), with live sidebar clocks.
- **Weather** — daily forecast via [Open-Meteo](https://open-meteo.com), no API key needed.
- **Runs in the background** — closing the window keeps Solstice in the tray so reminders keep firing; optional start-at-login.
- **Self-updating on Debian derivatives** — checks GitHub Releases and installs the newer `.deb` in place. On the Arch package it reports the new version and leaves the install to `pacman`, which owns the binary.

## Install

### Debian / Ubuntu / Pop!\_OS

#### 1. APT repository (recommended)

Add the Solstice repository once and get every update through your normal `apt upgrade`:

```sh
curl -fsSL https://solstice.davidboulay.com/solstice.gpg | sudo tee /usr/share/keyrings/solstice.gpg >/dev/null
echo 'deb [signed-by=/usr/share/keyrings/solstice.gpg] https://solstice.davidboulay.com ./' | sudo tee /etc/apt/sources.list.d/solstice.list
sudo apt update && sudo apt install solstice
```

#### 2. Direct download

Download the `.deb` from the [latest release](https://github.com/davidboulay/Solstice-Calendar/releases/latest) and install it:

```sh
sudo apt install ./Solstice_*_amd64.deb
```

An `.AppImage`, an `.rpm` and an Arch `.pkg.tar.zst` are also attached to each release.

#### Updating

Installed from the APT repository, Solstice updates with the rest of your system (`sudo apt update && sudo apt upgrade`). Installed from a direct download, it checks GitHub Releases and can update itself: when a new version is available it offers to download and install the latest `.deb` (you'll be prompted for your password by PolicyKit), then relaunches automatically.

### Arch / Omarchy

Solstice isn't in the AUR yet, but every release ships a ready-built package.
Download the `.pkg.tar.zst` from the
[latest release](https://github.com/davidboulay/Solstice-Calendar/releases/latest)
and install it — no toolchain, no checkout:

```sh
sudo pacman -U solstice-calendar-bin-*-x86_64.pkg.tar.zst
```

To build it yourself from a checkout instead, either from source — which needs a
Rust and Node toolchain (`rust`, `pnpm`, `just`, `base-devel`):

```sh
just package-arch
sudo pacman -U src-tauri/target/arch-pkg/source/*.pkg.tar.zst
```

Or repack a `.deb` without any toolchain — this is what CI does for the release
asset above, and no patching or relinking is involved: the Ubuntu build needs
the same library sonames Arch ships (`webkit2gtk-4.1`, `gtk3`,
`libayatana-appindicator`, `libnotify`) and targets an older glibc.

```sh
just package-arch-bin
sudo pacman -U src-tauri/target/arch-pkg/bin/*.pkg.tar.zst
```

All three lay out the same files as the `.deb` — the same binary path, the same
reminder daemon and user unit — so Solstice behaves identically on either
distro, and enables its reminder service itself on first launch.

#### Updating

Solstice notices that pacman owns its binary and does **not** offer to install
updates itself there: it tells you when a newer release exists and leaves the
install to your package manager, rather than letting `apt` fight `pacman` over
`/usr/bin/solstice`. `just publish-arch` maintains a local pacman repo (see the
recipe for the one-time `/etc/pacman.conf` entry), which makes your own builds
arrive with a normal `sudo pacman -Syu`.

## Build from source

Requires Node 22, pnpm, Rust, and the usual Tauri Linux dependencies. On Arch
that is `base-devel`, `rust`, `pnpm`, `just`, `webkit2gtk-4.1`, `gtk3`,
`libayatana-appindicator` and `libnotify`.

```sh
pnpm install
pnpm tauri dev      # run in development
pnpm tauri build    # produce a release bundle
```

The turnkey Google sign-in uses a public OAuth client id and an OAuth proxy URL that are compiled in by default; both are non-secret and can be overridden at build time via the `SOLSTICE_GOOGLE_CLIENT_ID` and `SOLSTICE_OAUTH_PROXY_URL` environment variables. No client secret is ever baked into the binary.

## Credits & license

Solstice began as a fork of [rencal](https://github.com/t4t5/rencal) by [@t4t5](https://github.com/t4t5) — huge thanks to that project for the foundation.

Licensed under the [MIT License](./LICENSE) (© 2026 David Boulay; portions © 2026 t4t5), in keeping with the upstream project.
