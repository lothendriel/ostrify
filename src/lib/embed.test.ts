import { describe, expect, it } from "vitest";
import { albumPagePath, embedAlbumPath, embedIframeSnippet, embedTrackUrl, trackFromEmbedParams } from "./embed";
import { decodeAudioDetailFallback } from "./audioDetail";
import type { Track } from "./music";

const track: Track = {
  id: "36787:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef:test-song",
  url: "https://example.com/audio/test-song.mp3",
  title: 'Test "Song" <Live>',
  artist: "Test Artist",
  pubkey: "a".repeat(64),
  kind: "music",
  topics: [],
  createdAt: 1700000000,
};

describe("embed helpers", () => {
  it("escapes quotes, angle brackets, and ampersands in iframe snippets", () => {
    const snippet = embedIframeSnippet({
      src: 'https://ostrify.studio314.us/embed/track?fallback=a&b="c"',
      title: 'A "Song" <Live>',
      height: 160,
    });

    expect(snippet).toContain('src="https://ostrify.studio314.us/embed/track?fallback=a&amp;b=&quot;c&quot;"');
    expect(snippet).toContain('title="A &quot;Song&quot; &lt;Live&gt; — Ostrify"');
    expect(snippet).not.toContain("<Live>");
  });

  it("builds the embed album path and the artist album page path", () => {
    expect(embedAlbumPath("npub123", "My Album", "album-1")).toBe("/embed/album/npub123?title=My+Album&albumId=album-1");
    expect(albumPagePath("npub123", "My Album", "album-1")).toBe("/artist/npub123/album?title=My+Album&albumId=album-1");
    expect(albumPagePath("npub123", "My Album")).toBe("/artist/npub123/album?title=My+Album");
  });

  it("packs track embed metadata into a decodable playable fallback", () => {
    const url = embedTrackUrl(track);
    expect(url).toBeDefined();

    const parsed = new URL(url!);
    expect(parsed.pathname).toBe("/embed/track");
    expect(parsed.searchParams.get("track")).toBe(track.id);

    const decoded = decodeAudioDetailFallback(parsed.searchParams.get("fallback"));
    expect(decoded).toMatchObject({
      id: track.id,
      url: track.url,
      title: track.title,
      artist: track.artist,
      kind: "music",
    });
  });

  it("parses audio-style query parameters into a playable track", () => {
    const parsed = trackFromEmbedParams(new URLSearchParams({
      track: "test",
      url: "https://example.com/audio/test.mp3",
      title: "Test Track",
      kind: "music",
      artist: "Test Artist",
    }));

    expect(parsed).toMatchObject({
      id: "test",
      url: "https://example.com/audio/test.mp3",
      title: "Test Track",
      kind: "music",
      artist: "Test Artist",
    });
  });

  it("parses supported sources, radio MIME type, and unknown sources", () => {
    const radio = trackFromEmbedParams(new URLSearchParams({
      track: "radio-browser:12345678-1234-1234-1234-123456789abc",
      url: "https://example.com/stream",
      title: "Station",
      kind: "music",
      source: "radio-browser",
      mimeType: "application/vnd.apple.mpegurl",
    }));
    expect(radio).toMatchObject({
      source: "radio-browser",
      mimeType: "application/vnd.apple.mpegurl",
    });

    const wavlake = trackFromEmbedParams(new URLSearchParams({
      track: "test",
      url: "https://example.com/audio/test.mp3",
      title: "Track",
      kind: "music",
      source: "wavlake",
    }));
    expect(wavlake).toMatchObject({ source: "wavlake", mimeType: undefined });

    const unknown = trackFromEmbedParams(new URLSearchParams({
      track: "test",
      url: "https://example.com/audio/test.mp3",
      title: "Track",
      kind: "music",
      source: "somewhere-else",
    }));
    expect(unknown?.source).toBeUndefined();
  });

  it("parses valid and invalid durations", () => {
    const valid = trackFromEmbedParams(new URLSearchParams({
      track: "test",
      url: "https://example.com/audio/test.mp3",
      title: "Track",
      kind: "music",
      duration: "123.5",
    }));
    expect(valid?.duration).toBe(123.5);

    const invalid = trackFromEmbedParams(new URLSearchParams({
      track: "test",
      url: "https://example.com/audio/test.mp3",
      title: "Track",
      kind: "music",
      duration: "not-a-duration",
    }));
    expect(invalid?.duration).toBeUndefined();
  });

  it("keeps HTTPS images and drops HTTP images", () => {
    const base = {
      track: "test",
      url: "https://example.com/audio/test.mp3",
      title: "Track",
      kind: "music",
    };

    const insecure = trackFromEmbedParams(new URLSearchParams({ ...base, image: "http://example.com/cover.jpg" }));
    expect(insecure?.image).toBeUndefined();

    const secure = trackFromEmbedParams(new URLSearchParams({ ...base, image: "https://example.com/cover.jpg" }));
    expect(secure?.image).toBe("https://example.com/cover.jpg");
  });

  it("normalizes valid pubkeys and empties invalid ones", () => {
    const valid = trackFromEmbedParams(new URLSearchParams({
      track: "test",
      url: "https://example.com/audio/test.mp3",
      title: "Track",
      kind: "music",
      pubkey: "A".repeat(64),
    }));
    expect(valid?.pubkey).toBe("a".repeat(64));

    const invalid = trackFromEmbedParams(new URLSearchParams({
      track: "test",
      url: "https://example.com/audio/test.mp3",
      title: "Track",
      kind: "music",
      pubkey: "not-a-pubkey",
    }));
    expect(invalid?.pubkey).toBe("");
  });

  it("drops invalid topics and keeps at most twelve", () => {
    const topics = Array.from({ length: 14 }, (_, i) => `topic-${i}`);
    topics.splice(2, 0, "bad topic", "bad!", "");
    const parsed = trackFromEmbedParams(new URLSearchParams({
      track: "test",
      url: "https://example.com/audio/test.mp3",
      title: "Track",
      kind: "music",
      topics: topics.join(","),
    }));

    expect(parsed?.topics).toEqual(Array.from({ length: 12 }, (_, i) => `topic-${i}`));
  });

  it("sanitizes fallback audio URLs", () => {
    const params = new URLSearchParams({
      track: "test",
      url: "https://example.com/audio/test.mp3",
      title: "Track",
      kind: "music",
    });
    params.append("audioFallback", "https://example.com/audio/test.mp3");
    params.append("audioFallback", "https://example.com/fallback-1.mp3");
    params.append("audioFallback", "http://example.com/insecure.mp3");
    params.append("audioFallback", "https://example.com/fallback-1.mp3");
    params.append("audioFallback", "https://example.com/fallback-2.mp3");

    const parsed = trackFromEmbedParams(params);
    expect(parsed?.fallbackUrls).toEqual([
      "https://example.com/fallback-1.mp3",
      "https://example.com/fallback-2.mp3",
    ]);
  });

  it("derives a title when the track id is itself an audio URL", () => {
    const parsed = trackFromEmbedParams(new URLSearchParams({
      track: "https://example.com/My-Cool_Song.mp3",
      kind: "music",
    }));

    expect(parsed).toMatchObject({
      id: "https://example.com/My-Cool_Song.mp3",
      url: "https://example.com/My-Cool_Song.mp3",
      title: "My Cool Song",
      kind: "music",
    });
  });

  it("drops invalid radio ids, non-radio MIME types, and non-positive durations", () => {
    const badRadioId = trackFromEmbedParams(new URLSearchParams({
      track: "test",
      url: "https://example.com/stream",
      title: "Station",
      kind: "music",
      source: "radio-browser",
      mimeType: "application/vnd.apple.mpegurl",
    }));
    expect(badRadioId?.source).toBeUndefined();
    expect(badRadioId?.mimeType).toBeUndefined();

    const nonRadioMime = trackFromEmbedParams(new URLSearchParams({
      track: "test",
      url: "https://example.com/audio/test.mp3",
      title: "Track",
      kind: "music",
      source: "wavlake",
      mimeType: "application/vnd.apple.mpegurl",
    }));
    expect(nonRadioMime?.mimeType).toBeUndefined();

    for (const duration of ["0", "-5"]) {
      const parsed = trackFromEmbedParams(new URLSearchParams({
        track: "test",
        url: "https://example.com/audio/test.mp3",
        title: "Track",
        kind: "music",
        duration,
      }));
      expect(parsed?.duration).toBeUndefined();
    }
  });

  it("rejects a missing URL or an over-long title", () => {
    expect(trackFromEmbedParams(new URLSearchParams({
      track: "test",
      title: "Track",
      kind: "music",
    }))).toBeUndefined();

    expect(trackFromEmbedParams(new URLSearchParams({
      track: "test",
      url: "https://example.com/audio/test.mp3",
      title: "x".repeat(501),
      kind: "music",
    }))).toBeUndefined();
  });
});
