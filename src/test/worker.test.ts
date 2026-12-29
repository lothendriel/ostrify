import worker from "../../worker";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type WorkerEnv = Parameters<typeof worker.fetch>[1];
type DeviceSignalRooms = NonNullable<WorkerEnv["DEVICE_SIGNAL_ROOMS"]>;

type MockEnvOptions = {
  assetResponse?: Response;
  audioShareAppOrigins?: string;
  proxyAppOrigins?: string;
  proxyAllowLocalDev?: string;
  shares?: Map<string, string>;
  deviceSignalAppOrigins?: string;
  deviceSignalRooms?: DeviceSignalRooms;
  partySignalAppOrigins?: string;
  partySignalRooms?: DeviceSignalRooms;
};

const APP_ORIGIN = "https://ostrify.studio314.us";
const VALID_AUDIO_DETAIL_URL = `${APP_ORIGIN}/audio?track=wavlake%3A12345678-1234-1234-1234-123456789abc&title=Test&kind=music&source=wavlake`;
const VALID_SIGNAL_ROOM = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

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
    PROXY_APP_ORIGINS: options.proxyAppOrigins ?? APP_ORIGIN,
    ...(options.proxyAllowLocalDev !== undefined ? { PROXY_ALLOW_LOCAL_DEV: options.proxyAllowLocalDev } : {}),
    ...(options.deviceSignalAppOrigins !== undefined ? { DEVICE_SIGNAL_APP_ORIGINS: options.deviceSignalAppOrigins } : {}),
    ...(options.deviceSignalRooms !== undefined ? { DEVICE_SIGNAL_ROOMS: options.deviceSignalRooms } : {}),
    ...(options.partySignalAppOrigins !== undefined ? { PARTY_SIGNAL_APP_ORIGINS: options.partySignalAppOrigins } : {}),
    ...(options.partySignalRooms !== undefined ? { PARTY_SIGNAL_ROOMS: options.partySignalRooms } : {}),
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

