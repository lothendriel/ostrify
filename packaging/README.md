# Desktop packages

Ostrify for Linux and Windows is a small native window (an Electron "shell",
with the Chromium browser engine inside) that opens
`https://ostrify.studio314.us/`. The web app is not inside the packages, so
deploying the site updates every installed copy of the app the next time it
starts or reloads. The packages only need rebuilding when the shell itself
changes.

## What is here

| Path | Contents |
| --- | --- |
| `desktop/` | The shell itself: window, menu, link handling (`main.js`), the mini-player (`mini-player.*` and `player-adapter.js`), the icons, and the packaging settings (with `after-pack.js`, which adds the Linux launcher) |
| `packaging/appimage/` | `build-appimage.sh` for the AppImage |
| `packaging/deb/` | `build-deb.sh` for the Debian/Ubuntu package |
| `packaging/rpm/` | `build-rpm.sh` for the Fedora/RHEL/openSUSE package |
| `packaging/flatpak/` | Flatpak manifest, launcher, desktop file, metainfo and `build-flatpak.sh` |
| `packaging/windows/` | `build-windows.sh` for the Windows installer |
| `packaging/dist/` | Build output (not committed) |

## What the shell does

- Opens the live site. The page gets nothing from the shell: no bridge to the
  computer, so the site's own security rules stay exactly as they are.
- Denies the page camera, microphone, and Web MIDI access; the site's HTTP
  headers also close those capabilities along with location, payment and USB.
- Keeps other web addresses out of the window: links to other sites, and links
  that open a new window, go to the default browser instead.
- Asks where each download is saved, and reports when the file has been saved.
- Shows a page with a retry button when the site cannot be loaded, with a
  button that clears the cache and tries again.
- Remembers the position, size and zoom of the window.
- Clears the cache from the View menu (`Clear Cache and Reload…`): cached
  files, code caches, the auth cache and service worker data are removed; the
  login, settings and local data (cookies, local storage, IndexedDB) stay.
- Right-clicking in the page opens a menu with cut, copy, paste, select all,
  undo and redo in text fields, open or copy a link, copy an image address, and
  inspect the element.
- Hides to the tray instead of quitting: closing the window keeps playback
  running, and the tray icon shows the window again, opens the site in the
  browser, or quits the app (also `Hide to Tray` in the app menu). `Close to
  Tray` in the app menu can be switched off so closing the window quits.
- Offers a mini-player (`Mini-Player` and `Compact Mini-Player` in the tray
  menu and the app menu): a small window that stays above other windows and
  shows the track, with a seek bar, previous, play or pause, next, mute and
  volume. The compact one is a slim bar with a volume slider that opens above
  it; double-click the bar to expand it. Closing the mini-player keeps the
  music playing. It appears by itself when the window is hidden to the tray
  while a track is loaded, and steps back when the window returns
  (`Show Mini-Player When Hidden to Tray` switches this off). The mini-player
  is part of the shell only: it reads the site's own player bar and uses its
  controls from the outside, so the site is not changed for it and the page
  still gets no bridge. Its only bridge is to the shell's own mini-player page.
  On Linux the packages start the shell through X11 (XWayland) when a display
  is available, since only that path lets a window stay above others and be
  placed in a corner; on a Wayland session without one the shell starts the
  native way and the mini-player is an ordinary window there. Pass
  `--ozone-platform=wayland`, or set `OSTRIFY_OZONE_PLATFORM=wayland` before
  starting, to choose the native way yourself (`desktop/after-pack.js` and
  `packaging/flatpak/us.studio314.ostrify` hold the rule).
- Shows `About Ostrify` in the app menu: the app version, the Electron and
  Chromium versions, and the release notes for the installed version (kept
  in `desktop/main.js` under `RELEASE_NOTES`, so a new version should add its
  notes there too, and in `packaging/flatpak/us.studio314.ostrify.metainfo.xml`).
- Checks GitHub for new releases (`Check for Updates…` in the app menu, or
  the opt-in automatic check). On Windows and as an AppImage it downloads the
  package, verifies its SHA-256 and installs it; in the Flatpak and the
  `.deb`/`.rpm` packages it points to the release page (those are managed by
  a package manager). The checksum is read from the release's
  `SHA256SUMS.txt` asset, or from the checksum lines in the release notes.

## Building

Run from the repository root after `npm ci` (the web app's dependencies are
not used by the shell, only Node.js itself).

```sh
packaging/appimage/build-appimage.sh   # AppImage
packaging/deb/build-deb.sh             # Debian/Ubuntu .deb
packaging/rpm/build-rpm.sh             # Fedora/RHEL/openSUSE .rpm
packaging/flatpak/build-flatpak.sh     # single-file Flatpak bundle
packaging/windows/build-windows.sh     # Windows installer
```

Output:

