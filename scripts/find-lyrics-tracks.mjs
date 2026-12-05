#!/usr/bin/env node
/**
 * Scan Nostr relays for music tracks that carry lyrics.
 *
 * Looks at kinds 36787, 31337, 30440 and 32123 and reports:
 *  - events with a `lyrics` tag (inline text, a URL, or LRC/SRT/VTT content)
 *  - events that put lyrics in `content` instead (e.g. "Lyrics:" blocks)
 *
 * Requires Node 22+ (uses the built-in WebSocket and fetch). No packages needed.
 *
 * Usage:
 *   node scripts/find-lyrics-tracks.mjs
 *   node scripts/find-lyrics-tracks.mjs --check-urls --pages 5
 *   node scripts/find-lyrics-tracks.mjs --relay wss://relay.example.com --out results.json
 *
 * Options:
 *   --relay <url>     Relay to scan (repeatable). Defaults to a built-in list.
 *   --pages <n>       Pages of results per relay, paged backwards in time (default 3)
 *   --limit <n>       Events requested per page (default 300)
 *   --timeout <ms>    Per-request timeout (default 8000)
 *   --check-urls      Also test whether each lyrics URL is reachable
 *   --out <file>      Write matches as JSON (default lyrics-tracks.json)
 */

import { writeFileSync } from 'node:fs';

const KINDS = [36787, 31337, 30440, 32123];

const DEFAULT_RELAYS = [
  'wss://relay.damus.io',
  'wss://relay.primal.net',
  'wss://relay.ditto.pub',
  'wss://nos.lol',
  'wss://relay.lightning.fm',
  'wss://relay.wavlake.com',
  'wss://drops.basspistol.org/',
];

function printHelp() {
  console.log(`Usage: node scripts/find-lyrics-tracks.mjs [options]

Options:
  --relay <url>     Relay to scan (repeatable). Defaults to a built-in list.
  --pages <n>       Pages per relay, paged backwards in time (default 3)
  --limit <n>       Events per page (default 300)
  --timeout <ms>    Per-request timeout (default 8000)
  --check-urls      Test whether each lyrics URL is reachable
  --out <file>      JSON output file (default lyrics-tracks.json)
  -h, --help        Show this help`);
}

function parseArgs(argv) {
  const opts = { relays: [], pages: 3, limit: 300, timeout: 8000, checkUrls: false, out: 'lyrics-tracks.json' };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => {
      const value = argv[++i];
      if (value === undefined) throw new Error(`${arg} needs a value`);
      return value;
    };
    if (arg === '--relay') opts.relays.push(next());
    else if (arg === '--pages') opts.pages = Number(next());
    else if (arg === '--limit') opts.limit = Number(next());
    else if (arg === '--timeout') opts.timeout = Number(next());
    else if (arg === '--check-urls') opts.checkUrls = true;
    else if (arg === '--out') opts.out = next();
    else if (arg === '-h' || arg === '--help') {
      printHelp();
      process.exit(0);
    } else {
      throw new Error(`Unknown option: ${arg} (try --help)`);
    }
  }
  if (!opts.relays.length) opts.relays = DEFAULT_RELAYS;
  for (const key of ['pages', 'limit', 'timeout']) {
    if (!Number.isInteger(opts[key]) || opts[key] < 1) throw new Error(`--${key} must be a positive whole number`);
  }
  return opts;
}

/** Send one REQ to a relay and collect events until EOSE, a timeout, or an error. */
function queryRelay(url, filter, timeoutMs) {
  return new Promise((resolve) => {
    const events = [];
    let finished = false;
    let socket;
    const finish = (error) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      try { socket?.close(); } catch { /* already closed */ }
      resolve({ url, events, error: error ? String(error) : undefined });
    };
    const timer = setTimeout(() => finish('timed out'), timeoutMs);
    try {
      socket = new WebSocket(url);
    } catch (error) {
      finish(error);
      return;
    }
    socket.onopen = () => socket.send(JSON.stringify(['REQ', 'scan', filter]));
    socket.onmessage = (message) => {
      let data;
      try { data = JSON.parse(String(message.data)); } catch { return; }
      if (!Array.isArray(data)) return;
      if (data[0] === 'EVENT' && data[1] === 'scan' && data[2]) events.push(data[2]);
      else if (data[0] === 'EOSE') finish();
      else if (data[0] === 'CLOSED') finish(data[2] || 'closed by relay');
    };
    socket.onerror = () => finish('connection error');
    socket.onclose = () => finish();
  });
}

/** Page backwards through a relay's events so older tracks are included too. */
async function scanRelay(url, opts) {
  const events = [];
  let until;
  let error;
  for (let page = 0; page < opts.pages; page++) {
    const filter = { kinds: KINDS, limit: opts.limit, ...(until ? { until } : {}) };
    const result = await queryRelay(url, filter, opts.timeout);
    if (result.error && !result.events.length) {
      error = result.error;
      break;
    }
    if (!result.events.length) break;
    events.push(...result.events);
    until = Math.min(...result.events.map((event) => event.created_at)) - 1;
  }
  return { url, events, error };
}

const tagValue = (event, name) => event.tags.find((tag) => tag[0] === name)?.[1];

