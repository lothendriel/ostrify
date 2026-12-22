/**
 * Lightweight, dependency-free tag reader for local audio files.
 *
 * Only the common metadata tags are read: title, artist, album, track number and embedded
 * cover art. Unsupported or malformed tags are ignored, and the caller falls back to the
 * file name. The file is read in bounded slices so importing a large FLAC or MP4 does not
 * load the whole recording into memory.
 */

export interface LocalAudioTags {
  title?: string;
  artist?: string;
  album?: string;
  trackNumber?: number;
  artwork?: Blob;
}

const MAX_TAG_BYTES = 12 * 1024 * 1024;
const MAX_ARTWORK_BYTES = 5 * 1024 * 1024;
const MAX_OGG_SCAN_BYTES = 512 * 1024;

function ascii(bytes: Uint8Array, start: number, length: number): string {
  let out = "";
  const end = Math.min(bytes.length, start + length);
  for (let i = start; i < end; i++) out += String.fromCharCode(bytes[i]);
  return out;
}

function readU16BE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] << 8) | bytes[offset + 1];
}

function readU24BE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] << 16) | (bytes[offset + 1] << 8) | bytes[offset + 2];
}

function readU32BE(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
}

function readU32LE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;
}

function readSynchsafe(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] & 0x7f) << 21) | ((bytes[offset + 1] & 0x7f) << 14) | ((bytes[offset + 2] & 0x7f) << 7) | (bytes[offset + 3] & 0x7f);
}

function decodeUtf8(bytes: Uint8Array): string {
  return new TextDecoder("utf-8").decode(bytes);
}

function decodeText(bytes: Uint8Array, encoding: number): string {
  let text: string;
  try {
    if (encoding === 0) text = new TextDecoder("windows-1252").decode(bytes);
    else if (encoding === 1) {
      // UTF-16 with BOM. Default to little-endian when the BOM is missing.
      const littleEndian = bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe;
      const bigEndian = bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff;
      const body = littleEndian || bigEndian ? bytes.subarray(2) : bytes;
      text = new TextDecoder(littleEndian || !bigEndian ? "utf-16le" : "utf-16be").decode(body);
    } else if (encoding === 2) text = new TextDecoder("utf-16be").decode(bytes);
    else text = decodeUtf8(bytes);
  } catch {
    text = decodeUtf8(bytes);
  }
  return text.replace(/\0+$/g, "").replace(/^\uFEFF/, "").trim();
}

function parsePositiveInt(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const match = /(\d{1,4})/.exec(value);
  const parsed = match ? Number(match[1]) : NaN;
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

function imageBlob(bytes: Uint8Array, declaredMime?: string): Blob | undefined {
  if (!bytes.length || bytes.length > MAX_ARTWORK_BYTES) return undefined;
  let mime = declaredMime && /^image\/[a-z0-9.+-]+$/i.test(declaredMime) ? declaredMime.toLowerCase() : undefined;
  if (!mime) {
    if (bytes[0] === 0xff && bytes[1] === 0xd8) mime = "image/jpeg";
    else if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) mime = "image/png";
    else if (ascii(bytes, 0, 3) === "GIF") mime = "image/gif";
    else if (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "WEBP") mime = "image/webp";
  }
  if (!mime) return undefined;
  // Copy into a standalone buffer: the source view may cover a much larger tag block.
  return new Blob([bytes.slice()], { type: mime });
}

function readNullTerminated(bytes: Uint8Array, start: number, encoding: number): { text: string; end: number } {
  let end = start;
  if (encoding === 1 || encoding === 2) {
    while (end + 1 < bytes.length) {
      if (bytes[end] === 0 && bytes[end + 1] === 0) break;
      end += 2;
    }
    return { text: decodeText(bytes.subarray(start, end), encoding), end: Math.min(bytes.length, end + 2) };
  }
  while (end < bytes.length && bytes[end] !== 0) end++;
  return { text: decodeText(bytes.subarray(start, end), encoding), end: Math.min(bytes.length, end + 1) };
}

