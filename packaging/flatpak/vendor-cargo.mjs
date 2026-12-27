#!/usr/bin/env node
// Generates cargo-sources.json for the Flatpak manifest.
//
// Flatpak build sandboxes have no network access, so every crate in
// src-tauri/Cargo.lock must be listed as a source that flatpak-builder
// downloads ahead of time. The output matches what the Rust crates need to be
// used offline: each crate archive, a checksum file for it, and a Cargo config
// that points crates.io at the downloaded copies.
//
// Run by build-flatpak.sh; the output is not committed.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');

// Paths are relative to the module's build folder, where Cargo runs. This one
// must match CARGO_HOME in the manifest.
const cargoHome = 'cargo';

const lock = readFileSync(resolve(root, 'src-tauri/Cargo.lock'), 'utf8');
const sources = [];

for (const block of lock.split('[[package]]').slice(1)) {
  const field = (key) => block.match(new RegExp(`^${key} = "(.*)"$`, 'm'))?.[1];
  const name = field('name');
  const version = field('version');
  const source = field('source');
  const checksum = field('checksum');

  // The application itself has no source.
  if (source === undefined) continue;
  if (!source.startsWith('registry+')) {
    throw new Error(`${name} ${version} comes from ${source}; only crates.io packages can be vendored`);
  }
  if (!checksum) {
    throw new Error(`${name} ${version} has no checksum in Cargo.lock`);
  }

  const dir = `${cargoHome}/vendor/${name}-${version}`;
  sources.push(
    {
      type: 'archive',
      'archive-type': 'tar-gzip',
      url: `https://static.crates.io/crates/${name}/${name}-${version}.crate`,
      sha256: checksum,
      dest: dir,
    },
    {
      type: 'inline',
      contents: JSON.stringify({ package: checksum, files: {} }),
      dest: dir,
      'dest-filename': '.cargo-checksum.json',
    },
  );
}

sources.push({
  type: 'inline',
  contents: [
    '[source.crates-io]',
    'replace-with = "vendored-sources"',
    '',
    '[source.vendored-sources]',
    `directory = "${cargoHome}/vendor"`,
    '',
  ].join('\n'),
  dest: cargoHome,
  'dest-filename': 'config.toml',
});

const outPath = resolve(here, 'cargo-sources.json');
writeFileSync(outPath, `${JSON.stringify(sources, null, 2)}\n`);
console.log(`Listed ${(sources.length - 1) / 2} crates in ${outPath}`);
