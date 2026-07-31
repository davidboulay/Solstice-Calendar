# List all available tasks
default:
  @just --list

# Install NPM dependencies
install:
  pnpm install

# Format files
format:
  @just format-rust

[working-directory: 'src-tauri']
format-rust:
  cargo fmt --all

# Run app (dev mode)
dev:
  pnpm tauri dev

# Generate TypeScript bindings from Rust types
[working-directory: 'src-tauri']
gen-types:
  cargo run --example gen_types

# Test production version of app (needs build first)
start:
  src-tauri/target/release/bundle/appimage/Solstice_0.0.1_amd64.AppImage

# Check Rust and TypeScript types
check:
  cargo check --workspace --manifest-path src-tauri/Cargo.toml
  cargo clippy --workspace --manifest-path src-tauri/Cargo.toml -- -D warnings
  @just typecheck

# Check TypeScript types only
typecheck:
  pnpm typecheck

# Run frontend tests
test:
  pnpm test

# Analyze which parts of app are slow based on ChromeDevTool recording:
analyze path:
  bun scripts/analyze-recording.ts {{path}}

# Generate app icons from 1024x1024 master.png
icons:
  pnpm tauri icon src-tauri/icons/master.png

# See the size of dependencies:
bundlesize:
  npx vite-bundle-visualizer

# Build the app for production
build:
  #!/usr/bin/env bash
  set -euo pipefail
  # Linux deb/rpm bundles ship the reminder daemon — build it first so
  # tauri-bundler can pick it up via bundle.linux.{deb,rpm}.files.
  if [[ "$(uname -s)" == "Linux" ]]; then
    cargo build --release --manifest-path src-tauri/Cargo.toml -p solstice-notifierd
  fi
  NO_STRIP=true pnpm tauri build

# Build the deb and publish it to the local APT repo (~/.local/share/solstice-apt),
# so updating is just `sudo apt update && sudo apt install solstice`. Used while
# the GitHub repo is private and the in-app updater can't reach releases.
# One-time setup (registers the repo with apt):
#   echo 'deb [trusted=yes] file:/home/davidboulay/.local/share/solstice-apt ./' \
#     | sudo tee /etc/apt/sources.list.d/solstice-local.list
publish: build
  #!/usr/bin/env bash
  set -euo pipefail
  repo="$HOME/.local/share/solstice-apt"
  # Read before the `cd` below — the config path is relative to the repo root.
  ver="$(python3 -c 'import json;print(json.load(open("src-tauri/tauri.conf.json"))["version"])')"
  mkdir -p "$repo"
  cp "src-tauri/target/release/bundle/deb/Solstice_${ver}_amd64.deb" "$repo"/
  cd "$repo"
  # Keep only the newest few in the pool, archiving the rest. Every version left
  # here stays in the index forever, and apt/PackageKit will happily surface an
  # old record's short description next to the new version's number — which is
  # how "1.4.12 — A calendar for hackers" kept appearing long after the
  # description was fixed. (Also: 33 stale builds had grown to 469 MB.)
  archive="$HOME/.local/share/solstice-apt-archive"
  mkdir -p "$archive"
  ls -1 *.deb | sort -V | head -n -3 | while read -r old; do mv "$old" "$archive"/; done
  dpkg-scanpackages --multiversion . > Packages
  gzip -kf Packages
  apt-ftparchive release . > Release
  chmod -R o+rX "$repo"
  # Names the version just built: `ls -t | head -1` named whichever copy landed
  # last, which after a full `cp` of every deb is arbitrary (it reported 1.4.9
  # for a 1.4.10 build).
  echo "Published: Solstice_${ver}_amd64.deb"

# Build, sign, and notarize the app for distribution (requires .env with Apple credentials)
notarize:
  #!/usr/bin/env bash
  set -euo pipefail
  set -a && source .env && set +a
  NO_STRIP=true pnpm tauri build

# ---- NOTIFICATIONS

clear-notification-cache:
  rm -f ~/.cache/solstice/delivered-reminders.json ~/.cache/solstice/last-reminder-check

# Build the standalone reminder daemon (Linux)
build-notifierd:
  cargo build --release --manifest-path src-tauri/Cargo.toml -p solstice-notifierd

# Install the reminder daemon binary + systemd user unit, then enable + start it.
# Also drops the solstice icon at the XDG user path so daemon notifications get
# the app icon (deb/rpm/AUR installs put it at /usr/share/icons/... instead).
# Idempotent — safe to re-run after rebuilds.
install-notifierd: build-notifierd
  install -Dm755 src-tauri/target/release/solstice-notifierd ~/.local/bin/solstice-notifierd
  install -d ~/.config/systemd/user
  sed 's|/usr/bin/solstice-notifierd|%h/.local/bin/solstice-notifierd|' \
    src-tauri/notifierd/solstice-notifierd.service \
    > ~/.config/systemd/user/solstice-notifierd.service
  install -Dm644 src-tauri/icons/128x128.png ~/.local/share/icons/hicolor/128x128/apps/solstice.png
  systemctl --user daemon-reload
  systemctl --user enable --now solstice-notifierd.service
  -systemctl --user restart solstice-notifierd.service
  @echo
  systemctl --user status solstice-notifierd.service --no-pager --lines=0

# Remove the reminder daemon and its systemd unit
uninstall-notifierd:
  -systemctl --user disable --now solstice-notifierd.service
  rm -f ~/.local/bin/solstice-notifierd
  rm -f ~/.config/systemd/user/solstice-notifierd.service
  rm -f ~/.local/share/icons/hicolor/128x128/apps/solstice.png
  systemctl --user daemon-reload

# Tail the reminder daemon's logs
notifierd-logs:
  journalctl --user -u solstice-notifierd.service -f
