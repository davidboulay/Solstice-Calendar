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

# ---- ARCH / PACMAN PACKAGING
#
# Arch has no Tauri bundler target, so the Arch package is built from
# aur/PKGBUILD (source) or aur/PKGBUILD-bin (repack of the .deb). Both lay the
# files out exactly like the .deb, so an Arch box and a Pop box run the same
# paths. All three recipes below need to run ON Arch — makepkg and fakeroot
# come from base-devel.

# Build the Arch package from source. Needs the full toolchain (rust, pnpm) and
# clones the tag from GitHub, so the working tree is not what gets built —
# tag and push first. Prints the .pkg.tar.zst to install with `pacman -U`.
package-arch:
  #!/usr/bin/env bash
  set -euo pipefail
  ver="$(python3 -c 'import json;print(json.load(open("src-tauri/tauri.conf.json"))["version"])')"
  work="src-tauri/target/arch-pkg/source"
  rm -rf "$work" && mkdir -p "$work"
  sed "s/VERSION_PLACEHOLDER/$ver/" aur/PKGBUILD > "$work/PKGBUILD"
  cp aur/solstice.desktop "$work"/
  ( cd "$work" && makepkg -f )
  echo
  echo "Built: $(ls "$work"/*.pkg.tar.zst)"
  echo "Install with: sudo pacman -U $(ls "$work"/*.pkg.tar.zst)"

# Repack the already-built .deb into an Arch package. No Rust/Node toolchain
# needed — it reuses the binaries from `just build` (or from the local APT
# repo, so a build made on Pop can be installed on Arch straight off the disk).
package-arch-bin:
  #!/usr/bin/env bash
  set -euo pipefail
  ver="$(python3 -c 'import json;print(json.load(open("src-tauri/tauri.conf.json"))["version"])')"
  deb="src-tauri/target/release/bundle/deb/Solstice_${ver}_amd64.deb"
  # Fall back to the local APT repo: on Arch there may be no fresh build tree,
  # but a .deb published from the Pop side is already sitting there.
  if [[ ! -f "$deb" ]]; then
    deb="$HOME/.local/share/solstice-apt/Solstice_${ver}_amd64.deb"
  fi
  if [[ ! -f "$deb" ]]; then
    echo "No .deb for $ver. Run \`just build\` first (or point at one by hand)." >&2
    exit 1
  fi
  work="src-tauri/target/arch-pkg/bin"
  rm -rf "$work" && mkdir -p "$work"
  cp "$deb" "$work/Solstice_${ver}_amd64.deb"
  cp LICENSE "$work"/
  deb_sha="$(sha256sum "$work/Solstice_${ver}_amd64.deb" | cut -d' ' -f1)"
  lic_sha="$(sha256sum "$work/LICENSE" | cut -d' ' -f1)"
  sed -e "s/VERSION_PLACEHOLDER/$ver/" \
      -e "s|SOURCE_PLACEHOLDER|Solstice_${ver}_amd64.deb|" \
      -e "s/DEB_SHA_PLACEHOLDER/$deb_sha/" \
      -e "s/LICENSE_SHA_PLACEHOLDER/$lic_sha/" \
      aur/PKGBUILD-bin > "$work/PKGBUILD"
  ( cd "$work" && makepkg -f )
  echo
  echo "Built from $deb"
  echo "Install with: sudo pacman -U $(ls "$work"/*.pkg.tar.zst)"

# Publish the Arch package into a local pacman repo (~/.local/share/solstice-pacman),
# so updating is just `sudo pacman -Sy solstice-calendar-bin`. The pacman-side
# twin of `just publish`.
# One-time setup — add to /etc/pacman.conf (above [core]):
#   [solstice]
#   SigLevel = Optional TrustAll
#   Server = file:///home/davidboulay/.local/share/solstice-pacman
publish-arch: package-arch-bin
  #!/usr/bin/env bash
  set -euo pipefail
  repo="$HOME/.local/share/solstice-pacman"
  mkdir -p "$repo"
  pkg="$(ls src-tauri/target/arch-pkg/bin/*.pkg.tar.zst)"
  cp "$pkg" "$repo"/
  cd "$repo"
  # Keep the last 3 versions, same as the APT flow — old packages here are dead
  # weight and pacman only ever installs what the db points at.
  ls -1 *.pkg.tar.zst | sort -V | head -n -3 | xargs -r rm -f
  repo-add --quiet solstice.db.tar.gz *.pkg.tar.zst
  chmod -R o+rX "$repo"
  echo "Published: $(basename "$pkg")"
  echo "Update with: sudo pacman -Sy solstice-calendar-bin"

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
