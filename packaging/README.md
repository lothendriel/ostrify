# Linux desktop packages

Ostrify for Linux is a small native window (a Tauri "shell") that opens
`https://ostrify.studio314.us/`. The web app is not inside the packages, so
deploying the site updates every installed copy of the app the next time it
starts or reloads. The packages only need rebuilding when the shell itself
changes.

## What is here

| Path | Contents |
| --- | --- |
| `src-tauri/` | The shell itself: window, menu, link handling |
| `packaging/appimage/` | `Dockerfile` and `build-appimage.sh` for the AppImage |
| `packaging/flatpak/` | Flatpak manifest, desktop file, metainfo and `build-flatpak.sh` |
| `packaging/dist/` | Build output (not committed) |

## Building

Both commands are run from the repository root after `npm ci`.

```sh
packaging/appimage/build-appimage.sh    # AppImage, built inside an Ubuntu 22.04 container
packaging/flatpak/build-flatpak.sh      # single-file Flatpak bundle
```

Output:

- `packaging/dist/Ostrify_<version>_amd64.AppImage`
- `packaging/dist/Ostrify-flatpak-x86_64-<version>.flatpak`

The Flatpak build needs these once per machine. `--user` matters: the build
script uses your user installation.

```sh
flatpak install --user flathub org.flatpak.Builder
flatpak install --user flathub org.gnome.Platform//51 org.gnome.Sdk//51 \
  org.freedesktop.Sdk.Extension.rust-stable//26.08
```

## Installing

```sh
chmod +x Ostrify_1.0.0_amd64.AppImage && ./Ostrify_1.0.0_amd64.AppImage
flatpak install --user Ostrify-flatpak-x86_64-1.0.0.flatpak && flatpak run us.studio314.ostrify
```

## Releasing

Attach both files from `packaging/dist/` to a GitHub Release. `flatpak update`
does not upgrade an app installed from a single-file bundle, so a new shell
build means a new file for users to install.
