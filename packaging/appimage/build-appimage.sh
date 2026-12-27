#!/usr/bin/env bash
# Builds the Ostrify AppImage inside an Ubuntu 22.04 container and copies the
# result to packaging/dist/.
#
# Requirements on the host: podman, Node (with the project's node_modules
# installed via `npm ci`), and Rust from https://rustup.rs.
#
# The container exists so the AppImage is built against the older system
# libraries of Ubuntu 22.04. Building on a newer distribution would make an
# AppImage that only runs on distributions of the same age or newer.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../.." && pwd)"
name="ostrify-appimage-build"
image="localhost/ostrify-appimage-builder:ubuntu-22.04"

if [[ -z "$(command -v node)" || -z "$(command -v cargo)" ]]; then
  echo "node and cargo must be on PATH (run 'npm ci' and install Rust from https://rustup.rs)." >&2
  exit 1
fi

node_bin="$(dirname "$(readlink -f "$(command -v node)")")"
cargo_bin="$(dirname "$(readlink -f "$(command -v cargo)")")"

if ! podman image exists "$image"; then
  podman build -q -t "$image" "$here"
fi

podman rm -f "$name" >/dev/null 2>&1 || true

# Some systems keep the home folder at a real path and expose it through a
# shortcut (for example /home/user pointing into /var/home/user). The project
# is addressed by its real path, so the container mounts the real one.
home="$(readlink -f "$HOME")"

# SELinux separation is disabled for this container so it may run the Node and
# Cargo programs kept in the home folder. The alternative would be relabelling
# every file in the home folder.
podman run -d --name "$name" --security-opt label=disable --user root \
  -e HOME="$home" -v "$home:$home:rw" "$image" sleep infinity >/dev/null

podman exec "$name" bash -c "
  export HOME='$home'
  export PATH='$cargo_bin:$node_bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin'
  cd '$root' && npx tauri build --bundles appimage --ci
"

mkdir -p "$root/packaging/dist"
cp -v "$root"/src-tauri/target/release/bundle/appimage/*.AppImage "$root/packaging/dist/"

podman stop "$name" >/dev/null