const PROXY_RATE_LIMIT = 300;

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
    expect(response.headers.get("permissions-policy")).toBe("camera=(), microphone=(), geolocation=(), midi=(), payment=(), usb=()");
    expect(response.headers.get("x-frame-options")).toBe("DENY");
    expect(response.headers.get("content-security-policy")).toBe("frame-ancestors 'none'");
    expect(response.headers.get("cross-origin-opener-policy")).toBe("same-origin");
  });

  it("adds only the general security headers to non-HTML assets", async () => {
    const { env } = mockEnv({ assetResponse: new Response("console.log('asset')", { headers: { "Content-Type": "text/javascript" } }) });

    const response = await worker.fetch(makeRequest("/assets/app.js"), env);

    expect(response.status).toBe(200);
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
    expect(response.headers.get("permissions-policy")).toBe("camera=(), microphone=(), geolocation=(), midi=(), payment=(), usb=()");
    expect(response.headers.has("x-frame-options")).toBe(false);
    expect(response.headers.has("content-security-policy")).toBe(false);
    expect(response.headers.has("cross-origin-opener-policy")).toBe(false);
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

  it("rate limits invalid fallback payloads before decompression", async () => {
    stubWorkerCrypto();
    const { env } = mockEnv();
    const fallbackUrl = `${APP_ORIGIN}/audio?fallback=not-valid-lzstring`;

    for (let attempt = 0; attempt < 20; attempt += 1) {
      const response = await worker.fetch(
        jsonPost("/api/audio-shares", JSON.stringify({ path: fallbackUrl }), { Origin: APP_ORIGIN }),
        env,
      );
      expect(response.status).toBe(400);
    }

    const limited = await worker.fetch(
      jsonPost("/api/audio-shares", JSON.stringify({ path: fallbackUrl }), { Origin: APP_ORIGIN }),
      env,
    );
    expect(limited.status).toBe(429);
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
    expect(response.headers.get("access-control-expose-headers")).toBe("Content-Type, Content-Length, Content-Range, Accept-Ranges, Last-Modified, ETag, Retry-After");
    expect(response.headers.get("access-control-max-age")).toBe("86400");
  });

  it("answers an allowed-origin preflight with the matching origin", async () => {
    const { env } = mockEnv();

    const response = await worker.fetch(makeRequest("/api/proxy", {
      method: "OPTIONS",
      headers: { Origin: APP_ORIGIN },
    }), env);

    expect(response.status).toBe(204);
    expect(response.headers.get("access-control-allow-origin")).toBe(APP_ORIGIN);
    expect(response.headers.get("vary")).toBe("Origin");
  });

  it("rejects a disallowed browser origin before fetching or counting", async () => {
    const { env, get, put } = mockEnv();

    const response = await worker.fetch(makeRequest(proxyPath("https://media.example.com/audio.mp3"), {
      headers: { Origin: "https://untrusted.example" },
    }), env);

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "This app origin is not allowed to use the proxy" });
    expect(response.headers.get("vary")).toBe("Origin");
    expect(get).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
  });

  it("reflects an allowed browser origin on proxied responses", async () => {
    vi.stubGlobal("fetch", vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response("audio bytes", { headers: { "Content-Type": "audio/mpeg" } })));
    const { env } = mockEnv();

    const response = await worker.fetch(makeRequest(proxyPath("https://media.example.com/audio.mp3"), {
      headers: { Origin: APP_ORIGIN },
    }), env);

    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBe(APP_ORIGIN);
    expect(response.headers.get("vary")).toBe("Origin");
  });

  it.each([
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    "http://[::1]:5173",
  ])("allows loopback http origin %s when local development mode is enabled", async (origin) => {
    vi.stubGlobal("fetch", vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response("audio bytes", { headers: { "Content-Type": "audio/mpeg" } })));
    const { env } = mockEnv({ proxyAllowLocalDev: "true" });

    const response = await worker.fetch(makeRequest(proxyPath("https://media.example.com/audio.mp3"), {
      headers: { Origin: origin },
    }), env);

    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBe(origin);
    expect(response.headers.get("vary")).toBe("Origin");
  });

  it("rejects loopback http origins when local development mode is disabled", async () => {
    const { env, get, put } = mockEnv();

    const response = await worker.fetch(makeRequest(proxyPath("https://media.example.com/audio.mp3"), {
      headers: { Origin: "http://localhost:5173" },
    }), env);

    expect(response.status).toBe(403);
    expect(get).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
  });

  it.each([
    "http://example.com",
    "http://192.168.1.20:5173",
    "http://localhost.example.com:5173",
  ])("rejects non-loopback http origin %s even when local development mode is enabled", async (origin) => {
    const { env, get, put } = mockEnv({ proxyAllowLocalDev: "true" });

    const response = await worker.fetch(makeRequest(proxyPath("https://media.example.com/audio.mp3"), {
      headers: { Origin: origin },
    }), env);

    expect(response.status).toBe(403);
    expect(get).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
  });

  it.each([
    "TRUE",
    "1",
    " true",
  ])("requires the local development flag to be exactly true, rejecting %j", async (flag) => {
    const { env, get, put } = mockEnv({ proxyAllowLocalDev: flag });

    const response = await worker.fetch(makeRequest(proxyPath("https://media.example.com/audio.mp3"), {
      headers: { Origin: "http://localhost:5173" },
    }), env);

    expect(response.status).toBe(403);
    expect(get).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
  });

  it("rejects https loopback origins even when local development mode is enabled", async () => {
    const { env, get, put } = mockEnv({ proxyAllowLocalDev: "true" });

    const response = await worker.fetch(makeRequest(proxyPath("https://media.example.com/audio.mp3"), {
      headers: { Origin: "https://localhost:5173" },
    }), env);

    expect(response.status).toBe(403);
    expect(get).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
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

  it("checks Content-Length and rate limit before reading a /api/proxy POST body", async () => {
    const { env, get } = mockEnv();
    const oversized = await worker.fetch(makeRequest(proxyPath("https://media.example.com/upload"), {
      method: "POST",
      headers: { "Content-Length": String(65 * 1024 + 1) },
      body: "small",
    }), env);
    expect(oversized.status).toBe(413);
    expect(get).not.toHaveBeenCalled();

    const { env: limitedEnv, storedShares } = mockEnv();
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("198.51.100.10"));
    const key = `rate:proxy:${[...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, "0")).join("").slice(0, 32)}`;
    storedShares.set(key, JSON.stringify({ startedAt: Math.floor(Date.now() / 1000), count: 300 }));
    const limitedRequest = makeRequest(proxyPath("https://media.example.com/upload"), {
      method: "POST",
      headers: { "CF-Connecting-IP": "198.51.100.10" },
      body: "should not be read",
    });
    const textSpy = vi.spyOn(limitedRequest, "text");
    const readerSpy = vi.spyOn(limitedRequest.body!, "getReader");

    const limited = await worker.fetch(limitedRequest, limitedEnv);

    expect(limited.status).toBe(429);
    expect(textSpy).not.toHaveBeenCalled();
    expect(readerSpy).not.toHaveBeenCalled();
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

  it("does not forward a rate-limit marker sent by an upstream response", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response("audio bytes", {
      headers: { "Content-Type": "audio/mpeg", "X-Ostrify-Proxy-Rate-Limited": "1" },
    })));
    const { env } = mockEnv();

    const response = await worker.fetch(makeRequest(proxyPath("https://media.example.com/audio.mp3")), env);

    expect(response.status).toBe(200);
    expect(response.headers.get("x-ostrify-proxy-rate-limited")).toBeNull();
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

  it("rate limits a client after too many proxied requests", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    vi.stubGlobal("fetch", vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response("audio bytes", { headers: { "Content-Type": "audio/mpeg" } })));
    const { env } = mockEnv();

    // Requests without CF-Connecting-IP all share the "unknown" bucket, so
    // exhausting the budget takes exactly the limit's worth of calls.
    let last: Response | undefined;
    for (let attempt = 0; attempt < PROXY_RATE_LIMIT; attempt += 1) {
      last = await worker.fetch(makeRequest(proxyPath("https://media.example.com/audio.mp3")), env);
      expect(last.status).toBe(200);
    }
    const limited = await worker.fetch(makeRequest(proxyPath("https://media.example.com/audio.mp3")), env);

    expect(last).toBeDefined();
    expect(limited.status).toBe(429);
    expect(await limited.json()).toEqual({ error: "Too many proxied requests. Please try again later." });
    expect(limited.headers.get("retry-after")).toBe(String(60 * 60));
    expect(limited.headers.get("x-ostrify-proxy-rate-limited")).toBe("1");
    expect(limited.headers.get("access-control-expose-headers")).toContain("Retry-After");
    expect(limited.headers.get("access-control-expose-headers")).toContain("X-Ostrify-Proxy-Rate-Limited");
  });

  it("keeps proxy budgets separate for different client addresses", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    vi.stubGlobal("fetch", vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response("audio bytes", { headers: { "Content-Type": "audio/mpeg" } })));
    const { env } = mockEnv();
    const path = proxyPath("https://media.example.com/audio.mp3");

    for (let attempt = 0; attempt < PROXY_RATE_LIMIT; attempt += 1) {
      const response = await worker.fetch(makeRequest(path, { headers: { "CF-Connecting-IP": "203.0.113.10" } }), env);
      expect(response.status).toBe(200);
    }
    const limited = await worker.fetch(makeRequest(path, { headers: { "CF-Connecting-IP": "203.0.113.10" } }), env);
    const otherClient = await worker.fetch(makeRequest(path, { headers: { "CF-Connecting-IP": "203.0.113.11" } }), env);

    expect(limited.status).toBe(429);
    expect(otherClient.status).toBe(200);
  });

  it("reports the remaining wait time and resets after the window", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    vi.stubGlobal("fetch", vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response("audio bytes", { headers: { "Content-Type": "audio/mpeg" } })));
    const { env } = mockEnv();
    const path = proxyPath("https://media.example.com/audio.mp3");
    const headers = { "CF-Connecting-IP": "203.0.113.20" };

    for (let attempt = 0; attempt < PROXY_RATE_LIMIT; attempt += 1) {
      const response = await worker.fetch(makeRequest(path, { headers }), env);
      expect(response.status).toBe(200);
    }
    await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
    const limited = await worker.fetch(makeRequest(path, { headers }), env);

    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBe(String(50 * 60));

    await vi.advanceTimersByTimeAsync(50 * 60 * 1000);
    const reset = await worker.fetch(makeRequest(path, { headers }), env);

    expect(reset.status).toBe(200);
  });

  it("does not count preflight requests against the proxy rate limit", async () => {
    vi.stubGlobal("fetch", vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response("audio bytes", { headers: { "Content-Type": "audio/mpeg" } })));
    const { env } = mockEnv();

    for (let attempt = 0; attempt < PROXY_RATE_LIMIT; attempt += 1) {
      const preflight = await worker.fetch(makeRequest("/api/proxy", { method: "OPTIONS" }), env);
      expect(preflight.status).toBe(204);
    }

    const response = await worker.fetch(makeRequest(proxyPath("https://media.example.com/audio.mp3")), env);

    expect(response.status).toBe(200);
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

  describe("upstream answers", () => {
    const SEARCH_PATH = "/api/podcast-index/search/byterm?q=radio";
    const CACHE_KEY = "podcast-index:cache:https://api.podcastindex.org/api/1.0/search/byterm?q=radio";
    const ARCHIVE = JSON.stringify({ status: "true", feeds: [{ id: 1, title: "Archive Show" }] });
    const FRESH = JSON.stringify({ status: "true", feeds: [{ id: 2, title: "Fresh Show" }] });

    function storedCopy(body: string, ageSeconds: number): string {
      return JSON.stringify({ storedAt: Math.floor(Date.now() / 1000) - ageSeconds, text: body });
    }

    function podcastEnv(stored?: Record<string, string>) {
      const base = mockEnv();
      for (const [key, value] of Object.entries(stored ?? {})) base.storedShares.set(key, value);
      const env: WorkerEnv = {
        ...base.env,
        PODCAST_INDEX_API_KEY: "key",
        PODCAST_INDEX_API_SECRET: "secret",
      };
      return { ...base, env };
    }

    function storedEntry(storedShares: Map<string, string>): { storedAt: number; text: string } {
      return JSON.parse(storedShares.get(CACHE_KEY) ?? "{}") as { storedAt: number; text: string };
    }

    it("answers a fresh cached search without asking Podcast Index", async () => {
      const upstreamFetch = vi.fn(async () => new Response("unexpected", { status: 500 }));
      vi.stubGlobal("fetch", upstreamFetch);
      const { env } = podcastEnv({ [CACHE_KEY]: storedCopy(ARCHIVE, 60) });

      const response = await worker.fetch(makeRequest(SEARCH_PATH), env);

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(JSON.parse(ARCHIVE));
      expect(response.headers.get("cache-control")).toContain("max-age=14400");
      expect(response.headers.get("X-Ostrify-Cache")).toBe("fresh");
      expect(upstreamFetch).not.toHaveBeenCalled();
    });

    it("tries a throttled search again and stores the answer for later", async () => {
      vi.useFakeTimers();
      stubWorkerCrypto();
      const { env, storedShares, put } = podcastEnv();
      const upstreamFetch = vi.fn()
        .mockResolvedValueOnce(new Response("Too many requests", { status: 429 }))
        .mockResolvedValueOnce(new Response(FRESH, { headers: { "Content-Type": "application/json" } }));
      vi.stubGlobal("fetch", upstreamFetch);

      const pending = worker.fetch(makeRequest(SEARCH_PATH), env);
      await vi.advanceTimersByTimeAsync(600);
      const response = await pending;

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(JSON.parse(FRESH));
      expect(response.headers.get("X-Ostrify-Cache")).toBe("miss");
      expect(upstreamFetch).toHaveBeenCalledTimes(2);
      expect(put).toHaveBeenCalledWith(CACHE_KEY, expect.any(String), { expirationTtl: 86400 });
      const entry = storedEntry(storedShares);
      expect(entry.text).toBe(FRESH);
      expect(Math.floor(Date.now() / 1000) - entry.storedAt).toBeLessThanOrEqual(1);
    });

    it("asks Podcast Index again only after the fresh window", async () => {
      vi.useFakeTimers();
      stubWorkerCrypto();
      const { env, storedShares } = podcastEnv({ [CACHE_KEY]: storedCopy(ARCHIVE, 20000) });
      const upstreamFetch = vi.fn(async () => new Response(FRESH, { headers: { "Content-Type": "application/json" } }));
      vi.stubGlobal("fetch", upstreamFetch);

      const response = await worker.fetch(makeRequest(SEARCH_PATH), env);

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(JSON.parse(FRESH));
      expect(upstreamFetch).toHaveBeenCalledTimes(1);
      const entry = storedEntry(storedShares);
      expect(entry.text).toBe(FRESH);
      expect(Math.floor(Date.now() / 1000) - entry.storedAt).toBeLessThanOrEqual(1);
    });

    it("answers with the older copy when Podcast Index keeps throttling", async () => {
      vi.useFakeTimers();
      stubWorkerCrypto();
      const { env, storedShares } = podcastEnv({ [CACHE_KEY]: storedCopy(ARCHIVE, 20000) });
      const upstreamFetch = vi.fn(async () => new Response("Too many requests", { status: 429 }));
      vi.stubGlobal("fetch", upstreamFetch);

      const pending = worker.fetch(makeRequest(SEARCH_PATH), env);
      await vi.advanceTimersByTimeAsync(2000);
      const response = await pending;

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(JSON.parse(ARCHIVE));
      expect(response.headers.get("cache-control")).toContain("max-age=60");
      expect(response.headers.get("X-Ostrify-Cache")).toBe("stale");
      expect(upstreamFetch).toHaveBeenCalledTimes(3);
      // Held as fresh for the cooldown, so the next request does not ask again.
      const held = storedEntry(storedShares);
      expect(held.text).toBe(ARCHIVE);
      const age = Math.floor(Date.now() / 1000) - held.storedAt;
      expect(age).toBeGreaterThanOrEqual(14400 - 301);
      expect(age).toBeLessThanOrEqual(14400 - 299);
      const again = await worker.fetch(makeRequest(SEARCH_PATH), env);
      expect(again.status).toBe(200);
      expect(again.headers.get("X-Ostrify-Cache")).toBe("fresh");
      expect(upstreamFetch).toHaveBeenCalledTimes(3);
    });

    it("reports the directory busy when Podcast Index keeps throttling and nothing is cached", async () => {
      vi.useFakeTimers();
      stubWorkerCrypto();
      const { env } = podcastEnv();
      const upstreamFetch = vi.fn(async () => new Response("Too many requests", { status: 429 }));
      vi.stubGlobal("fetch", upstreamFetch);

      const pending = worker.fetch(makeRequest(SEARCH_PATH), env);
      await vi.advanceTimersByTimeAsync(2000);
      const response = await pending;

      expect(response.status).toBe(429);
      expect(await response.json()).toEqual({ error: "Podcast Index returned 429" });
      expect(upstreamFetch).toHaveBeenCalledTimes(3);
    });
  });
});

