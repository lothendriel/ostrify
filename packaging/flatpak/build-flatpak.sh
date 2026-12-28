#!/usr/bin/env bash
# Builds the Ostrify Flatpak from the local checkout and writes a single-file
# bundle to packaging/dist/.
#
# One-time setup:
#   flatpak install --user flathub org.flatpak.Builder
#   flatpak install --user flathub org.freedesktop.Platform//25.08 \
#     org.freedesktop.Sdk//25.08 org.electronjs.Electron2.BaseApp//25.08
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../.." && pwd)"
app_id="us.studio314.ostrify"

version="$(node -p "require('$root/desktop/package.json').version")"

# The Electron runtime comes from its npm package, which checks the download
# against the published checksums. The Builder cannot unpack the package's own
# download correctly (it drops the folders inside), so the build takes the
# runtime from the folder that the AppImage build uses as well.
cd "$root/desktop"
npm ci --no-audit --no-fund
(cd node_modules/electron && node install.js)

# flatpak-builder comes from the Flatpak Builder app, so no system packages
# are needed.
# --user makes the build use the per-user runtimes installed above. Flatpak
# Builder grants itself access to the host's user installation at its own
# XDG data directory, so let flatpak-builder find it there instead of pointing
# FLATPAK_USER_DIR at the host path (which is not visible inside the sandbox
# on some systems, such as GitHub's runners).
flatpak run \
  --command=flatpak-builder org.flatpak.Builder \
  --user --state-dir="$here/.flatpak-builder" --repo="$here/repo" --force-clean \
  "$here/build/$app_id-x86_64" "$here/$app_id.json"

mkdir -p "$root/packaging/dist"
flatpak build-bundle \
  "$here/repo" \
  "$root/packaging/dist/Ostrify-flatpak-x86_64-$version.flatpak" \
  "$app_id" stable

echo "Built packaging/dist/Ostrify-flatpak-x86_64-$version.flatpak"
