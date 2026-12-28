#!/usr/bin/env bash
# Builds the Ostrify AppImage from the local checkout with electron-builder
# and writes it to packaging/dist/.
#
# Needs Node.js (the version used for the web app). The first build needs
# network access to download the Electron runtime and the packaging tools.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../.." && pwd)"

cd "$root/desktop"
# The lock file pins the Electron runtime and the packaging tool.
npm ci --no-audit --no-fund
# npm does not run the Electron package's own download step by itself, so the
# runtime is fetched here. It is skipped when already present.
(cd node_modules/electron && node install.js)

npx electron-builder --linux AppImage

version="$(node -p "require('$root/desktop/package.json').version")"
name="Ostrify_${version}_amd64.AppImage"
rm -f "$root/packaging/dist/$name"
mv "$root/packaging/dist/electron-builder/$name" "$root/packaging/dist/$name"
echo "Built packaging/dist/$name"
