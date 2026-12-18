import worker from "../../worker";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type WorkerEnv = Parameters<typeof worker.fetch>[1];

type MockEnvOptions = {
  assetResponse?: Response;
  audioShareAppOrigins?: string;
  shares?: Map<string, string>;
};

const APP_ORIGIN = "https://ostrify.studio314.us";
const VALID_AUDIO_DETAIL_URL = `${APP_ORIGIN}/audio?track=wavlake%3A12345678-1234-1234-1234-123456789abc&title=Test&kind=music&source=wavlake`;

function mockEnv(options: MockEnvOptions = {}) {
  const storedShares = options.shares ?? new Map<string, string>();
  const assetsFetch = vi.fn(async (_request: Request) => (options.assetResponse ?? new Response("asset body")).clone());
  const get = vi.fn(async (key: string) => storedShares.get(key) ?? null);
  const put = vi.fn(async (key: string, value: string) => {
    storedShares.set(key, value);
  });
  const env = {
    ASSETS: { fetch: assetsFetch },
    AUDIO_SHARE_LINKS: { get, put },
    AUDIO_SHARE_APP_ORIGINS: options.audioShareAppOrigins ?? APP_ORIGIN,
  } satisfies WorkerEnv;

  return { env, assetsFetch, get, put, storedShares };
}

function makeRequest(path: string, init?: RequestInit): Request {
  return new Request(`${APP_ORIGIN}${path}`, init);
}

function stubWorkerCrypto(): void {
  const cryptoStub = {
    subtle: {
      digest: vi.fn(async (algorithm: AlgorithmIdentifier, _data: BufferSource) => {
        const size = algorithm === "SHA-1" ? 20 : 32;
        return new Uint8Array(size).buffer;
      }),
    },
    getRandomValues: vi.fn((array: Uint8Array) => {
      array.fill(7);
      return array;
    }),
  };
  vi.stubGlobal("crypto", cryptoStub as unknown as Crypto);
}

function jsonPost(path: string, body: string, headers: HeadersInit = {}): Request {
  return makeRequest(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...Object.fromEntries(new Headers(headers)) },
    body,
  });
}