describe("/api/device-signal", () => {
  function signalRequest(room: string | null, headers: Record<string, string> = {}): Request {
    const query = room === null ? "" : `?room=${encodeURIComponent(room)}`;
    return makeRequest(`/api/device-signal/ws${query}`, {
      headers: { Origin: APP_ORIGIN, Upgrade: "websocket", ...headers },
    });
  }

  function roomsStub() {
    const response = new Response("forwarded", { status: 200 });
    const fetch = vi.fn(async (_request: Request) => response);
    const id = { name: "room-id" };
    const idFromName = vi.fn((_name: string) => id);
    const get = vi.fn((_id: unknown) => ({ fetch }));
    const rooms: DeviceSignalRooms = { idFromName, get };
    return { rooms, response, fetch, id, idFromName, get };
  }

  it("reports signaling health without touching rooms", async () => {
    const { env } = mockEnv();
    const response = await worker.fetch(makeRequest("/api/device-signal/health"), env);

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ ok: true });

    const head = await worker.fetch(makeRequest("/api/device-signal/health", { method: "HEAD" }), env);
    expect(head.status).toBe(200);
    expect(head.headers.get("cache-control")).toBe("no-store");
  });

  it("allows only GET and HEAD on health and only GET on the WebSocket route", async () => {
    const { env } = mockEnv();
    const health = await worker.fetch(makeRequest("/api/device-signal/health", { method: "POST" }), env);
    expect(health.status).toBe(405);
    expect(await health.json()).toEqual({ error: "Method not allowed" });

    const upgrade = await worker.fetch(makeRequest(`/api/device-signal/ws?room=${VALID_SIGNAL_ROOM}`, { method: "POST" }), env);
    expect(upgrade.status).toBe(405);
    expect(await upgrade.json()).toEqual({ error: "Method not allowed" });
  });

  it("rejects missing, malformed and untrusted origins", async () => {
    const { env } = mockEnv();

    const missing = await worker.fetch(
      makeRequest(`/api/device-signal/ws?room=${VALID_SIGNAL_ROOM}`, { headers: { Upgrade: "websocket" } }),
      env,
    );
    expect(missing.status).toBe(403);
    expect(await missing.json()).toEqual({ error: "Origin is not allowed" });

    const untrusted = await worker.fetch(signalRequest(VALID_SIGNAL_ROOM, { Origin: "https://evil.example" }), env);
    expect(untrusted.status).toBe(403);

    const malformed = await worker.fetch(signalRequest(VALID_SIGNAL_ROOM, { Origin: `${APP_ORIGIN}/path` }), env);
    expect(malformed.status).toBe(403);
  });

  it("allows explicitly configured app origins", async () => {
    const { rooms, fetch } = roomsStub();
    const { env } = mockEnv({
      deviceSignalAppOrigins: "https://preview.example, https://ostrify.studio314.us",
      deviceSignalRooms: rooms,
    });

    const response = await worker.fetch(signalRequest(VALID_SIGNAL_ROOM, { Origin: "https://preview.example" }), env);
    expect(response.status).toBe(200);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("requires a WebSocket upgrade and a valid room", async () => {
    const { env } = mockEnv({ deviceSignalRooms: roomsStub().rooms });

    const plain = await worker.fetch(makeRequest(`/api/device-signal/ws?room=${VALID_SIGNAL_ROOM}`, {
      headers: { Origin: APP_ORIGIN },
    }), env);
    expect(plain.status).toBe(426);
    expect(await plain.json()).toEqual({ error: "Expected a WebSocket upgrade" });

    const missingRoom = await worker.fetch(signalRequest(null), env);
    expect(missingRoom.status).toBe(400);
    expect(await missingRoom.json()).toEqual({ error: "A valid room is required" });

    const shortRoom = await worker.fetch(signalRequest("short"), env);
    expect(shortRoom.status).toBe(400);
  });

  it("returns 503 when the signaling room binding is missing", async () => {
    const { env } = mockEnv();
    const response = await worker.fetch(signalRequest(VALID_SIGNAL_ROOM), env);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "Signaling is temporarily unavailable" });
  });

  it("forwards a valid upgrade to the Durable Object for its room", async () => {
    const { rooms, response: forwarded, fetch, id, idFromName, get } = roomsStub();
    const { env } = mockEnv({ deviceSignalRooms: rooms });
    const request = signalRequest(VALID_SIGNAL_ROOM);

    const response = await worker.fetch(request, env);
    expect(response).toBe(forwarded);
    expect(idFromName).toHaveBeenCalledWith(VALID_SIGNAL_ROOM);
    expect(get).toHaveBeenCalledWith(id);
    expect(fetch).toHaveBeenCalledWith(request);
  });
});

