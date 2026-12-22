import { beforeEach, describe, expect, it } from "vitest";
import { metadataFromFileName, readLocalAudioTags } from "@/lib/localMusicMetadata";
import { isSupportedLocalAudioFile, localAudioFingerprint, localRecordToTrack, type LocalTrackRecord } from "@/lib/localMusic";
import { isLocalTrack, localTrackId } from "@/lib/music";
import { readLocalSnapshot } from "@/lib/deviceSync";
import { liveStateFromPlayer } from "@/lib/deviceLive";

const encoder = new TextEncoder();
type Bytes = Uint8Array<ArrayBuffer>;

function concat(...chunks: Bytes[]): Bytes {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

function u32be(value: number): Bytes {
  return new Uint8Array([(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff]);
}

function u32le(value: number): Bytes {
  return new Uint8Array([value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff]);
}

function synchsafe(value: number): Bytes {
  return new Uint8Array([(value >>> 21) & 0x7f, (value >>> 14) & 0x7f, (value >>> 7) & 0x7f, value & 0x7f]);
}

function ascii(value: string): Bytes {
  return encoder.encode(value);
}

const JPEG: Bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);

function id3Frame(id: string, payload: Bytes): Bytes {
  return concat(ascii(id), u32be(payload.length), new Uint8Array([0, 0]), payload);
}

function textFrame(id: string, text: string): Bytes {
  return id3Frame(id, concat(new Uint8Array([3]), encoder.encode(text)));
}

function buildId3(tags: { title?: string; artist?: string; album?: string; track?: string; artwork?: boolean }): Blob {
  const frames: Bytes[] = [];
  if (tags.title) frames.push(textFrame("TIT2", tags.title));
  if (tags.artist) frames.push(textFrame("TPE1", tags.artist));
  if (tags.album) frames.push(textFrame("TALB", tags.album));
  if (tags.track) frames.push(textFrame("TRCK", tags.track));
  if (tags.artwork) {
    const apic = concat(new Uint8Array([3]), ascii("image/jpeg\0"), new Uint8Array([3]), new Uint8Array([0]), JPEG);
    frames.push(id3Frame("APIC", apic));
  }
  const body = concat(...frames);
  return new Blob([concat(ascii("ID3"), new Uint8Array([3, 0, 0]), synchsafe(body.length), body)], { type: "audio/mpeg" });
}

function vorbisComment(comments: string[]): Bytes {
  const vendor = ascii("Ostrify test");
  const parts: Bytes[] = [u32le(vendor.length), vendor, u32le(comments.length)];
  for (const comment of comments) {
    const bytes = encoder.encode(comment);
    parts.push(u32le(bytes.length), bytes);
  }
  return concat(...parts);
}

function buildFlac(comments: string[]): Blob {
  const block = vorbisComment(comments);
  const header = new Uint8Array([0x84, (block.length >>> 16) & 0xff, (block.length >>> 8) & 0xff, block.length & 0xff]);
  return new Blob([concat(ascii("fLaC"), header, block)], { type: "audio/flac" });
}

function buildOpus(comments: string[]): Blob {
  return new Blob([concat(ascii("OggS"), new Uint8Array(20), ascii("OpusHead"), new Uint8Array(8), ascii("OpusTags"), vorbisComment(comments))], { type: "audio/ogg" });
}

/** MP4 atom types are four raw Latin-1 bytes, not UTF-8 (© is a single 0xA9 byte). */
function fourCC(value: string): Bytes {
  const out = new Uint8Array(4);
  for (let i = 0; i < 4; i++) out[i] = value.charCodeAt(i) & 0xff;
  return out;
}

function atom(type: string, ...payload: Bytes[]): Bytes {
  const body = concat(...payload);
  return concat(u32be(8 + body.length), fourCC(type), body);
}

function dataAtom(typeIndicator: number, payload: Bytes): Bytes {
  return atom("data", u32be(typeIndicator), u32be(0), payload);
}

function buildMp4(): Blob {
  const ilst = atom("ilst",
    atom("\u00a9nam", dataAtom(1, encoder.encode("MP4 Title"))),
    atom("\u00a9ART", dataAtom(1, encoder.encode("MP4 Artist"))),
    atom("\u00a9alb", dataAtom(1, encoder.encode("MP4 Album"))),
    atom("trkn", dataAtom(0, new Uint8Array([0, 0, 0, 7, 0, 12, 0, 0]))),
    atom("covr", dataAtom(13, JPEG)),
  );
  const meta = atom("meta", new Uint8Array([0, 0, 0, 0]), ilst);
  return new Blob([concat(atom("ftyp", ascii("M4A ")), atom("moov", atom("udta", meta)))], { type: "audio/mp4" });
}

describe("readLocalAudioTags", () => {
  it("reads ID3v2 text tags and artwork", async () => {
    const tags = await readLocalAudioTags(buildId3({ title: "Song", artist: "Artist", album: "Record", track: "4/12", artwork: true }), "track.mp3");
    expect(tags.title).toBe("Song");
    expect(tags.artist).toBe("Artist");
    expect(tags.album).toBe("Record");
    expect(tags.trackNumber).toBe(4);
    expect(tags.artwork?.type).toBe("image/jpeg");
  });

  it("reads FLAC Vorbis comments", async () => {
    const tags = await readLocalAudioTags(buildFlac(["TITLE=Flac Song", "ARTIST=Flac Artist", "ALBUM=Flac Album", "TRACKNUMBER=9"]), "track.flac");
    expect(tags).toMatchObject({ title: "Flac Song", artist: "Flac Artist", album: "Flac Album", trackNumber: 9 });
  });

  it("reads OGG Opus Vorbis comments", async () => {
    const tags = await readLocalAudioTags(buildOpus(["TITLE=Opus Song", "ARTIST=Opus Artist"]), "track.opus");
    expect(tags.title).toBe("Opus Song");
    expect(tags.artist).toBe("Opus Artist");
  });

  it("reads MP4 metadata atoms and cover art", async () => {
    const tags = await readLocalAudioTags(buildMp4(), "track.m4a");
    expect(tags).toMatchObject({ title: "MP4 Title", artist: "MP4 Artist", album: "MP4 Album", trackNumber: 7 });
    expect(tags.artwork?.type).toBe("image/jpeg");
  });

  it("returns an empty object for malformed or unsupported data", async () => {
    expect(await readLocalAudioTags(new Blob([new Uint8Array([1, 2, 3])]), "notes.txt")).toEqual({});
    expect(await readLocalAudioTags(new Blob([ascii("ID3"), new Uint8Array([9, 0, 0, 0x7f, 0x7f, 0x7f, 0x7f])]), "broken.mp3")).toEqual({});
  });
});

describe("metadataFromFileName", () => {
  it("splits artist and title", () => {
    expect(metadataFromFileName("Artist Name - Song Title.mp3")).toEqual({ artist: "Artist Name", title: "Song Title", trackNumber: undefined });
  });

  it("removes a leading track number and underscores", () => {
    expect(metadataFromFileName("02_-_My_Song.flac")).toEqual({ artist: undefined, title: "My Song", trackNumber: 2 });
  });

  it("keeps a plain filename as the title", () => {
    expect(metadataFromFileName("demo.wav")).toEqual({ artist: undefined, title: "demo", trackNumber: undefined });
  });
});

describe("local track helpers", () => {
  const record: LocalTrackRecord = {
    id: "abc-123",
    title: "Local Song",
    artist: "Local Artist",
    album: "Local Album",
    duration: 180,
    mimeType: "audio/mpeg",
    fileName: "Local Artist - Local Song.mp3",
    size: 1234,
    fingerprint: "fp",
    hasArtwork: false,
    addedAt: 1_700_000_000_000,
  };

  it("converts a stored record into a local Track with no public identity", () => {
    const track = localRecordToTrack(record);
    expect(track).toMatchObject({
      id: "local:abc-123",
      localId: "abc-123",
      source: "local",
      url: "local:abc-123",
      title: "Local Song",
      artist: "Local Artist",
      album: "Local Album",
      pubkey: "",
      kind: "music",
    });
    expect(isLocalTrack(track)).toBe(true);
    expect(localTrackId(track)).toBe("abc-123");
    expect(isLocalTrack({ source: "wavlake" })).toBe(false);
  });

  it("accepts audio extensions and rejects unrelated files", () => {
    expect(isSupportedLocalAudioFile({ name: "song.flac", type: "" })).toBe(true);
    expect(isSupportedLocalAudioFile({ name: "mystery", type: "audio/mpeg" })).toBe(true);
    expect(isSupportedLocalAudioFile({ name: "cover.jpg", type: "image/jpeg" })).toBe(false);
  });

  it("fingerprints by relative path, size and modification time", () => {
    const file = { name: "song.mp3", size: 10, lastModified: 123, webkitRelativePath: "Album/song.mp3" };
    expect(localAudioFingerprint(file)).toBe("Album/song.mp3\u000010\u0000123");
    expect(localAudioFingerprint({ ...file, webkitRelativePath: "Other/song.mp3" })).not.toBe(localAudioFingerprint(file));
  });
});

describe("device sync excludes local tracks", () => {
  const online = { id: "online", url: "https://example.com/a.mp3", source: "wavlake", title: "Online", pubkey: "", kind: "music", topics: [], createdAt: 1 };
  const secondOnline = { ...online, id: "online-2", url: "https://example.com/b.mp3", title: "Online 2" };
  const local = { id: "local:abc", localId: "abc", url: "local:abc", source: "local", title: "Local", pubkey: "", kind: "music", topics: [], createdAt: 1 };

  beforeEach(() => {
    localStorage.clear();
  });

  it("removes local queue entries and adjusts an online active index", () => {
    localStorage.setItem("ostrify-player-state:owner", JSON.stringify({ queue: [local, online, local, secondOnline], index: 1, progress: 0 }));
    localStorage.setItem("ostrify-player-history:owner", JSON.stringify([local, online]));
    const snapshot = readLocalSnapshot("owner");
    expect(snapshot.player).toMatchObject({ queue: [online, secondOnline], index: 0 });
    expect(snapshot.history).toEqual([online]);
  });

  it("continues paused at the next shared track when the active track is local", () => {
    localStorage.setItem("ostrify-player-state:owner", JSON.stringify({ queue: [online, local, secondOnline], index: 1, progress: 42, isPlaying: true }));
    const snapshot = readLocalSnapshot("owner");
    expect(snapshot.player).toMatchObject({ queue: [secondOnline], index: 0, progress: 0, isPlaying: false });
  });

  it("keeps local files out of live playback state", () => {
    const state = liveStateFromPlayer({
      queue: [online, local, secondOnline] as never,
      index: 2,
      progress: 12,
      isPlaying: false,
      shuffle: false,
      repeat: "off",
      getPlaybackElement: () => null,
    }, 1000);
    expect(state.queue.map(item => (item as { id: string }).id)).toEqual(["online", "online-2"]);
    expect(state.index).toBe(1);
  });
});