function proxyPath(target: string): string {
  const query = new URLSearchParams({ url: target });
  return `/api/proxy?${query.toString()}`;
}

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => {
    throw new Error("Unexpected upstream fetch in test");
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("worker asset fallback security headers", () => {
  it("adds the complete security header set to HTML assets", async () => {
    const { env } = mockEnv({ assetResponse: new Response("<main>home</main>", { headers: { "Content-Type": "text/html; charset=utf-8" } }) });

    const response = await worker.fetch(makeRequest("/"), env);

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
    expect(response.headers.get("x-frame-options")).toBe("DENY");
    expect(response.headers.get("content-security-policy")).toBe("frame-ancestors 'none'");
  });

  it("adds only the general security headers to non-HTML assets", async () => {
    const { env } = mockEnv({ assetResponse: new Response("console.log('asset')", { headers: { "Content-Type": "text/javascript" } }) });

    const response = await worker.fetch(makeRequest("/assets/app.js"), env);

    expect(response.status).toBe(200);
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
    expect(response.headers.has("x-frame-options")).toBe(false);
    expect(response.headers.has("content-security-policy")).toBe(false);
  });

  it("passes an unknown path request to the asset handler", async () => {
    const { env, assetsFetch } = mockEnv();
    const request = makeRequest("/not-a-known-route");

    await worker.fetch(request, env);

    expect(assetsFetch).toHaveBeenCalledTimes(1);
    expect(assetsFetch).toHaveBeenCalledWith(request);
  });
});

describe("/api/audio-shares", () => {
  it("reports that audio shares are available", async () => {
    const { env } = mockEnv();

    const response = await worker.fetch(makeRequest("/api/audio-shares"), env);

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ available: true });
  });

  it("answers allowed-origin preflight with the matching CORS origin", async () => {
    const { env } = mockEnv();

    const response = await worker.fetch(makeRequest("/api/audio-shares", {
      method: "OPTIONS",
      headers: { Origin: APP_ORIGIN },
    }), env);

    expect(response.status).toBe(204);
    expect(response.headers.get("access-control-allow-origin")).toBe(APP_ORIGIN);
    expect(response.headers.get("access-control-allow-methods")).toBe("POST, OPTIONS");
    expect(response.headers.get("access-control-allow-headers")).toBe("Content-Type");
    expect(response.headers.get("vary")).toBe("Origin");
  });

  it("rejects unsupported methods", async () => {
    const { env } = mockEnv();

    const response = await worker.fetch(makeRequest("/api/audio-shares", { method: "PUT" }), env);

    expect(response.status).toBe(405);
    expect(await response.json()).toEqual({ error: "Method not allowed" });
  });

  it("rejects a POST from a disallowed origin", async () => {
    const { env, put } = mockEnv();

    const response = await worker.fetch(jsonPost("/api/audio-shares", JSON.stringify({ path: VALID_AUDIO_DETAIL_URL }), { Origin: "https://untrusted.example" }), env);

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "This app origin is not allowed to create short links" });
    expect(put).not.toHaveBeenCalled();
  });

  it("requires JSON content type", async () => {
    const { env } = mockEnv();

    const response = await worker.fetch(makeRequest("/api/audio-shares", {
      method: "POST",
      headers: { Origin: APP_ORIGIN, "Content-Type": "text/plain" },
      body: "{}",
    }), env);

    expect(response.status).toBe(415);
    expect(await response.json()).toEqual({ error: "Expected application/json" });
  });

  it("rejects invalid JSON", async () => {
    const { env } = mockEnv();

    const response = await worker.fetch(jsonPost("/api/audio-shares", "{", { Origin: APP_ORIGIN }), env);

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Invalid JSON" });
  });

  it("rejects unsafe share targets without writing to KV", async () => {
    const { env, put } = mockEnv();

    const response = await worker.fetch(jsonPost("/api/audio-shares", JSON.stringify({ path: "javascript:alert(1)" }), { Origin: APP_ORIGIN }), env);

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "A valid allowlisted Ostrify audio detail URL is required" });
    expect(put).not.toHaveBeenCalled();
  });

  it("rejects a POST body over the size limit", async () => {
    const { env } = mockEnv();

    const response = await worker.fetch(jsonPost("/api/audio-shares", JSON.stringify({ path: "x".repeat(7200) }), { Origin: APP_ORIGIN }), env);

    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({ error: "Audio detail link is too large" });
  });

  it("creates a short link for an allowed audio detail URL", async () => {
    stubWorkerCrypto();
    const { env, put } = mockEnv();

    const response = await worker.fetch(jsonPost("/api/audio-shares", JSON.stringify({ path: VALID_AUDIO_DETAIL_URL }), { Origin: APP_ORIGIN }), env);
    const payload = await response.json() as { url: string };

    expect(response.status).toBe(201);
    expect(response.headers.get("access-control-allow-origin")).toBe(APP_ORIGIN);
    expect(new URL(payload.url).pathname).toMatch(/^\/s\/[A-Za-z0-9_-]{22}$/);
    expect(put).toHaveBeenCalledWith(expect.stringMatching(/^link:[A-Za-z0-9_-]{22}$/), new URL(VALID_AUDIO_DETAIL_URL).toString(), { expirationTtl: 60 * 60 * 24 * 365 * 5 });
  });

  it("returns not found for an invalid share code", async () => {
    const { env } = mockEnv();

    const response = await worker.fetch(makeRequest("/s/not-a-valid-code"), env);

    expect(response.status).toBe(404);
    expect(await response.text()).toBe("Share link not found");
  });

  it("rejects POST requests to a share code", async () => {
    const { env } = mockEnv();

    const response = await worker.fetch(makeRequest("/s/abcdefghijkl", { method: "POST" }), env);

    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("GET, HEAD");
    expect(await response.text()).toBe("Method not allowed");
  });

  it("redirects a valid stored share to its allowlisted target", async () => {
    const code = "abcdefghijkl";
    const { env } = mockEnv({ shares: new Map([[`link:${code}`, VALID_AUDIO_DETAIL_URL]]) });

    const response = await worker.fetch(makeRequest(`/s/${code}`), env);

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(new URL(VALID_AUDIO_DETAIL_URL).toString());
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(response.headers.get("cache-control")).toBe("public, max-age=300");
  });
});

