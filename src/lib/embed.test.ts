import { describe, expect, it } from "vitest";
import { nip19 } from "nostr-tools";
import {
  albumPagePath,
  embedAlbumPath,
  embedArtistIframeSnippet,
  embedArtistUrl,
  embedIframeSnippet,
  embedTrackUrl,
  isEmbeddableTrackId,
  parseEmbedArtistIdentifier,
  parseEmbedArtistStyle,
  parseEmbedTrackReference,
  trackIdFromEmbedParams,
} from "./embed";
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
    expect(snippet).not.toContain(" allow=");
    expect(snippet).not.toContain("autoplay");
    expect(snippet).not.toContain("encrypted-media");
    expect(snippet).not.toContain("fullscreen");
  });

  it("builds the embed album path and the artist album page path", () => {
    expect(embedAlbumPath("npub123", "My Album", "album-1")).toBe("/embed/album/npub123?title=My+Album&albumId=album-1");
    expect(albumPagePath("npub123", "My Album", "album-1")).toBe("/artist/npub123/album?title=My+Album&albumId=album-1");
    expect(albumPagePath("npub123", "My Album")).toBe("/artist/npub123/album?title=My+Album");
  });

  it("parses artist badge styles with a card fallback", () => {
    expect(parseEmbedArtistStyle("card")).toBe("card");
    expect(parseEmbedArtistStyle("pill")).toBe("pill");
    expect(parseEmbedArtistStyle(" PILL ")).toBe("pill");
    expect(parseEmbedArtistStyle("wide")).toBe("card");
    expect(parseEmbedArtistStyle("")).toBe("card");
    expect(parseEmbedArtistStyle(null)).toBe("card");
    expect(parseEmbedArtistStyle(undefined)).toBe("card");
  });

  it("builds artist embed URLs and rejects invalid pubkeys", () => {
    const pubkey = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    const expectedNpub = nip19.npubEncode(pubkey);
    const card = embedArtistUrl(pubkey);
    const pill = embedArtistUrl(pubkey, "pill");
    expect(card).toBeDefined();
    expect(pill).toBeDefined();

    const cardUrl = new URL(card!);
    expect(cardUrl.pathname).toBe(`/embed/artist/${expectedNpub}`);
    expect(cardUrl.searchParams.get("style")).toBe("card");
    expect(cardUrl.searchParams.size).toBe(1);

    const pillUrl = new URL(pill!);
    expect(pillUrl.pathname).toBe(`/embed/artist/${expectedNpub}`);
    expect(pillUrl.searchParams.get("style")).toBe("pill");
    expect(pillUrl.searchParams.size).toBe(1);

    expect(embedArtistUrl("not-a-pubkey")).toBeUndefined();
    expect(embedArtistUrl("g".repeat(64))).toBeUndefined();
  });

  it("accepts only npub and nprofile artist identifiers", () => {
    const pubkey = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    const npub = nip19.npubEncode(pubkey);
    const nprofile = nip19.nprofileEncode({ pubkey, relays: ["wss://relay.example.com"] });
    expect(parseEmbedArtistIdentifier(npub)).toBe(pubkey);
    expect(parseEmbedArtistIdentifier(nprofile)).toBe(pubkey);
    expect(parseEmbedArtistIdentifier("  ")).toBeUndefined();
    expect(parseEmbedArtistIdentifier("not-an-identifier")).toBeUndefined();
    expect(parseEmbedArtistIdentifier(nip19.noteEncode(pubkey))).toBeUndefined();
    expect(parseEmbedArtistIdentifier(nip19.neventEncode({ id: pubkey }))).toBeUndefined();
    expect(parseEmbedArtistIdentifier(`https://ostrify.studio314.us/${npub}`)).toBeUndefined();
  });

  it("builds fixed-size artist badge snippets with escaped attributes", () => {
    const card = embedArtistIframeSnippet({
      src: 'https://ostrify.studio314.us/embed/artist/npub1?style=card&x="y"',
      title: 'A "Artist" <Live>',
      style: "card",
    });
    expect(card).toContain('src="https://ostrify.studio314.us/embed/artist/npub1?style=card&amp;x=&quot;y&quot;"');
    expect(card).toContain('width="280" height="72"');
    expect(card).toContain('border-radius:12px');
    expect(card).toContain('title="A &quot;Artist&quot; &lt;Live&gt; — Ostrify"');
    expect(card).not.toContain("<Live>");
    expect(card).not.toContain(" allow=");
    expect(card).not.toContain("autoplay");

    const pill = embedArtistIframeSnippet({
      src: "https://ostrify.studio314.us/embed/artist/npub1?style=pill",
      title: "Artist",
      style: "pill",
    });
    expect(pill).toContain('width="200" height="48"');
    expect(pill).toContain('border-radius:9999px');
    expect(pill).not.toContain(" allow=");
  });

  it("builds a track embed URL with only the trusted track id", () => {
    const url = embedTrackUrl(track);
    expect(url).toBeDefined();

    const parsed = new URL(url!);
    expect(parsed.pathname).toBe("/embed/track");
    expect(parsed.searchParams.get("track")).toBe(track.id);
    expect(parsed.searchParams.has("fallback")).toBe(false);
    expect(parsed.searchParams.has("url")).toBe(false);
    expect(parsed.searchParams.has("title")).toBe(false);
  });

  it("returns no track embed URL for local files, direct URLs, or unknown ids", () => {
    expect(embedTrackUrl({ ...track, source: "local" })).toBeUndefined();
    expect(embedTrackUrl({ ...track, id: "https://example.com/audio/test.mp3" })).toBeUndefined();
    expect(embedTrackUrl({ ...track, id: "custom-track-id" })).toBeUndefined();
  });

  it("parses supported track references and rejects arbitrary URLs", () => {
    const eventId = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    expect(parseEmbedTrackReference(eventId)).toEqual({ kind: "relay", id: eventId });
    expect(parseEmbedTrackReference(track.id)).toEqual({ kind: "relay", id: track.id });
    expect(parseEmbedTrackReference("wavlake:12345678-1234-1234-1234-123456789abc")).toEqual({
      kind: "relay",
      id: "wavlake:12345678-1234-1234-1234-123456789abc",
    });
    expect(parseEmbedTrackReference("fountain:episode:id:abcdefghijklmnopqrst")).toEqual({
      kind: "relay",
      id: "fountain:episode:id:abcdefghijklmnopqrst",
    });
    expect(parseEmbedTrackReference("podcast-index:episode:id:12345")).toEqual({
      kind: "relay",
      id: "podcast-index:episode:id:12345",
    });
    expect(parseEmbedTrackReference("radio-browser:12345678-1234-1234-1234-123456789ABC")).toEqual({
      kind: "radio",
      stationId: "12345678-1234-1234-1234-123456789abc",
    });
    expect(parseEmbedTrackReference("librivox:my-book:chapter_01.mp3")).toEqual({
      kind: "audiobook",
      source: "librivox",
      catalogId: "my-book",
      fileName: "chapter_01.mp3",
    });
    expect(parseEmbedTrackReference("gutenberg:my-book")).toEqual({
      kind: "audiobook",
      source: "gutenberg",
      catalogId: "my-book",
      fileName: undefined,
    });

    expect(parseEmbedTrackReference("https://example.com/audio/test.mp3")).toBeUndefined();
    expect(parseEmbedTrackReference("http://example.com/audio/test.mp3")).toBeUndefined();
    expect(parseEmbedTrackReference("javascript:alert(1)")).toBeUndefined();
    expect(parseEmbedTrackReference("radio-browser:not-a-uuid")).toBeUndefined();
    expect(parseEmbedTrackReference("wavlake:not-a-uuid")).toBeUndefined();
    expect(parseEmbedTrackReference(`librivox:${"a".repeat(161)}`)).toBeUndefined();
    expect(parseEmbedTrackReference("x".repeat(2049))).toBeUndefined();
    expect(isEmbeddableTrackId(track.id)).toBe(true);
    expect(isEmbeddableTrackId("https://example.com/audio/test.mp3")).toBe(false);
  });

  it("reads only accepted track ids from embed query parameters", () => {
    const eventId = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    expect(trackIdFromEmbedParams(new URLSearchParams({ track: eventId }))).toBe(eventId);
    expect(trackIdFromEmbedParams(new URLSearchParams({
      track: eventId,
      url: "https://example.com/audio/test.mp3",
      title: "Ignored",
    }))).toBe(eventId);
    expect(trackIdFromEmbedParams(new URLSearchParams({
      track: "https://example.com/audio/test.mp3",
      url: "https://example.com/audio/test.mp3",
      title: "Ignored",
    }))).toBeUndefined();
    expect(trackIdFromEmbedParams(new URLSearchParams({ url: "https://example.com/audio/test.mp3" }))).toBeUndefined();
  });
});
