---
name: verify
description: How to observe a Solstice change in the real, installed app on this machine (backend/sync/OAuth changes especially).
---

# Verifying Solstice changes

The installed app is the Arch package `solstice-calendar-bin` (`pacman -Q solstice-calendar-bin`).

- **Install a release build:** `gh release download vX.Y.Z -R davidboulay/Solstice-Calendar -p 'solstice-calendar-bin-*.pkg.tar.zst'`
  into the scratchpad, then the user runs `! sudo pacman -U <file> && systemctl --user restart solstice-notifierd`
  (sudo needs their password). Then they restart Solstice.
- **Confirm the running process is the new build:** `ls -l /proc/$(pgrep -x solstice)/exe` must not say `(deleted)`,
  and `ps -o lstart= -p <pid>` must be after the upgrade line in `/var/log/pacman.log`.
- **Runtime evidence for sync/OAuth:** `~/.local/share/org.solstice.calendar/logs/Solstice.log`. The engine
  syncs every 5 minutes and logs `engine: sync failed for <account>: ...` on failure. Compare lines before and
  after the restart, and wait one full 5-minute cycle.
- **Per-calendar sync state:** `sqlite3 -readonly "file:$HOME/.local/share/Solstice/engine/engine.db?mode=ro"`,
  table `sync_state` (`last_synced_ms`, `last_full_sync_ms`) joined to `calendars` on `calendar_id = id`.
  Successful syncs don't log, so this is how you see which calendars a cycle touched.
- **Compiled-in URLs:** `strings /usr/bin/solstice | grep davidboulay.com`.
- **OAuth proxy (Cloudflare Worker):** see `oauth-proxy/README.md` for curl probes. On the home LAN,
  `n8n.davidboulay.com` resolves to the homelab (192.168.1.80), not Cloudflare: force Cloudflare's IP with
  `--resolve` to test the legacy route.

Gotchas:

- Don't drive event edits on the user's real Google calendar to prove a fix: a sync cycle without
  errors already needs a working token refresh.
- Up to v1.7.10, `syncToken expired ... full resync` for the Holidays calendars appeared every
  cycle (Google rejects their tokens). From v1.7.11 they sync by the daily full walk only, so that
  line should appear at most once a day per calendar.
