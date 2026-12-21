import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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
    fireEvent.click(await screen.findByRole('button', { name: 'Audio' }));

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

describe('TuneStr stream player feedback', () => {
  const HLS_URL = 'https://api.streamroad.money/show/hls/live.m3u8?vt=token';
  const CHROME_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
  const SAFARI_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';

  beforeEach(() => {
    vi.clearAllMocks();
    hls.configs.length = 0;
    hls.supported = true;
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
  });
  afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  function emitFatalHlsError() {
    const call = hls.on.mock.calls.find(([event]) => event === 'error');
    const handler = call?.[1] as (event: string, data: Record<string, unknown>) => void;
    act(() => handler('error', { fatal: true, type: 'networkError', details: 'manifestLoadError', url: HLS_URL }));
  }

  it('shows a connecting state until the stream starts playing', async () => {
    vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockReturnValue('');
    renderPlayer(HLS_URL);
    fireEvent.click(await screen.findByRole('button', { name: 'Open stream' }));
    await waitFor(() => expect(hls.loadSource).toHaveBeenCalledWith(HLS_URL));
    expect(screen.getByRole('status')).toHaveTextContent('Connecting to stream…');
    const video = screen.getByLabelText('Test stream', { selector: 'video' });
    fireEvent(video, new Event('playing'));
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('reports an error when a stream never starts', async () => {
    renderPlayer('https://media.example/recording.mp4');
    const open = await screen.findByRole('button', { name: 'Open stream' });
    vi.useFakeTimers();
    fireEvent.click(open);
    expect(screen.getByRole('status')).toHaveTextContent('Connecting to stream…');
    act(() => { vi.advanceTimersByTime(15_000); });
    expect(screen.getByRole('status')).toHaveTextContent('This stream didn’t start. It may have ended — open the stream source to check.');
  });

  it('labels an audio-only HLS stream and offers the audio player', async () => {
    vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockReturnValue('');
    renderPlayer('https://radio.refinerylife.org:8444/hls/refinery_life_radio/live.m3u8');
    fireEvent.click(await screen.findByRole('button', { name: 'Open stream' }));
    await waitFor(() => expect(hls.loadSource).toHaveBeenCalled());
    const video = screen.getByLabelText('Test stream', { selector: 'video' });
    fireEvent.loadedMetadata(video);
    expect(screen.getByRole('status')).toHaveTextContent('This stream is audio only.');
    expect(screen.getByRole('button', { name: 'Listen in audio player' })).toBeInTheDocument();
  });

  it('does not label a video stream as audio only', async () => {
    vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockReturnValue('');
    renderPlayer(HLS_URL);
    fireEvent.click(await screen.findByRole('button', { name: 'Open stream' }));
    await waitFor(() => expect(hls.loadSource).toHaveBeenCalledWith(HLS_URL));
    const video = screen.getByLabelText('Test stream', { selector: 'video' });
    Object.defineProperty(video, 'videoWidth', { value: 1280, configurable: true });
    Object.defineProperty(video, 'videoHeight', { value: 720, configurable: true });
    fireEvent.loadedMetadata(video);
    expect(screen.queryByText('This stream is audio only.')).not.toBeInTheDocument();
  });

  it('does not hand a failed HLS stream to desktop Chrome native playback', async () => {
    vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(CHROME_UA);
    vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockReturnValue('maybe');
    renderPlayer(HLS_URL);
    fireEvent.click(await screen.findByRole('button', { name: 'Open stream' }));
    await waitFor(() => expect(hls.loadSource).toHaveBeenCalledWith(HLS_URL));
    emitFatalHlsError();
    expect(screen.getByRole('status')).toHaveTextContent('The live stream could not be loaded. Please try opening the stream source directly.');
    const video = screen.getByLabelText('Test stream', { selector: 'video' });
    expect(video.getAttribute('src')).toBeNull();
  });

  it('keeps the error until native Safari playback reports metadata', async () => {
    vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(SAFARI_UA);
    vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockReturnValue('maybe');
    renderPlayer(HLS_URL);
    fireEvent.click(await screen.findByRole('button', { name: 'Open stream' }));
    await waitFor(() => expect(hls.loadSource).toHaveBeenCalledWith(HLS_URL));
    emitFatalHlsError();
    const video = screen.getByLabelText('Test stream', { selector: 'video' });
    expect(video).toHaveAttribute('src', HLS_URL);
    expect(screen.getByRole('status')).toHaveTextContent('The live stream could not be loaded. Please try opening the stream source directly.');
    fireEvent.loadedMetadata(video);
    expect(screen.queryByText('The live stream could not be loaded. Please try opening the stream source directly.')).not.toBeInTheDocument();
  });
});