function parseId3(file: Blob): Promise<LocalAudioTags> {
  return (async () => {
    const header = new Uint8Array(await file.slice(0, 10).arrayBuffer());
    if (header.length < 10 || ascii(header, 0, 3) !== "ID3") return {};
    const version = header[3];
    if (version < 2 || version > 4) return {};
    const flags = header[5];
    const tagSize = readSynchsafe(header, 6);
    const end = Math.min(file.size, 10 + tagSize, MAX_TAG_BYTES);
    if (end <= 10) return {};
    const bytes = new Uint8Array(await file.slice(0, end).arrayBuffer());
    const tags: LocalAudioTags = {};
    let offset = 10;

    // Extended header is not needed for the tags read here, but skip it so frame parsing stays aligned.
    if (flags & 0x40) {
      if (version === 3 && offset + 4 <= bytes.length) offset += 4 + readU32BE(bytes, offset);
      else if (version === 4 && offset + 4 <= bytes.length) offset += Math.max(4, readSynchsafe(bytes, offset));
      else offset += 4;
    }

    while (offset + (version === 2 ? 6 : 10) <= bytes.length) {
      const idLength = version === 2 ? 3 : 4;
      const frameId = ascii(bytes, offset, idLength);
      if (!/^[A-Z0-9]{3,4}$/.test(frameId)) break;
      const headerLength = idLength === 3 ? 6 : 10;
      const frameSize = idLength === 3
        ? readU24BE(bytes, offset + 3)
        : version === 4
          ? readSynchsafe(bytes, offset + 4)
          : readU32BE(bytes, offset + 4);
      offset += headerLength;
      if (frameSize <= 0 || offset + frameSize > bytes.length) break;
      const frame = bytes.subarray(offset, offset + frameSize);
      if (frameId === "TIT2" || frameId === "TT2") tags.title = decodeText(frame.subarray(1), frame[0]) || tags.title;
      else if (frameId === "TPE1" || frameId === "TP1") tags.artist = decodeText(frame.subarray(1), frame[0]) || tags.artist;
      else if (frameId === "TALB" || frameId === "TAL") tags.album = decodeText(frame.subarray(1), frame[0]) || tags.album;
      else if (frameId === "TRCK" || frameId === "TRK") tags.trackNumber = parsePositiveInt(decodeText(frame.subarray(1), frame[0])) ?? tags.trackNumber;
      else if ((frameId === "APIC" || frameId === "PIC") && !tags.artwork) {
        const encoding = frame[0];
        if (frameId === "APIC") {
          let cursor = 1;
          let mime = "";
          while (cursor < frame.length && frame[cursor] !== 0) { mime += String.fromCharCode(frame[cursor]); cursor++; }
          cursor++; // NUL after MIME type
          cursor++; // picture type
          const description = readNullTerminated(frame, cursor, encoding);
          const artwork = imageBlob(frame.subarray(description.end), mime || undefined);
          if (artwork) tags.artwork = artwork;
        } else if (frame.length > 6) {
          let cursor = 1;
          const format = ascii(frame, cursor, 3).toUpperCase();
          cursor += 3;
          cursor++; // picture type
          const description = readNullTerminated(frame, cursor, encoding);
          const mime = format === "PNG" ? "image/png" : format === "JPG" ? "image/jpeg" : undefined;
          const artwork = imageBlob(frame.subarray(description.end), mime);
          if (artwork) tags.artwork = artwork;
        }
      }
      offset += frameSize;
    }
    return tags;
  })();
}