describe("/api/proxy", () => {
  it("requires a url parameter", async () => {
    const { env } = mockEnv();

    const response = await worker.fetch(makeRequest("/api/proxy"), env);

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "A valid url parameter is required" });
  });

  it("rejects non-HTTPS targets", async () => {
    const { env } = mockEnv();

    const response = await worker.fetch(makeRequest(proxyPath("http://media.example.com/audio.mp3")), env);

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Only public HTTPS URLs can be proxied" });
  });

  it("rejects targets containing credentials", async () => {
    const { env } = mockEnv();

    const response = await worker.fetch(makeRequest(proxyPath("https://user:password@media.example.com/audio.mp3")), env);

    expect(response.status).toBe(400);
  });

  it.each([
    "https://127.0.0.1/",
    "https://localhost/",
    "https://192.168.1.1/",
    "https://[::1]/",
  ])("rejects private or local target %s", async (target) => {
    const { env } = mockEnv();

    const response = await worker.fetch(makeRequest(proxyPath(target)), env);

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Only public HTTPS URLs can be proxied" });
  });

  it("answers OPTIONS with proxy CORS headers", async () => {
    const { env } = mockEnv();

    const response = await worker.fetch(makeRequest("/api/proxy", { method: "OPTIONS" }), env);

    expect(response.status).toBe(204);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(response.headers.get("access-control-allow-methods")).toBe("GET, POST, OPTIONS");
    expect(response.headers.get("access-control-allow-headers")).toBe("Content-Type, Range");
    expect(response.headers.get("access-control-expose-headers")).toBe("Content-Type, Content-Length, Content-Range, Accept-Ranges, Last-Modified, ETag");
    expect(response.headers.get("access-control-max-age")).toBe("86400");
  });

  it("rejects unsupported methods", async () => {
    const { env } = mockEnv();

    const response = await worker.fetch(makeRequest("/api/proxy", { method: "DELETE" }), env);

    expect(response.status).toBe(405);
    expect(await response.json()).toEqual({ error: "Method not allowed" });
  });

  it("rejects an oversized POST body", async () => {
    const { env } = mockEnv();

    const response = await worker.fetch(makeRequest(proxyPath("https://media.example.com/upload"), {
      method: "POST",
      body: "x".repeat(65 * 1024 + 1),
    }), env);

    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({ error: "Request too large" });
  });

  it("serves proxied HTML as a sandboxed opaque binary response", async () => {
    vi.useFakeTimers();
    const upstreamFetch = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response("<html>active content</html>", { headers: { "Content-Type": "text/html; charset=utf-8" } }));
    vi.stubGlobal("fetch", upstreamFetch);
    const { env } = mockEnv();

    const response = await worker.fetch(makeRequest(proxyPath("https://media.example.com/page")), env);

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/octet-stream");
    expect(response.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(upstreamFetch).toHaveBeenCalledTimes(1);
  });

  it("passes through an audio content type unchanged", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response("audio bytes", { headers: { "Content-Type": "audio/mpeg" } })));
    const { env } = mockEnv();

    const response = await worker.fetch(makeRequest(proxyPath("https://media.example.com/audio.mp3")), env);

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("audio/mpeg");
    expect(response.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await response.text()).toBe("audio bytes");
  });

  it("returns 502 instead of following an unsafe redirect", async () => {
    vi.useFakeTimers();
    const upstreamFetch = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(null, { status: 302, headers: { Location: "http://127.0.0.1/private" } }));
    vi.stubGlobal("fetch", upstreamFetch);
    const { env } = mockEnv();

    const response = await worker.fetch(makeRequest(proxyPath("https://media.example.com/redirect")), env);

    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: "The requested resource is unavailable" });
    expect(upstreamFetch).toHaveBeenCalledTimes(1);
  });
});

describe("/api/podcast-index/*", () => {
  it("returns 404 for an unknown endpoint", async () => {
    const { env } = mockEnv();

    const response = await worker.fetch(makeRequest("/api/podcast-index/not-a-route"), env);

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "Unknown Podcast Index endpoint" });
  });

  it("allows only GET requests", async () => {
    const { env } = mockEnv();

    const response = await worker.fetch(makeRequest("/api/podcast-index/search/byterm?q=radio", { method: "POST" }), env);

    expect(response.status).toBe(405);
    expect(await response.json()).toEqual({ error: "Method not allowed" });
  });

  it("rejects a search without q", async () => {
    const { env } = mockEnv();

    const response = await worker.fetch(makeRequest("/api/podcast-index/search/byterm"), env);

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Search term must be between 2 and 120 characters" });
  });

  it("rejects a search term shorter than two characters", async () => {
    const { env } = mockEnv();

    const response = await worker.fetch(makeRequest("/api/podcast-index/search/byterm?q=x"), env);

    expect(response.status).toBe(400);
  });

  it("rejects a non-numeric podcast feed ID", async () => {
    const { env } = mockEnv();

    const response = await worker.fetch(makeRequest("/api/podcast-index/podcasts/byfeedid?id=abc"), env);

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Valid feed or episode ID required" });
  });

  it("rejects an HTTP feed URL", async () => {
    const { env } = mockEnv();

    const response = await worker.fetch(makeRequest("/api/podcast-index/podcasts/byfeedurl?url=http%3A%2F%2Fexample.com%2Ffeed"), env);

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Valid HTTPS feed URL required" });
  });

  it.each(["999", "0"]) ("rejects recent episode max=%s outside the supported range", async (max) => {
    const { env } = mockEnv();

    const response = await worker.fetch(makeRequest(`/api/podcast-index/recent/episodes?max=${max}`), env);

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Episode limit must be between 1 and 50" });
  });
});