- `packaging/dist/Ostrify_<version>_amd64.AppImage`
- `packaging/dist/Ostrify_<version>_amd64.deb`
- `packaging/dist/Ostrify_<version>_x86_64.rpm`
- `packaging/dist/Ostrify-flatpak-x86_64-<version>.flatpak`
- `packaging/dist/Ostrify_<version>_x64-setup.exe`

The version is the one in `desktop/package.json`.

The `.deb` and `.rpm` packages install the app under `/opt/Ostrify` with a
desktop entry and the icon; the engine is `/opt/Ostrify/ostrify.bin`, started
through the small `/opt/Ostrify/ostrify` launcher. The `.rpm` build
needs `rpmbuild` and `xz` (`rpm-build` and `xz` on Fedora, `rpm` and `xz-utils`
on Debian/Ubuntu); on an immutable system run it inside a Distrobox or Toolbox
container that has them. The `.deb` build needs `ar` from binutils (present on
Debian/Ubuntu).

The Windows installer is built on Linux as well as on Windows; no Windows
machine is needed. On Linux the packaging tool needs Wine (9 or later): it
runs the Windows helper programs that stamp the app's `.exe` (icon, version
details) and produce the uninstaller. On a system whose packages cannot be
changed, Wine can come from a Distrobox or Toolbox container: run the Windows
build script inside it with both the 32-bit and the 64-bit Wine parts
installed.

The Flatpak build needs these once per machine. `--user` matters: the build
script uses your user installation.

```sh
flatpak install --user flathub org.flatpak.Builder
flatpak install --user flathub org.freedesktop.Platform//25.08 \
  org.freedesktop.Sdk//25.08 org.electronjs.Electron2.BaseApp//25.08
```

## Installing

Linux:

```sh
chmod +x Ostrify_1.2.2_amd64.AppImage && ./Ostrify_1.2.2_amd64.AppImage
sudo apt install ./Ostrify_1.2.2_amd64.deb
sudo dnf install ./Ostrify_1.2.2_x86_64.rpm
flatpak install --user Ostrify-flatpak-x86_64-1.2.2.flatpak && flatpak run us.studio314.ostrify
```

Installing the Flatpak also installs the small Electron base app it is built
on, which comes from Flathub. The `.deb` and `.rpm` packages pull in the
system libraries the engine uses (GTK 3, NSS, libnotify, XScrnSaver,
at-spi2 and friends) from the distribution's own repository.

Windows: run `Ostrify_1.2.2_x64-setup.exe`. It installs for the current user
only (no administrator password), lets you choose the folder, and adds a Start
Menu entry and a desktop shortcut.

## Releasing

1. Raise the version in `desktop/package.json` and add this version's release
   notes under `RELEASE_NOTES` in `desktop/main.js` and as a `<release>` entry
   in `packaging/flatpak/us.studio314.ostrify.metainfo.xml`.
2. Commit the changes and push the commit.
3. Push a tag for that version:

```sh
version="$(node -p "require('./desktop/package.json').version")"
git tag "v$version"
git push origin "v$version"
```

The Release workflow builds the five packages, writes `SHA256SUMS.txt` for
the built-in updater and publishes the GitHub Release. The tag must be `v`
followed by the exact version in `desktop/package.json`; the workflow stops
if they differ.

The workflow can also be run by hand from the Actions page on any branch to
test the build without publishing a release.

To build and publish by hand instead, build all five packages from the
commit and run:

```sh
version="$(node -p "require('./desktop/package.json').version")"
(cd packaging/dist && sha256sum "Ostrify_${version}_amd64.AppImage" \
  "Ostrify_${version}_amd64.deb" "Ostrify_${version}_x86_64.rpm" \
  "Ostrify-flatpak-x86_64-${version}.flatpak" "Ostrify_${version}_x64-setup.exe" > SHA256SUMS.txt)
git push
gh release create "v$version" --target "$(git rev-parse HEAD)" \
  --title "Ostrify $version — Linux and Windows desktop app" \
  --notes-file release-notes.md \
  "packaging/dist/Ostrify_${version}_amd64.AppImage" \
  "packaging/dist/Ostrify_${version}_amd64.deb" \
  "packaging/dist/Ostrify_${version}_x86_64.rpm" \
  "packaging/dist/Ostrify-flatpak-x86_64-${version}.flatpak" \
  "packaging/dist/Ostrify_${version}_x64-setup.exe" \
  "packaging/dist/SHA256SUMS.txt"
```

`gh release create` makes the tag and uploads the files to the repository's
Releases page. The built-in updater in the shell reads the newest release,
downloads the package for the system, checks it against `SHA256SUMS.txt`
(or the checksum lines in the notes) and installs it on Windows and the
AppImage; in the Flatpak and the `.deb`/`.rpm` packages it opens the release
page. The updater only takes
published (not draft, not prerelease) releases, and the tag must be
`v<version>` (for example `v1.1.4`). If the tag is pushed as well, the
Release workflow will overwrite any files uploaded by hand.

`flatpak update` does not upgrade an app installed from a single-file bundle,
so a new shell build means a new file for users to install.