/** Parse a Vorbis comment sequence. Returns the tags and the end offset, or undefined if malformed. */
function parseVorbisComments(bytes: Uint8Array, start: number): { tags: LocalAudioTags; end: number } | undefined {
  let offset = start;
  if (offset + 4 > bytes.length) return undefined;
  const vendorLength = readU32LE(bytes, offset);
  offset += 4 + vendorLength;
  if (offset + 4 > bytes.length) return undefined;
  const count = readU32LE(bytes, offset);
  offset += 4;
  if (count > 4096) return undefined;
  const tags: LocalAudioTags = {};
  let coverArt: { data: Uint8Array; mime?: string } | undefined;
  for (let i = 0; i < count && offset + 4 <= bytes.length; i++) {
    const length = readU32LE(bytes, offset);
    offset += 4;
    if (offset + length > bytes.length) break;
    const comment = decodeUtf8(bytes.subarray(offset, offset + length));
    offset += length;
    const equals = comment.indexOf("=");
    if (equals <= 0) continue;
    const key = comment.slice(0, equals).toUpperCase();
    const value = comment.slice(equals + 1).trim();
    if (!value) continue;
    if (key === "TITLE" && !tags.title) tags.title = value;
    else if (key === "ARTIST" && !tags.artist) tags.artist = value;
    else if (key === "ALBUMARTIST" && !tags.artist) tags.artist = value;
    else if (key === "ALBUM" && !tags.album) tags.album = value;
    else if (key === "TRACKNUMBER") tags.trackNumber ??= parsePositiveInt(value);
    else if (key === "METADATA_BLOCK_PICTURE" && !tags.artwork && !coverArt) {
      const picture = decodeBase64Picture(value);
      if (picture) coverArt = picture;
    } else if (key === "COVERART" && !tags.artwork && !coverArt) {
      const picture = decodeBase64Bytes(value, MAX_ARTWORK_BYTES);
      if (picture) coverArt = { data: picture };
    } else if (key === "COVERARTMIME" && coverArt && !coverArt.mime) coverArt.mime = value;
  }
  if (coverArt) {
    const pictureTags = parseFlacPicture(coverArt.data);
    const artwork = pictureTags?.artwork ?? imageBlob(coverArt.data, coverArt.mime);
    if (artwork) tags.artwork = artwork;
  }
  return { tags, end: offset };
}

function decodeBase64Bytes(value: string, maxBytes: number): Uint8Array | undefined {
  if (!value || value.length > Math.ceil(maxBytes * 4 / 3) + 16) return undefined;
  try {
    const binary = atob(value);
    if (binary.length > maxBytes) return undefined;
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return undefined;
  }
}

function decodeBase64Picture(value: string): { data: Uint8Array; mime?: string } | undefined {
  const data = decodeBase64Bytes(value, MAX_ARTWORK_BYTES + 4096);
  return data ? { data } : undefined;
}

function parseFlacPicture(bytes: Uint8Array): LocalAudioTags | undefined {
  let offset = 0;
  if (offset + 8 > bytes.length) return undefined;
  offset += 4; // picture type
  const mimeLength = readU32BE(bytes, offset);
  offset += 4;
  if (offset + mimeLength > bytes.length) return undefined;
  const mime = ascii(bytes, offset, mimeLength);
  offset += mimeLength;
  if (offset + 4 > bytes.length) return undefined;
  const descriptionLength = readU32BE(bytes, offset);
  offset += 4 + descriptionLength;
  if (offset + 20 > bytes.length) return undefined;
  offset += 16; // width, height, depth, colors
  const dataLength = readU32BE(bytes, offset);
  offset += 4;
  if (offset + dataLength > bytes.length) return undefined;
  const artwork = imageBlob(bytes.subarray(offset, offset + dataLength), mime);
  return artwork ? { artwork } : undefined;
}

function parseFlac(file: Blob): Promise<LocalAudioTags> {
  return (async () => {
    const tags: LocalAudioTags = {};
    let offset = 4;
    for (let blocks = 0; blocks < 128 && offset + 4 <= file.size; blocks++) {
      const header = new Uint8Array(await file.slice(offset, offset + 4).arrayBuffer());
      if (header.length < 4) break;
      const last = (header[0] & 0x80) !== 0;
      const type = header[0] & 0x7f;
      const length = readU24BE(header, 1);
      const start = offset + 4;
      if (length > MAX_TAG_BYTES || start + length > file.size) break;
      if (type === 4 || type === 6) {
        const block = new Uint8Array(await file.slice(start, start + length).arrayBuffer());
        if (type === 4) {
          const parsed = parseVorbisComments(block, 0);
          if (parsed) {
            if (parsed.tags.title) tags.title = parsed.tags.title;
            if (parsed.tags.artist) tags.artist = parsed.tags.artist;
            if (parsed.tags.album) tags.album = parsed.tags.album;
            if (parsed.tags.trackNumber) tags.trackNumber = parsed.tags.trackNumber;
            if (parsed.tags.artwork) tags.artwork = parsed.tags.artwork;
          }
        } else if (!tags.artwork) {
          const picture = parseFlacPicture(block);
          if (picture?.artwork) tags.artwork = picture.artwork;
        }
      }
      offset = start + length;
      if (last) break;
    }
    return tags;
  })();
}

