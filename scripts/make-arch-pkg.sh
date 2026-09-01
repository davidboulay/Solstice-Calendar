#!/usr/bin/env bash
# Build the Arch package by repacking a .deb through aur/PKGBUILD-bin.
#
# Shared by `just package-arch-bin` and the release workflow, so the placeholder
# substitution lives in exactly one place. CLAUDE.md's packaging rules warn that
# the deb and Arch paths must stay in step; two copies of this sed would be the
# first thing to drift.
#
# Usage: scripts/make-arch-pkg.sh <deb> <work-dir> [extra makepkg args...]
#
# The version comes from the .deb's own filename rather than a flag, so the
# PKGBUILD's `source` (Solstice_${pkgver}_amd64.deb) can never disagree with the
# file we hand it. Prints the built package's path on the last line.
#
# CI passes --nodeps: the payload is prebuilt binaries, so makepkg has no reason
# to install webkit2gtk et al. just to extract an archive. makepkg refuses to run
# as root, so a container caller must su to an unprivileged user first.
set -euo pipefail

if [[ $# -lt 2 ]]; then
    echo "usage: $0 <deb> <work-dir> [makepkg args...]" >&2
    exit 2
fi

deb=$1
work=$2
shift 2

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)

if [[ ! -f "$deb" ]]; then
    echo "no such .deb: $deb" >&2
    exit 1
fi

base=$(basename "$deb")
if [[ ! $base =~ ^Solstice_(.+)_amd64\.deb$ ]]; then
    echo "unexpected .deb name '$base' (want Solstice_<version>_amd64.deb)" >&2
    exit 1
fi
ver=${BASH_REMATCH[1]}

rm -rf "$work"
mkdir -p "$work"
cp "$deb" "$work/Solstice_${ver}_amd64.deb"
# The .deb ships no licence file, and Arch packaging expects one for MIT.
cp "$root/LICENSE" "$work/"

deb_sha=$(sha256sum "$work/Solstice_${ver}_amd64.deb" | cut -d' ' -f1)
lic_sha=$(sha256sum "$work/LICENSE" | cut -d' ' -f1)

sed -e "s/VERSION_PLACEHOLDER/$ver/" \
    -e "s|SOURCE_PLACEHOLDER|Solstice_${ver}_amd64.deb|" \
    -e "s/DEB_SHA_PLACEHOLDER/$deb_sha/" \
    -e "s/LICENSE_SHA_PLACEHOLDER/$lic_sha/" \
    "$root/aur/PKGBUILD-bin" > "$work/PKGBUILD"

( cd "$work" && makepkg -f "$@" )

pkg=$(ls "$work"/*.pkg.tar.zst)
echo "$pkg"
