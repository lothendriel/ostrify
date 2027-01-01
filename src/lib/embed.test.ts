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
});
