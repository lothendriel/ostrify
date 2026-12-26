/** Lyrics parsing for Nostr tracks and podcast-style transcripts. Text from events is untrusted: it is only ever rendered as React text. */

export interface LyricLine {
  /** Start time in seconds. Undefined for unsynced lines. */
  time?: number;
  text: string;
}

export interface ParsedLyrics {
  /** True when every line has a start time, so the current line can be highlighted. */
  synced: boolean;
  lines: LyricLine[];
}

/** Lyrics larger than this are ignored to keep the browser responsive. */
export const MAX_LYRICS_LENGTH = 200_000;
/** A lyrics or transcript download is cut off beyond this many bytes, before it is decoded. */
export const MAX_LYRICS_BYTES = 1_000_000;

const LRC_STAMP = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
const CUE_TIME = /(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{1,3})/;
// Tags such as <v Speaker>, <c>, and inline word timestamps <00:12.00>. Plain "<3" is kept.
const MARKUP = /<\/?[a-z][^>]*>|<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>/gi;

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function cleanText(value: string): string {
  return value
    .replace(MARKUP, "")
    .split("\n")
    .map((line) => line.trim())
    .join("\n")
    .trim();
}

function fractionToSeconds(digits: string | undefined): number {
  if (!digits) return 0;
  return Number(digits) / 10 ** digits.length;
}

function byTime(a: LyricLine, b: LyricLine): number {
  return (a.time ?? 0) - (b.time ?? 0);
}

/** Drop repeated blank lines and leading/trailing blanks from unsynced text. */
function plainLines(raw: string): LyricLine[] {
  const out: LyricLine[] = [];
  for (const line of raw.split("\n")) {
    const text = line.trim();
    if (!text && (out.length === 0 || out[out.length - 1].text === "")) continue;
    out.push({ text });
  }
  while (out.length && out[out.length - 1].text === "") out.pop();
  return out;
}

function parseLrc(raw: string): ParsedLyrics {
  // The offset applies to the whole file, wherever its header line appears.
  const shift = /^\s*\[offset:\s*([+-]?\d+)\s*\]\s*$/im.exec(raw);
  // LRC offsets are in milliseconds; a positive value shows lyrics earlier.
  const offset = shift ? Number(shift[1]) / 1000 : 0;
  const lines: LyricLine[] = [];
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (/^\[[a-z]+:/i.test(trimmed) && !/^\[\d/.test(trimmed)) continue;
    const stamps = [...trimmed.matchAll(LRC_STAMP)];
    if (!stamps.length) continue;
    const text = cleanText(trimmed.replace(/\[[^\]]*\]/g, ""));
    for (const stamp of stamps) {
      const seconds = Number(stamp[1]) * 60 + Number(stamp[2]) + fractionToSeconds(stamp[3]);
      lines.push({ time: Math.max(0, seconds - offset), text });
    }
  }
  if (!lines.length) return { synced: false, lines: [] };
  return { synced: true, lines: lines.sort(byTime) };
}

function parseCues(raw: string): ParsedLyrics {
  const lines: LyricLine[] = [];
  for (const block of raw.split(/\n{2,}/)) {
    const blockLines = block.split("\n");
    const arrow = blockLines.findIndex((line) => line.includes("-->"));
    if (arrow < 0) continue;
    const start = CUE_TIME.exec(blockLines[arrow]);
    if (!start) continue;
    const seconds = Number(start[1] ?? 0) * 3600 + Number(start[2]) * 60 + Number(start[3]) + fractionToSeconds(start[4]);
    const text = cleanText(blockLines.slice(arrow + 1).join("\n"));
    if (text) lines.push({ time: seconds, text });
  }
  if (!lines.length) return { synced: false, lines: [] };
  return { synced: true, lines: lines.sort(byTime) };
}

/** Podcasting 2.0 JSON transcripts: { "segments": [{ "startTime", "body" }] }. */
function parseTranscriptJson(raw: string): ParsedLyrics | undefined {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!isRecord(data) || !Array.isArray(data.segments)) return undefined;
  const lines: LyricLine[] = [];
  for (const segment of data.segments) {
    if (!isRecord(segment) || typeof segment.body !== "string") continue;
    const text = cleanText(segment.body);
    if (!text) continue;
    const time = typeof segment.startTime === "number" && Number.isFinite(segment.startTime) ? Math.max(0, segment.startTime) : undefined;
    lines.push({ time, text });
  }
  if (!lines.length) return { synced: false, lines: [] };
  const synced = lines.every((line) => line.time !== undefined);
  return { synced, lines: synced ? lines.sort(byTime) : lines.map(({ text }) => ({ text })) };
}

/** Parse LRC, SRT, WebVTT, JSON transcripts, or plain text. Unrecognised HTML is ignored. */
export function parseLyrics(input: string): ParsedLyrics {
  const raw = input.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").slice(0, MAX_LYRICS_LENGTH).trim();
  if (!raw || /^\s*</.test(raw)) return { synced: false, lines: [] };
  if (/^WEBVTT/.test(raw) || raw.includes("-->")) return parseCues(raw);
  if (raw.startsWith("{")) {
    const json = parseTranscriptJson(raw);
    if (json) return json;
  }
  // LRC files may start with metadata headers such as [ar:Artist] before the first timestamp.
  if (/^\[\d{1,3}:\d{1,2}/m.test(raw) || /^\[[a-z]+:[^\]]*\]\s*$/im.test(raw)) {
    const lrc = parseLrc(raw);
    if (lrc.lines.length) return lrc;
  }
  return { synced: false, lines: plainLines(raw) };
}

// Section labels common in lyric sheets, e.g. "[Chorus]", "[Verse 1]", "[Final Chorus]".
const SECTION_LABEL = /^\s*\[(?:intro|verse|chorus|pre-?chorus|bridge|outro|hook|refrain|interlude|break|building|drop|final chorus|instrumental|spoken)(?:\s+\d+)?\]\s*$/i;

/**
 * Lyrics found in a Nostr event's `content`. Only accepted when the text has at least two
 * section labels, so descriptions, credits, and show notes are never shown as lyrics.
 */
export function lyricsFromContent(content: string): ParsedLyrics | undefined {
  const raw = content.replace(/\r\n?/g, "\n").slice(0, MAX_LYRICS_LENGTH).trim();
  if (!raw) return undefined;
  const labels = raw.split("\n").filter((line) => SECTION_LABEL.test(line)).length;
  if (labels < 2) return undefined;
  const lines = plainLines(raw);
  return lines.length ? { synced: false, lines } : undefined;
}

/** Index of the line that should be highlighted at `position` seconds, or -1 before the first line. */
export function activeLyricIndex(lines: LyricLine[], position: number): number {
  let low = 0;
  let high = lines.length - 1;
  let found = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if ((lines[mid].time ?? 0) <= position) {
      found = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return found;
}

/** Format an LRC-style timestamp for display, e.g. 75.5 -> "1:15.50". */
export function formatLyricTime(seconds: number | undefined): string {
  if (seconds === undefined || !Number.isFinite(seconds)) return "";
  const total = Math.max(0, seconds);
  const minutes = Math.floor(total / 60);
  const rest = (total % 60).toFixed(2).padStart(5, "0");
  return `${minutes}:${rest}`;
}
