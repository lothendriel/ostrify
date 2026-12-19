import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { TestApp } from '@/test/TestApp';
import { classifyStreamPlayback } from '@/lib/sanitize';
import { TunestrPlayerProvider } from './TunestrPlayer';
import { useTunestrPlayer } from '@/lib/tunestrPlayerContext';
import { PlayerContext, type PlayerState } from '@/contexts/PlayerContext';
import { PlayerBar } from './PlayerBar';
import type { TunestrStream } from '@/hooks/useTunestrStreams';

const hls = vi.hoisted(() => ({ loadSource: vi.fn(), attachMedia: vi.fn(), destroy: vi.fn(), on: vi.fn(), configs: [] as unknown[], supported: true }));
vi.mock('hls.js', () => ({
  default: class MockHls {
    static isSupported = () => hls.supported;
    static Events = { ERROR: 'error' };
    loadSource = hls.loadSource;
    attachMedia = hls.attachMedia;
    destroy = hls.destroy;
    on = hls.on;
    constructor(config: unknown) { hls.configs.push(config); }
  },
}));

function stream(url: string): TunestrStream {
  return { id: url, title: 'Test stream', url, externalUrl: url, createdAt: 1, status: 'live', isLive: true, format: 'nip53', origin: 'tunestr',
    track: { id: url, title: 'Test stream', url, source: 'tunestr', pubkey: '', kind: 'music', topics: [], createdAt: 1 } };
}

function OpenStream({ url }: { url: string }) {
  const { openStream } = useTunestrPlayer();
  return <button onClick={() => openStream(stream(url))}>Open stream</button>;
}

function renderPlayer(url: string) {
  return render(<TestApp><TunestrPlayerProvider><OpenStream url={url} /></TunestrPlayerProvider></TestApp>);
}

