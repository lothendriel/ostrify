// Called by electron-builder once the shell is packed (see afterPack in
// electron-builder.yml) for the AppImage and the .deb and .rpm packages. It
// puts a small launcher in front of the engine.
//
// On a Wayland session the launcher starts the engine through X11 (XWayland)
// when a display is available: that keeps the mini-player above other windows
// and places it in its corner. The native Wayland path lets an app ask for
// neither, and the engine picks its path before the app's own code runs, so
// main.js cannot do it. (Electron 38 removed the environment variable that
// used to choose the path; the engine now takes --ozone-platform.)
// The Flatpak has its own launcher with the same rule
// (packaging/flatpak/us.studio314.ostrify).

const fs = require('node:fs');
const path = require('node:path');

const LAUNCHER = `#!/bin/sh
# Starts the Ostrify engine through X11 when a display is available, so the
# mini-player stays above other windows and in its corner (see after-pack.js).
# The native Wayland way lets an app ask for neither; choose it by passing
# --ozone-platform=wayland, or by setting OSTRIFY_OZONE_PLATFORM=wayland.
here="$(dirname "$(readlink -f "$0")")"
chosen=0
for arg in "$@"; do
  case "$arg" in --ozone-platform=*) chosen=1 ;; esac
done
if [ "$chosen" -eq 0 ]; then
  platform="\${OSTRIFY_OZONE_PLATFORM:-}"
  if [ -z "$platform" ] && [ -n "\${DISPLAY:-}" ]; then platform=x11; fi
  if [ -n "$platform" ]; then set -- "--ozone-platform=$platform" "$@"; fi
fi
exec "$here/__BINARY__" "$@"
`;

module.exports = async function afterPack(context) {
  if (context.electronPlatformName !== 'linux') return;
  const name = context.packager.executableName ?? 'ostrify';
  const launcher = path.join(context.appOutDir, name);
  const binary = `${launcher}.bin`;
  // The engine was put at the launcher's path; it moves aside only once.
  if (!fs.existsSync(binary)) fs.renameSync(launcher, binary);
  fs.writeFileSync(launcher, LAUNCHER.replace('__BINARY__', `${name}.bin`), { mode: 0o755 });
};
