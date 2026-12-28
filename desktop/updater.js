// Finds new Ostrify releases on GitHub, downloads the package for this
// system, checks its SHA-256 against the checksum published with the
// release, and installs it.
//
// Only the shell's main process uses this module; the page has no access to
// it or to the computer.
const crypto = require('node:crypto');
const fs = require('node:fs');
const https = require('node:https');
const path = require('node:path');
const { spawn } = require('node:child_process');

/// Where the newest release is announced. Overridable to test against a
/// local copy of the release description.
const RELEASES_API = 'https://api.github.com/repos/lothendriel/ostrify/releases/latest';
const RELEASE_PAGE = 'https://github.com/lothendriel/ostrify/releases/latest';
const MAX_REDIRECTS = 6;
const IDLE_TIMEOUT_MS = 60_000;

/// "v1.2.3" or "1.2.3" -> [1, 2, 3]; undefined when it is not a version.
function versionParts(value) {
  if (typeof value !== 'string') return undefined;
  const core = value.trim().replace(/^v/i, '').split(/[-+]/, 1)[0];
  if (!/^\d+(\.\d+)*$/.test(core)) return undefined;
  return core.split('.').map(Number);
}

/// Whether `candidate` is a newer version than `current`.
function isNewer(candidate, current) {
  const next = versionParts(candidate);
  const have = versionParts(current);
  if (!next || !have) return false;
  const length = Math.max(next.length, have.length);
  for (let i = 0; i < length; i += 1) {
    const a = next[i] ?? 0;
    const b = have[i] ?? 0;
    if (a !== b) return a > b;
  }
  return false;
}

/// Whether this copy runs from a Flatpak sandbox, which it cannot replace itself.
function isFlatpak() {
  return process.platform === 'linux' && fs.existsSync('/.flatpak-info');
}

/// The package for this system in a release of `version`, or undefined when
/// this copy cannot install an update itself.
function assetName(version, platform = process.platform, appImage = process.env.APPIMAGE) {
  if (platform === 'win32') return `Ostrify_${version}_x64-setup.exe`;
  if (platform === 'linux' && appImage && !isFlatpak()) return `Ostrify_${version}_amd64.AppImage`;
  return undefined;
}

/// The SHA-256 published for `name` among checksum lines ("<hash>  <file>").
function checksumFor(checksums, name) {
  if (typeof checksums !== 'string') return undefined;
  for (const line of checksums.split(/\r?\n/)) {
    const match = /^([0-9a-fA-F]{64})\s+\*?(.+?)\s*$/.exec(line.trim());
    if (match && path.basename(match[2]) === name) return match[1].toLowerCase();
  }
  return undefined;
}

/// GET a URL and return the body as text, following redirects.
function fetchText(url, redirects = 0) {
  return new Promise((resolve, reject) => {
    const request = https.get(url, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Ostrify-desktop' } }, (response) => {
      const status = response.statusCode ?? 0;
      if (status >= 300 && status < 400 && response.headers.location) {
        response.resume();
        if (redirects >= MAX_REDIRECTS) return reject(new Error('Too many redirects'));
        resolve(fetchText(new URL(response.headers.location, url).toString(), redirects + 1));
        return;
      }
      if (status !== 200) {
        response.resume();
        reject(new Error(`HTTP ${status}`));
        return;
      }
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      response.on('error', reject);
    });
    request.setTimeout(IDLE_TIMEOUT_MS, () => request.destroy(new Error('The connection timed out')));
    request.on('error', reject);
  });
}

/// The newest published (not draft, not prerelease) release description.
async function fetchLatestRelease(api = RELEASES_API) {
  const release = JSON.parse(await fetchText(api));
  if (!release || typeof release !== 'object' || Array.isArray(release)) throw new Error('Invalid release description');
  return release;
}

/// Save a URL to `dest`, following redirects, reporting progress as
/// (receivedBytes, totalBytes), where totalBytes is 0 when unknown.
function downloadFile(url, dest, onProgress = () => {}, redirects = 0) {
  return new Promise((resolve, reject) => {
    const request = https.get(url, { headers: { 'User-Agent': 'Ostrify-desktop' } }, (response) => {
      const status = response.statusCode ?? 0;
      if (status >= 300 && status < 400 && response.headers.location) {
        response.resume();
        if (redirects >= MAX_REDIRECTS) return reject(new Error('Too many redirects'));
        resolve(downloadFile(new URL(response.headers.location, url).toString(), dest, onProgress, redirects + 1));
        return;
      }
      if (status !== 200) {
        response.resume();
        reject(new Error(`HTTP ${status}`));
        return;
      }
      const total = Number(response.headers['content-length']) || 0;
      let received = 0;
      let lastReport = 0;
      const file = fs.createWriteStream(dest);
      file.on('error', (error) => {
        response.destroy();
        reject(error);
      });
      response.on('data', (chunk) => {
        received += chunk.length;
        if (received - lastReport > 1_000_000 || received === total) {
          lastReport = received;
          onProgress(received, total);
        }
      });
      response.on('error', reject);
      response.pipe(file);
      file.on('finish', () => file.close(() => {
        onProgress(received, total || received);
        resolve();
      }));
    });
    request.setTimeout(IDLE_TIMEOUT_MS, () => request.destroy(new Error('The download timed out')));
    request.on('error', reject);
  });
}

/// SHA-256 of a file, read in chunks.
function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(file);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

/// The checksum published with `release` for the file `name`: from the
/// SHA256SUMS asset when present, otherwise from the release notes.
async function expectedChecksum(release, name) {
  const assets = Array.isArray(release.assets) ? release.assets : [];
  const sums = assets.find((asset) => asset && /^sha256sums(\.txt)?$/i.test(String(asset.name)) && typeof asset.browser_download_url === 'string');
  if (sums) {
    try {
      const fromAsset = checksumFor(await fetchText(sums.browser_download_url), name);
      if (fromAsset) return fromAsset;
    } catch {
      // Fall back to the release notes below.
    }
  }
  return checksumFor(release.body, name);
}

/// Starts the per-user Windows installer silently; it closes a running copy
/// and starts the new version when done (--force-run).
function installWindows(installerPath) {
  const child = spawn(installerPath, ['/S', '--force-run'], { detached: true, stdio: 'ignore', windowsHide: true });
  child.unref();
}

/// Replaces the running AppImage file with the downloaded one (a rename over
/// it is allowed while it runs) and starts it. Throws when the folder is not
/// writable, leaving the downloaded file in place.
function installAppImage(downloadedPath, currentAppImage) {
  const target = path.resolve(currentAppImage);
  const staged = `${target}.update-${process.pid}`;
  try {
    fs.copyFileSync(downloadedPath, staged);
    fs.chmodSync(staged, 0o755);
    fs.renameSync(staged, target);
  } catch (error) {
    try { fs.rmSync(staged, { force: true }); } catch { /* nothing to clean */ }
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`Could not replace ${target} (${reason}). The new file is saved at ${downloadedPath}.`);
  }
  const child = spawn(target, [], { detached: true, stdio: 'ignore' });
  child.unref();
}

module.exports = {
  RELEASES_API,
  RELEASE_PAGE,
  versionParts,
  isNewer,
  isFlatpak,
  assetName,
  checksumFor,
  fetchText,
  fetchLatestRelease,
  downloadFile,
  sha256File,
  expectedChecksum,
  installWindows,
  installAppImage,
};
