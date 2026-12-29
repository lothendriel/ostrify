#!/usr/bin/env bash
# Builds the Ostrify RPM package (.rpm) from the local checkout with
# electron-builder and writes it to packaging/dist/.
#
# Needs Node.js (the version used for the web app) and rpmbuild and xz (the
# `rpm-build` and `xz` packages on Fedora, `rpm` and `xz-utils` on Debian and
# Ubuntu). The first build needs network access to download the Electron
# runtime and electron-builder's packaging tool (fpm). On an immutable
# system, run this inside a Distrobox or Toolbox container that has rpm-build.
set -euo pipefail

if ! command -v rpmbuild >/dev/null 2>&1; then
  echo "error: rpmbuild is required to build the RPM package (install rpm-build, or rpm on Debian/Ubuntu)" >&2
  exit 1
fi

here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../.." && pwd)"

cd "$root/desktop"
# The lock file pins the Electron runtime and the packaging tool.
npm ci --no-audit --no-fund
# npm does not run the Electron package's own download step by itself, so the
# runtime is fetched here. It is skipped when already present.
(cd node_modules/electron && node install.js)

npx electron-builder --linux rpm

version="$(node -p "require('$root/desktop/package.json').version")"
name="Ostrify_${version}_x86_64.rpm"
rm -f "$root/packaging/dist/$name"
mv "$root/packaging/dist/electron-builder/$name" "$root/packaging/dist/$name"
echo "Built packaging/dist/$name"