function findAscii(bytes: Uint8Array, needle: string, from = 0): number {
  const first = needle.charCodeAt(0);
  for (let i = from; i <= bytes.length - needle.length; i++) {
    if (bytes[i] !== first) continue;
    let match = true;
    for (let j = 1; j < needle.length; j++) {
      if (bytes[i + j] !== needle.charCodeAt(j)) { match = false; break; }
    }
    if (match) return i;
  }
  return -1;
}

function parseOgg(file: Blob): Promise<LocalAudioTags> {
  return (async () => {
    const end = Math.min(file.size, MAX_OGG_SCAN_BYTES);
    const bytes = new Uint8Array(await file.slice(0, end).arrayBuffer());
    let offset = -1;
    const opus = findAscii(bytes, "OpusTags");
    if (opus >= 0) offset = opus + "OpusTags".length;
    if (offset < 0) {
      const vorbis = findAscii(bytes, "vorbis");
      if (vorbis >= 1 && bytes[vorbis - 1] === 0x03) offset = vorbis + "vorbis".length;
    }
    if (offset < 0) return {};
    const parsed = parseVorbisComments(bytes, offset);
    return parsed?.tags ?? {};
  })();
}

function parseMp4(file: Blob): Promise<LocalAudioTags> {
  return (async () => {
    const moov = await findMp4Atom(file, "moov");
    if (!moov) return {};
    const length = Math.min(moov.size, MAX_TAG_BYTES);
    const bytes = new Uint8Array(await file.slice(moov.start, moov.start + length).arrayBuffer());
    const tags: LocalAudioTags = {};
    const visitList = (start: number, end: number, depth: number) => {
      if (depth > 8) return;
      let offset = start;
      while (offset + 8 <= end && offset < bytes.length) {
        let size = readU32BE(bytes, offset);
        const type = ascii(bytes, offset + 4, 4);
        let header = 8;
        if (size === 1) {
          if (offset + 16 > end || offset + 16 > bytes.length) break;
          const high = readU32BE(bytes, offset + 8);
          const low = readU32BE(bytes, offset + 12);
          size = high * 4294967296 + low;
          header = 16;
        } else if (size === 0) {
          size = end - offset;
        }
        if (size < header || offset + size > end || size > bytes.length) break;
        const bodyStart = offset + header;
        const bodyEnd = offset + size;
        if (type === "data") {
          // Handled by the parent tag atom below.
        } else if (type === "moov" || type === "udta" || type === "trak" || type === "mdia" || type === "minf" || type === "stbl") {
          visitList(bodyStart, bodyEnd, depth + 1);
        } else if (type === "meta") {
          visitList(Math.min(bodyEnd, bodyStart + 4), bodyEnd, depth + 1);
        } else if (type === "ilst") {
          visitList(bodyStart, bodyEnd, depth + 1);
        } else if ((type.length === 4 && type.charCodeAt(0) === 0xa9) || type === "aART" || type === "trkn" || type === "covr") {
          // An item atom inside ilst; its child data atom holds the value.
          let cursor = bodyStart;
          while (cursor + 8 <= bodyEnd && cursor + 8 <= bytes.length) {
            const childSize = readU32BE(bytes, cursor);
            const childType = ascii(bytes, cursor + 4, 4);
            if (childSize < 8 || cursor + childSize > bodyEnd || childSize > bytes.length) break;
            if (childType === "data" && cursor + 16 <= bodyEnd) {
              const payloadStart = cursor + 16;
              const payloadEnd = cursor + childSize;
              const payload = bytes.subarray(payloadStart, Math.min(payloadEnd, bytes.length));
              if (type === "covr" && !tags.artwork) {
                const dataType = readU32BE(bytes, cursor + 8);
                const artwork = imageBlob(payload, dataType === 13 ? "image/jpeg" : dataType === 14 ? "image/png" : undefined);
                if (artwork) tags.artwork = artwork;
              } else if (type === "trkn") {
                if (payload.length >= 4) tags.trackNumber = readU16BE(payload, 2) || tags.trackNumber;
              } else if (type.charCodeAt(0) === 0xa9 || type === "aART") {
                const text = decodeUtf8(payload).trim();
                if (text) {
                  if (type === "\u00a9nam") tags.title = text;
                  else if (type === "\u00a9ART" || type === "aART") tags.artist ??= text;
                  else if (type === "\u00a9alb") tags.album = text;
                }
              }
            }
            cursor += childSize;
          }
        } else {
          // Other item atoms inside ilst use the same parent/child shape as above.
          if (type.charCodeAt(0) === 0xa9 || type === "aART" || type === "trkn" || type === "covr") {
            visitList(bodyStart, bodyEnd, depth + 1);
          }
        }
        offset = bodyEnd;
      }
    };
    visitList(0, bytes.length, 0);
    return tags;
  })();
}

