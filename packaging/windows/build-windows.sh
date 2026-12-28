#!/usr/bin/env bash
# Builds the Ostrify Windows installer from the local checkout with
# electron-builder and writes it to packaging/dist/.
#
# Runs on Linux as well as on Windows. Needs Node.js (the version used for the
# web app). The first build needs network access to download the Electron
# runtime for Windows and the installer tools.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../.." && pwd)"

cd "$root/desktop"
# The lock file pins the Electron runtime and the packaging tool.
npm ci --no-audit --no-fund
# npm does not run the Electron package's own download step by itself, so the
# runtime is fetched here. It is skipped when already present.
(cd node_modules/electron && node install.js)

npx electron-builder --win --x64

version="$(node -p "require('$root/desktop/package.json').version")"
name="Ostrify_${version}_x64-setup.exe"
rm -f "$root/packaging/dist/$name"
mv "$root/packaging/dist/electron-builder/$name" "$root/packaging/dist/$name"
echo "Built packaging/dist/$name"
