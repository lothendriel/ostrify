# Linux desktop packages

Ostrify for Linux is a small native window (an Electron "shell", with the
Chromium browser engine inside) that opens `https://ostrify.studio314.us/`.
The web app is not inside the packages, so deploying the site updates every
installed copy of the app the next time it starts or reloads. The packages
only need rebuilding when the shell itself changes.

## What is here

| Path | Contents |
| --- | --- |
| `desktop/` | The shell itself: window, menu, link handling (`main.js`), the icons, and the packaging settings |
| `packaging/appimage/` | `build-appimage.sh` for the AppImage |
| `packaging/flatpak/` | Flatpak manifest, launcher, desktop file, metainfo and `build-flatpak.sh` |
| `packaging/dist/` | Build output (not committed) |

## What the shell does

- Opens the live site. The page gets nothing from the shell: no bridge to the
  computer, so the site's own security rules stay exactly as they are.
- Keeps other web addresses out of the window: links to other sites, and links
  that open a new window, go to the default browser instead.
- Asks where each download is saved, and reports when the file has been saved.
- Shows a page with a retry button when the site cannot be loaded.
- Remembers the position and size of the window.

## Building

Run from the repository root after `npm ci` (the web app's dependencies are
not used by the shell, only Node.js itself).

```sh
packaging/appimage/build-appimage.sh   # AppImage
packaging/flatpak/build-flatpak.sh     # single-file Flatpak bundle
```

Output:

- `packaging/dist/Ostrify_<version>_amd64.AppImage`
- `packaging/dist/Ostrify-flatpak-x86_64-<version>.flatpak`

The version is the one in `desktop/package.json`.

The Flatpak build needs these once per machine. `--user` matters: the build
script uses your user installation.

```sh
flatpak install --user flathub org.flatpak.Builder
flatpak install --user flathub org.freedesktop.Platform//25.08 \
  org.freedesktop.Sdk//25.08 org.electronjs.Electron2.BaseApp//25.08
```

## Installing

```sh
chmod +x Ostrify_1.1.0_amd64.AppImage && ./Ostrify_1.1.0_amd64.AppImage
flatpak install --user Ostrify-flatpak-x86_64-1.1.0.flatpak && flatpak run us.studio314.ostrify
```

Installing the Flatpak also installs the small Electron base app it is built
on, which comes from Flathub.

## Releasing

Attach both files from `packaging/dist/` to a GitHub Release. `flatpak update`
does not upgrade an app installed from a single-file bundle, so a new shell
build means a new file for users to install.