async function findMp4Atom(file: Blob, wanted: string): Promise<{ start: number; size: number } | undefined> {
  let offset = 0;
  for (let atoms = 0; atoms < 4096 && offset + 8 <= file.size; atoms++) {
    const header = new Uint8Array(await file.slice(offset, offset + 16).arrayBuffer());
    if (header.length < 8) return undefined;
    const type = ascii(header, 4, 4);
    let size = readU32BE(header, 0);
    let headerLength = 8;
    if (size === 1) {
      if (header.length < 16) return undefined;
      size = readU32BE(header, 8) * 4294967296 + readU32BE(header, 12);
      headerLength = 16;
    } else if (size === 0) {
      size = file.size - offset;
    }
    if (size < headerLength || offset + size > file.size) return undefined;
    if (type === wanted) return { start: offset, size };
    offset += size;
  }
  return undefined;
}

/** Read the supported metadata tags from an audio Blob. Never throws for malformed tags. */
export async function readLocalAudioTags(file: Blob, fileName: string): Promise<LocalAudioTags> {
  try {
    const head = new Uint8Array(await file.slice(0, 16).arrayBuffer());
    const lower = fileName.toLowerCase();
    let tags: LocalAudioTags = {};
    if (ascii(head, 0, 3) === "ID3") tags = await parseId3(file);
    else if (ascii(head, 0, 4) === "fLaC") tags = await parseFlac(file);
    else if (ascii(head, 0, 4) === "OggS") tags = await parseOgg(file);
    else if (ascii(head, 4, 4) === "ftyp" || lower.endsWith(".m4a") || lower.endsWith(".mp4")) tags = await parseMp4(file);
    else if (lower.endsWith(".mp3")) tags = await parseId3(file);
    return tags;
  } catch {
    return {};
  }
}

export interface ParsedLocalFileName {
  title: string;
  artist?: string;
  trackNumber?: number;
}

/** Derive a readable title/artist from a file name when no usable tags are present. */
export function metadataFromFileName(fileName: string): ParsedLocalFileName {
  const leaf = fileName.split(/[\\/]/).pop() ?? fileName;
  let base = leaf.replace(/\.[^.]+$/, "").trim();
  try { base = decodeURIComponent(base); } catch { /* Keep the literal name. */ }
  base = base.replace(/_/g, " ").replace(/\s+/g, " ").trim() || "Untitled track";

  let trackNumber: number | undefined;
  const leading = /^(\d{1,3})[\s._-]+(.+)$/.exec(base);
  if (leading && Number(leading[1]) > 0) {
    trackNumber = Number(leading[1]);
    base = leading[2].trim();
  }

  const separator = " - ";
  const splitIndex = base.indexOf(separator);
  if (splitIndex > 0 && splitIndex < base.length - separator.length) {
    const artist = base.slice(0, splitIndex).trim();
    const title = base.slice(splitIndex + separator.length).trim();
    if (artist && title) return { title, artist, trackNumber };
  }
  return { title: base, trackNumber };
}