describe("/api/fountain/*", () => {
  it("rejects an invalid Fountain show ID", async () => {
    const { env } = mockEnv();

    const response = await worker.fetch(makeRequest("/api/fountain/children/not-a-show"), env);

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Invalid show ID" });
  });

  it("allows only GET for Fountain children", async () => {
    const { env } = mockEnv();

    const response = await worker.fetch(makeRequest("/api/fountain/children/not-a-show", { method: "POST" }), env);

    expect(response.status).toBe(405);
    expect(await response.json()).toEqual({ error: "Method not allowed" });
  });

  it("rejects an invalid Fountain content ID", async () => {
    const { env } = mockEnv();

    const response = await worker.fetch(makeRequest("/api/fountain/content/not-valid"), env);

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Invalid episode ID" });
  });

  it("allows only GET for Fountain content", async () => {
    const { env } = mockEnv();

    const response = await worker.fetch(makeRequest("/api/fountain/content/not-valid", { method: "POST" }), env);

    expect(response.status).toBe(405);
    expect(await response.json()).toEqual({ error: "Method not allowed" });
  });

  it("allows only POST for Fountain lookup", async () => {
    const { env } = mockEnv();

    const response = await worker.fetch(makeRequest("/api/fountain/lookup"), env);

    expect(response.status).toBe(405);
    expect(await response.json()).toEqual({ error: "Method not allowed" });
  });

  it("requires JSON for Fountain lookup", async () => {
    const { env } = mockEnv();

    const response = await worker.fetch(makeRequest("/api/fountain/lookup", {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: "{}",
    }), env);

    expect(response.status).toBe(415);
    expect(await response.json()).toEqual({ error: "Expected application/json" });
  });

  it("rejects an oversized Fountain lookup body", async () => {
    const { env } = mockEnv();

    const response = await worker.fetch(jsonPost("/api/fountain/lookup", JSON.stringify({ id: `podcast:guid:${"x".repeat(2100)}` })) , env);

    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({ error: "Request too large" });
  });

  it("rejects invalid JSON for Fountain lookup", async () => {
    const { env } = mockEnv();

    const response = await worker.fetch(jsonPost("/api/fountain/lookup", "{"), env);

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Invalid JSON" });
  });

  it("requires a Fountain lookup ID", async () => {
    const { env } = mockEnv();

    const response = await worker.fetch(jsonPost("/api/fountain/lookup", JSON.stringify({})), env);

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "A valid podcast feed or item GUID is required" });
  });

  it("rejects an invalid Fountain lookup ID", async () => {
    const { env } = mockEnv();

    const response = await worker.fetch(jsonPost("/api/fountain/lookup", JSON.stringify({ id: "not-valid" })), env);

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "A valid podcast feed or item GUID is required" });
  });

  it("allows only GET for Fountain RSS", async () => {
    const { env } = mockEnv();

    const response = await worker.fetch(makeRequest("/api/fountain/rss", { method: "POST" }), env);

    expect(response.status).toBe(405);
    expect(await response.json()).toEqual({ error: "Method not allowed" });
  });

  it("requires an RSS URL", async () => {
    const { env } = mockEnv();

    const response = await worker.fetch(makeRequest("/api/fountain/rss"), env);

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "An RSS feed URL is required" });
  });

  it("rejects a disallowed RSS host", async () => {
    const { env } = mockEnv();

    const response = await worker.fetch(makeRequest("/api/fountain/rss?url=https%3A%2F%2Fexample.com%2Ffeed.xml"), env);

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Only public Fountain RSS feeds are supported" });
  });

  it("rejects a malformed RSS URL", async () => {
    const { env } = mockEnv();

    const response = await worker.fetch(makeRequest("/api/fountain/rss?url=not-a-url"), env);

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Invalid RSS feed URL" });
  });
});
