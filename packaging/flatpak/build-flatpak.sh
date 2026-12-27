#!/usr/bin/env bash
# Builds the Ostrify Flatpak from the local checkout and writes a single-file
# bundle to packaging/dist/.
#
# One-time setup:
#   flatpak install --user flathub org.flatpak.Builder
#   flatpak install --user flathub org.gnome.Platform//51 org.gnome.Sdk//51 \
#     org.freedesktop.Sdk.Extension.rust-stable//26.08
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../.." && pwd)"
app_id="us.studio314.ostrify"

version="$(node -p "require('$root/src-tauri/tauri.conf.json').version")"

# Flatpak build sandboxes have no network access, so the Rust crates are
# downloaded from the list generated here.
node "$here/vendor-cargo.mjs"

# flatpak-builder comes from the Flatpak Builder app, so no system packages
# are needed.
# --user makes the build use the per-user runtimes installed above. Flatpak
# Builder has a data folder of its own, so FLATPAK_USER_DIR points it at the
# user installation where those runtimes live.
flatpak run \
  --env=FLATPAK_USER_DIR="${FLATPAK_USER_DIR:-$HOME/.local/share/flatpak}" \
  --command=flatpak-builder org.flatpak.Builder \
  --user --state-dir="$here/.flatpak-builder" --repo="$here/repo" --force-clean \
  "$here/build/$app_id-x86_64" "$here/$app_id.json"

mkdir -p "$root/packaging/dist"
flatpak build-bundle \
  "$here/repo" \
  "$root/packaging/dist/Ostrify-flatpak-x86_64-$version.flatpak" \
  "$app_id" stable