describe("/api/party-signal", () => {
  function partyRequest(room: string | null, headers: Record<string, string> = {}): Request {
    const query = room === null ? "" : `?room=${encodeURIComponent(room)}`;
    return makeRequest(`/api/party-signal/ws${query}`, {
      headers: { Origin: APP_ORIGIN, Upgrade: "websocket", ...headers },
    });
  }

  function partyRoomsStub() {
    const response = new Response("forwarded", { status: 200 });
    const fetch = vi.fn(async (_request: Request) => response);
    const id = { name: "party-room-id" };
    const idFromName = vi.fn((_name: string) => id);
    const get = vi.fn((_id: unknown) => ({ fetch }));
    const rooms: DeviceSignalRooms = { idFromName, get };
    return { rooms, response, fetch, id, idFromName, get };
  }

  it("reports party signaling health", async () => {
    const { env } = mockEnv();
    const response = await worker.fetch(makeRequest("/api/party-signal/health"), env);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ ok: true });

    const head = await worker.fetch(makeRequest("/api/party-signal/health", { method: "HEAD" }), env);
    expect(head.status).toBe(200);
  });

  it("allows only GET and HEAD on health and only GET on the WebSocket route", async () => {
    const { env } = mockEnv();
    const health = await worker.fetch(makeRequest("/api/party-signal/health", { method: "POST" }), env);
    expect(health.status).toBe(405);
    expect(await health.json()).toEqual({ error: "Method not allowed" });

    const upgrade = await worker.fetch(makeRequest(`/api/party-signal/ws?room=${VALID_SIGNAL_ROOM}`, { method: "POST" }), env);
    expect(upgrade.status).toBe(405);
    expect(await upgrade.json()).toEqual({ error: "Method not allowed" });
  });

  it("rejects missing, malformed and untrusted origins", async () => {
    const { env } = mockEnv();
    const missing = await worker.fetch(
      makeRequest(`/api/party-signal/ws?room=${VALID_SIGNAL_ROOM}`, { headers: { Upgrade: "websocket" } }),
      env,
    );
    expect(missing.status).toBe(403);
    expect(await missing.json()).toEqual({ error: "Origin is not allowed" });

    const untrusted = await worker.fetch(partyRequest(VALID_SIGNAL_ROOM, { Origin: "https://evil.example" }), env);
    expect(untrusted.status).toBe(403);
    const malformed = await worker.fetch(partyRequest(VALID_SIGNAL_ROOM, { Origin: `${APP_ORIGIN}/path` }), env);
    expect(malformed.status).toBe(403);
  });

  it("allows configured party app origins", async () => {
    const { rooms, fetch } = partyRoomsStub();
    const { env } = mockEnv({ partySignalAppOrigins: "https://preview.example", partySignalRooms: rooms });
    const response = await worker.fetch(partyRequest(VALID_SIGNAL_ROOM, { Origin: "https://preview.example" }), env);
    expect(response.status).toBe(200);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("requires a WebSocket upgrade and a valid room", async () => {
    const { env } = mockEnv({ partySignalRooms: partyRoomsStub().rooms });
    const plain = await worker.fetch(makeRequest(`/api/party-signal/ws?room=${VALID_SIGNAL_ROOM}`, {
      headers: { Origin: APP_ORIGIN },
    }), env);
    expect(plain.status).toBe(426);
    expect(await plain.json()).toEqual({ error: "Expected a WebSocket upgrade" });

    const missing = await worker.fetch(partyRequest(null), env);
    expect(missing.status).toBe(400);
    const short = await worker.fetch(partyRequest("short"), env);
    expect(short.status).toBe(400);
  });

  it("returns 503 when the party room binding is missing", async () => {
    const { env } = mockEnv();
    const response = await worker.fetch(partyRequest(VALID_SIGNAL_ROOM), env);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "Signaling is temporarily unavailable" });
  });

  it("forwards a valid party upgrade to its own Durable Object room", async () => {
    const { rooms, response: forwarded, fetch, id, idFromName, get } = partyRoomsStub();
    const { env } = mockEnv({ partySignalRooms: rooms });
    const request = partyRequest(VALID_SIGNAL_ROOM);
    const response = await worker.fetch(request, env);
    expect(response).toBe(forwarded);
    expect(idFromName).toHaveBeenCalledWith(VALID_SIGNAL_ROOM);
    expect(get).toHaveBeenCalledWith(id);
    expect(fetch).toHaveBeenCalledWith(request);
  });

  it("serves encrypted live state over the Worker HTTP route for catch-up", async () => {
    const { rooms, fetch, idFromName, get } = partyRoomsStub();
    const { env } = mockEnv({ partySignalRooms: rooms });
    const request = makeRequest(`/api/party-signal/state?room=${VALID_SIGNAL_ROOM}`, {
      headers: { Origin: APP_ORIGIN },
    });
    const response = await worker.fetch(request, env);
    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBe(APP_ORIGIN);
    expect(response.headers.get("vary")).toBe("Origin");
    expect(await response.text()).toBe("forwarded");
    expect(idFromName).toHaveBeenCalledWith(VALID_SIGNAL_ROOM);
    expect(get).toHaveBeenCalledWith({ name: "party-room-id" });
    expect(fetch).toHaveBeenCalledWith(request);

    const sameOrigin = await worker.fetch(makeRequest(`/api/party-signal/state?room=${VALID_SIGNAL_ROOM}`), env);
    expect(sameOrigin.status).toBe(200);
  });

  it("validates the live state route method, origin, room and binding", async () => {
    const { env: noRooms } = mockEnv();
    const missingBinding = await worker.fetch(makeRequest(`/api/party-signal/state?room=${VALID_SIGNAL_ROOM}`), noRooms);
    expect(missingBinding.status).toBe(503);

    const { env } = mockEnv({ partySignalRooms: partyRoomsStub().rooms });
    const post = await worker.fetch(makeRequest(`/api/party-signal/state?room=${VALID_SIGNAL_ROOM}`, { method: "POST" }), env);
    expect(post.status).toBe(405);
    const untrusted = await worker.fetch(makeRequest(`/api/party-signal/state?room=${VALID_SIGNAL_ROOM}`, {
      headers: { Origin: "https://evil.example" },
    }), env);
    expect(untrusted.status).toBe(403);
    const invalid = await worker.fetch(makeRequest("/api/party-signal/state?room=short"), env);
    expect(invalid.status).toBe(400);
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

  it("answers repeated Fountain lookups from the edge cache without using KV", async () => {
    const { env, get, put } = mockEnv();
    const upstreamFetch = vi.fn(async () => new Response(JSON.stringify({
      hits: [{ _type: "SHOW", _guid: "fountain-cache-test", info: { title: "Cached Show" } }],
    }), { headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", upstreamFetch);
    const body = JSON.stringify({ id: "podcast:guid:fountain-cache-test" });

    const first = await worker.fetch(jsonPost("/api/fountain/lookup", body), env);
    const second = await worker.fetch(jsonPost("/api/fountain/lookup", body), env);

    expect(first.status).toBe(200);
    expect(first.headers.get("X-Ostrify-Cache")).toBe("miss");
    expect(second.status).toBe(200);
    expect(second.headers.get("X-Ostrify-Cache")).toBe("fresh");
    expect(await second.json()).toEqual(await first.json());
    expect(upstreamFetch).toHaveBeenCalledTimes(1);
    expect(get).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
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

  it("serves an HTML upstream response on /api/fountain/rss as a sandboxed opaque binary response", async () => {
    const upstreamFetch = vi.fn(async () => new Response("<html><script>alert(1)</script></html>", {
      headers: { "Content-Type": "text/html; charset=utf-8" },
    }));
    vi.stubGlobal("fetch", upstreamFetch);
    const { env } = mockEnv();

    const response = await worker.fetch(
      makeRequest("/api/fountain/rss?url=https%3A%2F%2Ffeeds.fountain.fm%2FAbCdEfGhIjKlMnOpQrSt"),
      env,
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/octet-stream");
    expect(response.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(upstreamFetch).toHaveBeenCalledTimes(1);
  });

  it("preserves RSS content type with a sandbox CSP on /api/fountain/rss", async () => {
    const upstreamFetch = vi.fn(async () => new Response("<rss version=\"2.0\"></rss>", {
      headers: { "Content-Type": "application/rss+xml; charset=utf-8" },
    }));
    vi.stubGlobal("fetch", upstreamFetch);
    const { env } = mockEnv();

    const response = await worker.fetch(
      makeRequest("/api/fountain/rss?url=https%3A%2F%2Ffeeds.fountain.fm%2FAbCdEfGhIjKlMnOpQrSt"),
      env,
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/rss+xml; charset=utf-8");
    expect(response.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("serves an HTML upstream response on /api/fountain/rss/by-guid as a sandboxed opaque binary response", async () => {
    const upstreamFetch = vi.fn(async (input: RequestInfo | URL) => {
      const target = String(input);
      if (target.startsWith("https://api.fountain.fm/")) {
        return new Response(JSON.stringify({
          hits: [{ _type: "SHOW", _guid: "test-guid", info: { rss: "https://feed.example.com/feed.xml" } }],
        }), { headers: { "Content-Type": "application/json" } });
      }
      if (target.startsWith("https://cloudflare-dns.com/")) {
        const type = new URL(target).searchParams.get("type");
        return new Response(JSON.stringify({
          Answer: type === "A" ? [{ type: 1, data: "93.184.216.34" }] : [],
        }), { headers: { "Content-Type": "application/dns-json" } });
      }
      return new Response("<svg onload=alert(1)></svg>", {
        headers: { "Content-Type": "image/svg+xml" },
      });
    });
    vi.stubGlobal("fetch", upstreamFetch);
    const { env } = mockEnv();

    const response = await worker.fetch(makeRequest("/api/fountain/rss/by-guid?guid=test-guid"), env);

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/octet-stream");
    expect(response.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  });
});