function lyricsTagValue(event) {
  const value = event.tags.find((tag) => tag[0] === 'lyrics' && tag[1]?.trim())?.[1];
  return value?.trim();
}

/** Guess the lyrics format so you can see at a glance what Ostrify will need to handle. */
function classifyLyrics(value) {
  if (/^https?:\/\//i.test(value)) {
    const ext = /\.(lrc|srt|vtt|json|txt)(?:[?#]|$)/i.exec(value)?.[1];
    return ext ? `URL (.${ext.toLowerCase()})` : 'URL (no extension)';
  }
  if (/^\[\d{1,3}:\d{2}/m.test(value)) return 'inline LRC (synced)';
  if (value.includes('-->')) return 'inline SRT/WebVTT (synced)';
  return 'inline plain text';
}

/** Lyrics written into `content`, which Ostrify does not read yet. */
function hasLyricsInContent(event) {
  return /^\s*\[\d{1,3}:\d{2}/m.test(event.content) || /\[(verse|chorus|intro|bridge|outro)\b/i.test(event.content);
}

async function checkUrl(url) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(8000), redirect: 'follow' });
    await response.body?.cancel();
    return response.ok ? `reachable (HTTP ${response.status})` : `HTTP ${response.status}`;
  } catch (error) {
    return `unreachable (${error.cause?.code ?? error.name})`;
  }
}

function addressOf(event) {
  return `${event.kind}:${event.pubkey}:${tagValue(event, 'd') ?? ''}`;
}

async function main() {
  if (typeof WebSocket === 'undefined') {
    throw new Error('This script needs Node 22 or newer (built-in WebSocket). Check with: node -v');
  }
  const opts = parseArgs(process.argv.slice(2));
  console.log(`Scanning ${opts.relays.length} relay(s) for kinds ${KINDS.join(', ')}...`);

  const scans = await Promise.all(opts.relays.map((url) => scanRelay(url, opts)));

  // Deduplicate addressable events: keep the newest version of each track, and remember which relays had it.
  const tracks = new Map();
  const relaysByAddress = new Map();
  for (const scan of scans) {
    for (const event of scan.events) {
      if (!KINDS.includes(event.kind)) continue;
      const key = addressOf(event);
      const existing = tracks.get(key);
      if (!existing || event.created_at > existing.created_at) tracks.set(key, event);
      if (!relaysByAddress.has(key)) relaysByAddress.set(key, new Set());
      relaysByAddress.get(key).add(scan.url);
    }
  }

  const matches = [];
  for (const [key, event] of tracks) {
    const lyrics = lyricsTagValue(event);
    const contentLyrics = hasLyricsInContent(event);
    if (!lyrics && !contentLyrics) continue;
    matches.push({
      kind: event.kind,
      title: tagValue(event, 'title') ?? '(untitled)',
      artist: tagValue(event, 'artist') ?? '',
      eventId: event.id,
      address: key,
      pubkey: event.pubkey,
      audioUrl: tagValue(event, 'url') ?? tagValue(event, 'media') ?? tagValue(event, 'stream_url') ?? null,
      lyricsTag: lyrics ?? null,
      lyricsFormat: lyrics ? classifyLyrics(lyrics) : null,
      lyricsPreview: lyrics ? lyrics.replace(/\s+/g, ' ').slice(0, 100) : null,
      lyricsInContent: contentLyrics,
      relays: [...relaysByAddress.get(key)],
      urlStatus: null,
    });
  }

  if (opts.checkUrls) {
    for (const match of matches) {
      const url = match.lyricsTag && /^https?:\/\//i.test(match.lyricsTag) ? match.lyricsTag : null;
      if (url) match.urlStatus = await checkUrl(url);
    }
  }

  matches.sort((a, b) => Number(!!b.lyricsTag) - Number(!!a.lyricsTag) || a.title.localeCompare(b.title));

  console.log('');
  console.log(`Relays: ${scans.length}. Unique tracks seen: ${tracks.size}. With lyrics tag: ${matches.filter((m) => m.lyricsTag).length}. With lyrics in content only: ${matches.filter((m) => !m.lyricsTag).length}.`);
  for (const scan of scans) {
    if (scan.error) console.log(`  ! ${scan.url}: ${scan.error}`);
  }
  console.log('');

  for (const match of matches) {
    console.log(`[kind ${match.kind}] ${match.title}${match.artist ? ` - ${match.artist}` : ''}`);
    if (match.lyricsTag) {
      console.log(`  lyrics tag: ${match.lyricsFormat}${match.urlStatus ? ` | ${match.urlStatus}` : ''}`);
      console.log(`  preview:    ${match.lyricsPreview}`);
    } else {
      console.log('  lyrics:     in event content only (Ostrify does not read this yet)');
    }
    console.log(`  event id:   ${match.eventId}`);
    console.log(`  address:    ${match.address}`);
    console.log(`  relays:     ${match.relays.join(', ')}`);
    console.log('');
  }

  writeFileSync(opts.out, JSON.stringify(matches, null, 2));
  console.log(`Wrote ${matches.length} match(es) to ${opts.out}`);
}

main().catch((error) => {
  console.error(`Error: ${error.message}`);
  process.exit(1);
});