function renderPlayerWithBar(url: string) {
  const player = {
    queue: [], index: -1, videoActive: false, setVideoActive: vi.fn(), playStation: vi.fn(),
    recommendedQueueIndexes: new Set<number>(), repeat: 'off', shuffle: false, smartShuffle: false,
    volume: 0.8, muted: false, progress: 0, duration: 0, isPlaying: false,
  } as unknown as PlayerState;
  vi.stubGlobal('ResizeObserver', class {
    constructor(_callback: ResizeObserverCallback) {}
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  const result = render(<TestApp>
    <PlayerContext.Provider value={player}>
      <TunestrPlayerProvider>
        <OpenStream url={url} />
        <PlayerBar onQueueToggle={vi.fn()} nowPlayingOpen={false} onNowPlayingToggle={vi.fn()} />
      </TunestrPlayerProvider>
    </PlayerContext.Provider>
  </TestApp>);
  return { ...result, player };
}

describe('TuneStr playback safety and HLS regression', () => {
  beforeEach(() => { vi.clearAllMocks(); hls.configs.length = 0; hls.supported = true; });
  afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it('classifies HTTPS HLS and direct video without allowing arbitrary iframe URLs', () => {
    const hlsUrl = 'https://api.streamroad.money/show/hls/live.m3u8?vt=token';
    expect(classifyStreamPlayback(hlsUrl)).toEqual({ type: 'hls', url: hlsUrl });
    expect(classifyStreamPlayback('https://example.com/video.MP4?token=abc').type).toBe('video');
    expect(classifyStreamPlayback('https://example.com/page?video=live.m3u8').type).toBe('unsupported');
    expect(classifyStreamPlayback('https://example.com/live.m3u8/redirect').type).toBe('unsupported');
    expect(classifyStreamPlayback('http://example.com/live.m3u8').type).toBe('unsupported');
    expect(classifyStreamPlayback('https://user:pass@example.com/live.m3u8').type).toBe('unsupported');
    expect(classifyStreamPlayback('javascript:alert(1)').type).toBe('unsupported');
    expect(classifyStreamPlayback('https://customer-x.cloudflarestream.com/0123456789abcdef0123456789abcdef/iframe').type).toBe('embed');
  });

  it('plays a StreamRoad HLS manifest in the video player and cleans up on close', async () => {
    const url = 'https://api.streamroad.money/show/hls/live.m3u8?vt=token';
    vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockReturnValue('');
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
    renderPlayer(url);
    fireEvent.click(await screen.findByRole('button', { name: 'Open stream' }));
    await waitFor(() => expect(hls.loadSource).toHaveBeenCalledWith(url));
    expect(screen.getByLabelText('Test stream', { selector: 'video' }).tagName).toBe('VIDEO');
    expect(screen.queryByText('This live stream can’t be played here')).not.toBeInTheDocument();
    const config = hls.configs[0] as { xhrSetup: (xhr: XMLHttpRequest, url: string) => void };
    const xhr = { abort: vi.fn(), open: vi.fn(), withCredentials: true };
    config.xhrSetup(xhr as unknown as XMLHttpRequest, 'http://unsafe.example/segment.ts');
    expect(xhr.abort).toHaveBeenCalled();
    expect(xhr.open).not.toHaveBeenCalled();
    config.xhrSetup(xhr as unknown as XMLHttpRequest, 'https://cdn.example/segment.ts');
    expect(xhr.open).toHaveBeenCalledWith('GET', 'https://cdn.example/segment.ts', true);
    expect(xhr.withCredentials).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Close player' }));
    expect(hls.destroy).toHaveBeenCalled();
  });

  it('uses native HLS when hls.js is unavailable and the browser supports it', async () => {
    hls.supported = false;
    const url = 'https://api.streamroad.money/show/hls/live.m3u8?vt=token';
    vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockReturnValue('probably');
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
    renderPlayer(url);
    fireEvent.click(await screen.findByRole('button', { name: 'Open stream' }));
    await waitFor(() => expect(screen.getByLabelText('Test stream', { selector: 'video' })).toHaveAttribute('src', url));
    expect(hls.loadSource).not.toHaveBeenCalled();
  });

  it('prefers hls.js when a browser also reports possible native HLS support', async () => {
    const url = 'https://api.streamroad.money/show/live.m3u8';
    vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockReturnValue('maybe');
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
    renderPlayer(url);
    fireEvent.click(await screen.findByRole('button', { name: 'Open stream' }));
    await waitFor(() => expect(hls.loadSource).toHaveBeenCalledWith(url));
  });

  it('renders direct HTTPS video in the player', async () => {
    const url = 'https://media.example/recording.mp4?token=abc';
    renderPlayer(url);
    fireEvent.click(await screen.findByRole('button', { name: 'Open stream' }));
    expect(screen.getByLabelText('Test stream', { selector: 'video' })).toHaveAttribute('src', url);
    // Only check this URL: an async HLS load from the previous test can still resolve here.
    expect(hls.loadSource).not.toHaveBeenCalledWith(url);
  });

  it('moves a live HLS stream to the player bar and can reopen its video player', async () => {
    const url = 'https://api.streamroad.money/show/hls/live.m3u8?vt=token';
    vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockReturnValue('');
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
    const { player } = renderPlayerWithBar(url);
    fireEvent.click(await screen.findByRole('button', { name: 'Open stream' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Audio only' }));

    expect(player.setVideoActive).toHaveBeenLastCalledWith(false);
    expect(player.playStation).toHaveBeenCalledWith(expect.objectContaining({ id: url, url, source: 'tunestr' }));
    expect(screen.queryByLabelText('Test stream', { selector: 'video' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Back to video' }));
    expect(await screen.findByLabelText('Test stream', { selector: 'video' })).toBeInTheDocument();
    expect(player.setVideoActive).toHaveBeenLastCalledWith(true);
  });

  it('keeps unrelated web pages out of iframes', async () => {
    renderPlayer('https://example.com/stream');
    fireEvent.click(await screen.findByRole('button', { name: 'Open stream' }));
    expect(screen.getByText('This live stream can’t be played here')).toBeInTheDocument();
    expect(screen.queryByTitle('Test stream')).not.toBeInTheDocument();
  });
});
