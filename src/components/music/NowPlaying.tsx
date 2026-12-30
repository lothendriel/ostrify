import { useEffect, useRef, useState, type MouseEvent, type RefObject } from 'react';
import { Link } from 'react-router-dom';
import { AudioLines, ChevronDown, Heart, ListMusic, Pause, Play, Repeat, Repeat1, Shuffle, SkipBack, SkipForward, Sparkles, ThumbsDown, Volume1, Volume2, VolumeX } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Slider } from '@/components/ui/slider';
import { usePlayer } from '@/hooks/usePlayer';
import { useRadioFavorites, type RadioStation } from '@/hooks/useRadioFavorites';
import { useAudiobookLibrary, type AudiobookSource, type SavedAudiobook } from '@/hooks/useAudiobookLibrary';
import { useAudiobookLibrarySync } from '@/hooks/useAudiobookLibrarySync';
import { useLibriVoxBook } from '@/hooks/useLibriVox';
import { useGutenbergAudiobook } from '@/hooks/useGutenbergAudiobooks';
import { fountainShowGuid, formatDuration, isLocalTrack, localTrackId, type Track } from '@/lib/music';
import { useLocalArtworkUrl } from '@/hooks/useLocalMusic';
import { audioDetailPath } from '@/lib/audioDetail';
import { sanitizeUrl } from '@/lib/sanitize';
import { cn } from '@/lib/utils';
import { activeVisualizerPalette, type Season } from '@/lib/colorThemes';
import { useActiveSeason } from '@/hooks/useActiveSeason';
import { corsProxyUrl } from '@/lib/corsProxy';
import { TrackArtwork } from './TrackArtwork';
import { ScratchablePlatter } from './ScratchablePlatter';
import { ArtistLink } from './ArtistLink';
import { LikeButton, PodcastEpisodeSaveButton } from './LikeButton';
import { streamCollectionFor } from '@/hooks/useTunestrStreams';
import { ShareTrackButton } from './ShareTrackButton';
import { PlayerZapButton } from './PlayerZapButton';
import { AudiobookControls } from './AudiobookControls';
import { SyncedLyrics } from './SyncedLyrics';
import { useLyrics } from '@/hooks/useLyrics';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { readVisualiserPreference, writeVisualiserPreference, VISUALISER_CHANGE_EVENT } from '@/lib/visualiserPreference';

type VisualiserStatus = 'loading' | 'active' | 'unavailable';
type VisualiserMode = 'circle' | 'bars' | 'wave' | 'ripples' | 'vinyl' | 'tunnel' | 'lightning' | 'christmas' | 'halloween' | 'thanksgiving' | 'valentines';
/** Holiday visualizers are offered only while their seasonal look is active. Others are available all year. */
const visualiserModes: { value: VisualiserMode; label: string; season?: Season }[] = [
  { value: 'circle', label: 'Circular spectrum' },
  { value: 'bars', label: 'Glowing bars' },
  { value: 'wave', label: 'Flowing waveform' },
  { value: 'ripples', label: 'Ripple rings' },
  { value: 'vinyl', label: 'Vinyl record' },
  { value: 'tunnel', label: 'Spectrum tunnel' },
  { value: 'lightning', label: 'Lightning storm' },
  { value: 'christmas', label: 'Christmas lights & snow', season: 'december' },
  { value: 'halloween', label: 'Ghosts & skeletons', season: 'october' },
  { value: 'thanksgiving', label: 'Falling autumn leaves', season: 'november' },
  { value: 'valentines', label: 'Rising hearts', season: 'valentines' },
];

/** A heart centered on (x, y). `s` is its half-width. */
function drawHeart(ctx: CanvasRenderingContext2D, x: number, y: number, s: number, alpha: number, rgb: string) {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.fillStyle = `rgba(${rgb}, 0.9)`;
  ctx.shadowColor = `rgba(${rgb}, 0.8)`;
  ctx.shadowBlur = 12;
  ctx.beginPath();
  ctx.moveTo(x, y + s * 0.35);
  ctx.bezierCurveTo(x - s * 1.1, y - s * 0.25, x - s * 0.5, y - s * 1.0, x, y - s * 0.4);
  ctx.bezierCurveTo(x + s * 0.5, y - s * 1.0, x + s * 1.1, y - s * 0.25, x, y + s * 0.35);
  ctx.fill();
  ctx.restore();
}

/** A single autumn leaf: a teardrop with a midrib and stem, rotated by `angle`. `s` is its length. */
function drawLeaf(ctx: CanvasRenderingContext2D, x: number, y: number, s: number, angle: number, alpha: number, rgb: string) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.globalAlpha = alpha;
  ctx.fillStyle = `rgba(${rgb}, 0.9)`;
  ctx.shadowColor = `rgba(${rgb}, 0.6)`;
  ctx.shadowBlur = 8;
  ctx.beginPath();
  ctx.moveTo(0, -s * 0.5);
  ctx.quadraticCurveTo(s * 0.5, -s * 0.2, 0, s * 0.5);
  ctx.quadraticCurveTo(-s * 0.5, -s * 0.2, 0, -s * 0.5);
  ctx.fill();
  ctx.shadowBlur = 0;
  ctx.strokeStyle = 'rgba(60, 30, 10, 0.55)';
  ctx.lineWidth = Math.max(0.8, s * 0.04);
  ctx.beginPath();
  ctx.moveTo(0, -s * 0.5);
  ctx.lineTo(0, s * 0.5);
  ctx.moveTo(0, 0);
  ctx.lineTo(s * 0.25, -s * 0.2);
  ctx.moveTo(0, 0);
  ctx.lineTo(-s * 0.25, -s * 0.2);
  ctx.stroke();
  ctx.restore();
}

/** A translucent ghost with a wavy hem and hollow eyes. `s` is its radius. */
function drawGhost(ctx: CanvasRenderingContext2D, x: number, y: number, s: number, alpha: number, rgb: string, time: number) {
  const hem = y + s * 1.2;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.fillStyle = `rgba(${rgb}, 0.8)`;
  ctx.shadowColor = `rgba(${rgb}, 0.9)`;
  ctx.shadowBlur = 18;
  ctx.beginPath();
  ctx.arc(x, y, s, Math.PI, 0);
  ctx.lineTo(x + s, hem);
  const scallops = 4;
  for (let k = 0; k < scallops; k++) {
    const xa = x + s - (k * 2 * s) / scallops;
    const xb = x + s - ((k + 1) * 2 * s) / scallops;
    const wobble = Math.sin(time * 3 + k) * s * 0.08;
    ctx.quadraticCurveTo((xa + xb) / 2, hem - s * 0.42 + wobble, xb, hem);
  }
  ctx.closePath();
  ctx.fill();
  ctx.shadowBlur = 0;
  ctx.fillStyle = 'rgba(20, 10, 35, 0.9)';
  ctx.beginPath();
  ctx.ellipse(x - s * 0.36, y - s * 0.1, s * 0.14, s * 0.2, 0, 0, Math.PI * 2);
  ctx.ellipse(x + s * 0.36, y - s * 0.1, s * 0.14, s * 0.2, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(x, y + s * 0.4, s * 0.18, s * 0.13, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

/** A dancing skeleton standing on (x, footY). `s` scales it; `swing` moves the limbs with the beat. */
function drawSkeleton(ctx: CanvasRenderingContext2D, x: number, footY: number, s: number, alpha: number, swing: number) {
  const hipY = footY - s * 0.9;
  const shoulderY = footY - s * 1.6;
  const headY = footY - s * 1.95;
  const limb = (x0: number, y0: number, len: number, angle: number): [number, number] => [x0 + Math.sin(angle) * len, y0 + Math.cos(angle) * len];
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = 'rgba(245, 240, 225, 0.95)';
  ctx.fillStyle = 'rgba(245, 240, 225, 0.95)';
  ctx.shadowColor = 'rgba(255, 150, 60, 0.8)';
  ctx.shadowBlur = 12;
  ctx.lineCap = 'round';
  ctx.lineWidth = Math.max(2, s * 0.09);
  const bone = (points: [number, number][]) => {
    ctx.beginPath();
    points.forEach(([px, py], i) => (i ? ctx.lineTo(px, py) : ctx.moveTo(px, py)));
    ctx.stroke();
  };
  // Spine, pelvis, and ribs.
  bone([[x, shoulderY], [x, hipY]]);
  bone([[x - s * 0.25, hipY], [x + s * 0.25, hipY]]);
  for (let r = 0; r < 3; r++) {
    const ry = shoulderY + (r + 1) * s * 0.17;
    bone([[x - s * 0.24, ry], [x + s * 0.24, ry]]);
  }
  // Arms: each segment swings opposite the other side.
  const armAngle = 2.1 + swing * 0.7;
  for (const side of [-1, 1]) {
    const [ex, ey] = limb(x, shoulderY, s * 0.45, side * (armAngle - 0.2));
    const [hx, hy] = limb(ex, ey, s * 0.4, side * (armAngle + 0.5 * swing));
    bone([[x, shoulderY], [ex, ey], [hx, hy]]);
  }
  // Legs bend in time with the beat.
  for (const side of [-1, 1]) {
    const legSwing = swing * 0.35 * side;
    const [kx, ky] = limb(x, hipY, s * 0.5, side * 0.2 + legSwing);
    const [fx, fy] = limb(kx, ky, s * 0.5, side * (0.15 - legSwing * 0.6));
    bone([[x, hipY], [kx, ky], [fx, fy]]);
  }
  // Skull with dark eye sockets and a toothy grin.
  ctx.shadowBlur = 0;
  ctx.beginPath();
  ctx.arc(x, headY, s * 0.22, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = 'rgba(15, 8, 20, 0.95)';
  ctx.beginPath();
  ctx.arc(x - s * 0.09, headY - s * 0.02, s * 0.05, 0, Math.PI * 2);
  ctx.arc(x + s * 0.09, headY - s * 0.02, s * 0.05, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(x - s * 0.1, headY + s * 0.1);
  ctx.lineTo(x + s * 0.1, headY + s * 0.1);
  ctx.strokeStyle = 'rgba(15, 8, 20, 0.95)';
  ctx.lineWidth = Math.max(1, s * 0.02);
  ctx.stroke();
  ctx.restore();
}

/** Colors cycled through by each lightning strike. */
const STORM_COLORS = ['#7df9ff', '#ff4fd8', '#b388ff', '#ffe066', '#6dffb0', '#ff8a5c'];

interface LightningPath {
  points: [number, number][];
  color: string;
  width: number;
  born: number;
  life: number;
}

interface StormState {
  bolts: LightningPath[];
  flash: number;
  flashColor: string;
  colorIndex: number;
}

/**
 * Shared beat detector used by the lightning storm and the holiday visualizers.
 * Beats come from the attack (per-frame rise) of low-frequency energy, not its level, so sustained bass still
 * produces a hit on every kick. The threshold follows the track's own average rise. A fallback beat keeps the
 * scene alive when the beat is too soft to cross the threshold.
 */
interface BeatDetector {
  /** Bass energy from the previous frame. */
  previousBass: number;
  /** Slow average of bass rises, so the trigger adapts to how loud the track is. */
  riseAverage: number;
  /** Time of the last beat, in ms. */
  lastBeat: number;
  /** Current bass energy, 0–1, for continuous motion. */
  bass: number;
}

function createBeatDetector(): BeatDetector {
  return { previousBass: 0, riseAverage: 0, lastBeat: 0, bass: 0 };
}

/** Advances the detector by one frame. Returns the beat strength (0–1), or 0 when there is no beat. */
function detectBeat(detector: BeatDetector, values: Uint8Array, now: number): number {
  let bass = 0;
  for (let i = 1; i < 8; i++) bass += values[i];
  bass /= 7 * 255;
  detector.bass = bass;
  const rise = Math.max(0, bass - detector.previousBass);
  detector.previousBass = bass;
  detector.riseAverage += (rise - detector.riseAverage) * 0.03;
  const threshold = Math.max(0.02, detector.riseAverage * 1.6);
  const sinceBeat = now - detector.lastBeat;
  const beat = rise > threshold && sinceBeat > 120;
  const stalled = sinceBeat > 1800 && bass > 0.12;
  if (!beat && !stalled) return 0;
  detector.lastBeat = now;
  return beat ? Math.min(1, 0.45 + (rise - threshold) * 6) : 0.3;
}

/** Midpoint displacement: a jagged path between two points. */
function jaggedPath(x1: number, y1: number, x2: number, y2: number, spread: number, depth: number): [number, number][] {
  if (depth === 0) return [[x1, y1], [x2, y2]];
  const mx = (x1 + x2) / 2 + (Math.random() - 0.5) * spread;
  const my = (y1 + y2) / 2;
  const left = jaggedPath(x1, y1, mx, my, spread / 1.7, depth - 1);
  const right = jaggedPath(mx, my, x2, y2, spread / 1.7, depth - 1);
  return left.concat(right.slice(1));
}

/** Adds a main bolt with a few branches. Each strike is driven by a detected beat. */
function strikeStorm(storm: StormState, width: number, height: number, strength: number, now: number) {
  const nextColor = () => STORM_COLORS[storm.colorIndex++ % STORM_COLORS.length];
  const color = nextColor();
  const x0 = width * (0.12 + Math.random() * 0.76);
  const yEnd = height * (0.6 + Math.random() * 0.35);
  const main = jaggedPath(x0, -10, x0 + (Math.random() - 0.5) * width * 0.08, yEnd, width * 0.12, 6);
  const life = 260 + strength * 240;
  storm.bolts.push({ points: main, color, width: 2 + strength * 2, born: now, life });
  const branches = 2 + Math.floor(Math.random() * 3);
  for (let b = 0; b < branches; b++) {
    const [sx, sy] = main[Math.floor((0.2 + Math.random() * 0.6) * main.length)];
    const direction = Math.random() < 0.5 ? -1 : 1;
    const length = height * (0.12 + Math.random() * 0.2);
    const ex = sx + direction * length * (0.3 + Math.random() * 0.5);
    storm.bolts.push({ points: jaggedPath(sx, sy, ex, sy + length, width * 0.04, 4), color: nextColor(), width: 1.2, born: now, life: life * 0.8 });
  }
  // Keep the sky from filling with stale bolts during very busy passages.
  storm.bolts = storm.bolts.slice(-16);
  storm.flashColor = color;
  storm.flash = Math.max(storm.flash, 0.12 + strength * 0.18);
}

function readVisualiserMode(): VisualiserMode {
  const saved = readVisualiserPreference();
  return visualiserModes.find(mode => mode.value === saved)?.value ?? 'circle';
}

/** Analyse a separate, inaudible CORS-enabled copy; never route the real player through Web Audio. */
function Spectrum({ enabled, mode, onStatus, ambientRef }: { enabled: boolean; mode: VisualiserMode; onStatus: (status: VisualiserStatus) => void; ambientRef: RefObject<HTMLDivElement | null> }) {
  const { current, getPlaybackElement } = usePlayer();
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    if (!enabled || !current) return;
    const primary = getPlaybackElement();
    const canvas = canvasRef.current;
    // iOS can suspend the audible player when another media element starts.
    const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const isLiveRadio = current.source === 'radio-browser';
    if (!primary || !canvas || isIOS || typeof AudioContext === 'undefined') {
      onStatus('unavailable');
      return;
    }

    let disposed = false;
    let frame = 0;
    let sourceUrl = '';
    let lastSync = 0;
    let syncGeneration = 0;
    let failureTimer = 0;
    const audio = new Audio();
    audio.crossOrigin = 'anonymous';
    audio.preload = 'auto';
    let context: AudioContext | undefined;
    try {
      context = new AudioContext();
      const audioContext = context;
      const source = audioContext.createMediaElementSource(audio);
      const analyser = audioContext.createAnalyser();
      analyser.fftSize = 1024;
      analyser.smoothingTimeConstant = 0.8;
      const silent = audioContext.createGain();
      silent.gain.value = 0;
      source.connect(analyser);
      analyser.connect(silent);
      silent.connect(audioContext.destination);
      const values = new Uint8Array(analyser.frequencyBinCount);
      const waveform = new Uint8Array(analyser.fftSize);
      const peaks = new Float32Array(64);
      let ambientLevel = 0;
      let lastAmbientUpdate = 0;
      const storm: StormState = { bolts: [], flash: 0, flashColor: STORM_COLORS[0], colorIndex: 0 };
      // One beat detector drives every beat-synced visualizer, so they all follow the same kicks as the storm.
      const beats = createBeatDetector();
      // Decaying beat level: jumps on each kick and fades between them.
      let beatPulse = 0;
      // When the most recent kick happened (ms), and each bulb's random flash delay (seconds) for that kick.
      let christmasKickTime = -Infinity;
      let christmasDelays: number[] = [];
      // Seconds of the most recent kick for the tunnel and ripple emitters.
      let tunnelKickTime = -Infinity;
      let ripplesKickTime = -Infinity;
      const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

      const draw = () => {
        if (disposed || primary.paused || document.hidden || reducedMotion.matches) return;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        const width = canvas.clientWidth;
        const height = canvas.clientHeight;
        const ratio = Math.min(window.devicePixelRatio || 1, 2);
        if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
          canvas.width = Math.round(width * ratio);
          canvas.height = Math.round(height * ratio);
        }
        ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
        ctx.clearRect(0, 0, width, height);
        analyser.getByteFrequencyData(values);
        // Reuse the existing analyser, updating only a decorative layer rather than React state.
        if (performance.now() - lastAmbientUpdate > 100) {
          lastAmbientUpdate = performance.now();
          let energy = 0;
          for (let i = 1; i < 32; i++) energy += values[i];
          ambientLevel += (energy / (31 * 255) - ambientLevel) * 0.18;
          ambientRef.current?.style.setProperty('--room-energy', ambientLevel.toFixed(3));
        }
        const frequency = (index: number, count: number) => {
          const start = Math.floor(Math.pow(index / count, 2) * (values.length - 1));
          const end = Math.max(start + 1, Math.floor(Math.pow((index + 1) / count, 2) * (values.length - 1)));
          let peak = 0;
          for (let j = start; j < end; j++) peak = Math.max(peak, values[j]);
          return peak / 255;
        };
        // Runs every frame so each beat-synced mode sees the same kicks, not just the mode that owns the detector.
        const beatStrength = detectBeat(beats, values, performance.now());
        const palette = activeVisualizerPalette();
        const gradient = ctx.createLinearGradient(0, height, width, 0);
        gradient.addColorStop(0, palette.stops[0]);
        gradient.addColorStop(0.5, palette.stops[1]);
        gradient.addColorStop(1, palette.stops[2]);
        ctx.strokeStyle = gradient;
        ctx.fillStyle = gradient;
        ctx.lineCap = 'round';
        ctx.shadowColor = `rgba(${palette.glow}, 0.65)`;
        ctx.shadowBlur = 12;

        if (mode === 'circle') {
          const count = 80;
          const cx = width / 2;
          const cy = height / 2;
          const radius = Math.min(width, height) * 0.42;
          const maxLength = Math.min(width, height) * 0.07;
          ctx.lineWidth = Math.max(2, Math.min(width, height) * 0.007);
          // Each kick lifts every spoke, so the ring pulses with the beat as well as the spectrum.
          beatPulse = Math.max(beatStrength, beatPulse * 0.88);
          for (let i = 0; i < count; i++) {
            const level = Math.min(1, frequency(i < count / 2 ? i : count - 1 - i, count / 2) + beatPulse * 0.35);
            const angle = (i / count) * Math.PI * 2 - Math.PI / 2;
            const length = 3 + level * maxLength;
            ctx.globalAlpha = 0.35 + level * 0.65;
            ctx.beginPath();
            ctx.moveTo(cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius);
            ctx.lineTo(cx + Math.cos(angle) * (radius + length), cy + Math.sin(angle) * (radius + length));
            ctx.stroke();
          }
        } else if (mode === 'bars') {
          const count = width < 500 ? 32 : 56;
          const gap = width < 500 ? 4 : 5;
          const barWidth = Math.max(1, (width - gap * (count - 1)) / count);
          beatPulse = Math.max(beatStrength, beatPulse * 0.88);
          for (let i = 0; i < count; i++) {
            const level = Math.min(1, frequency(i, count) + beatPulse * 0.3);
            const barHeight = Math.max(3, level * (height - 16));
            peaks[i] = Math.max(barHeight, peaks[i] - 1.5);
            ctx.globalAlpha = 0.5 + 0.5 * level;
            ctx.beginPath();
            ctx.roundRect(i * (barWidth + gap), height - barHeight, barWidth, barHeight, Math.min(barWidth / 2, 4));
            ctx.fill();
            ctx.fillRect(i * (barWidth + gap), height - peaks[i] - 5, barWidth, 2);
          }
        } else if (mode === 'wave') {
          analyser.getByteTimeDomainData(waveform);
          // Each kick swells the waveform's amplitude, then it settles back to the signal.
          beatPulse = Math.max(beatStrength, beatPulse * 0.88);
          const swell = 1 + beatPulse * 0.5;
          for (let layer = 0; layer < 3; layer++) {
            ctx.globalAlpha = 0.9 - layer * 0.25;
            ctx.lineWidth = 3 - layer * 0.5;
            ctx.beginPath();
            for (let i = 0; i < waveform.length; i += 4) {
              const x = (i / (waveform.length - 1)) * width;
              const envelope = Math.sin(Math.PI * x / width);
              const y = height / 2 + ((waveform[i] - 128) / 128) * swell * height * (0.34 - layer * 0.06) * envelope + (layer - 1) * 8;
              if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
            }
            ctx.stroke();
          }
        } else if (mode === 'tunnel') {
          const time = performance.now() / 1000;
          const cx = width / 2;
          const cy = height / 2;
          const bass = frequency(1, 24);
          const size = Math.min(width, height);
          const glow = ctx.createRadialGradient(cx, cy, size * 0.28, cx, cy, size * 0.5);
          glow.addColorStop(0, `rgba(${palette.ribbons[1]}, 0)`);
          glow.addColorStop(0.65, `rgba(${palette.ribbons[2]}, ${0.10 + bass * 0.14})`);
          glow.addColorStop(1, `rgba(${palette.ribbons[0]}, 0)`);
          ctx.fillStyle = glow;
          ctx.fillRect(0, 0, width, height);

          // Rings emerge from behind the artwork and expand toward the edge of the circle.
          // Each kick starts a new ring at the center, so ring emission follows the beat.
          if (beatStrength > 0) tunnelKickTime = time;
          const ringCount = 6;
          const segments = 64;
          // A kick ring is emitted from the center on each beat, then expands with the others.
          const kickDepth = Math.min(1, (time - tunnelKickTime) / 1.4);
          const drawRing = (depth: number, alpha: number) => {
            const radius = size * (0.39 + Math.pow(depth, 1.4) * 0.09);
            ctx.globalAlpha = alpha;
            ctx.lineWidth = 0.8 + depth * 1.8;
            ctx.shadowBlur = 4 + depth * 8;
            ctx.beginPath();
            for (let i = 0; i <= segments; i++) {
              const angle = i / segments * Math.PI * 2;
              const band = i <= segments / 2 ? i : segments - i;
              const level = frequency(band, segments / 2);
              const contour = radius + size * level * 0.008;
              const x = cx + Math.cos(angle) * contour;
              const y = cy + Math.sin(angle) * contour;
              if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
            }
            ctx.closePath();
            ctx.stroke();
          };
          for (let ring = 0; ring < ringCount; ring++) {
            const depth = (time * 0.16 + ring / ringCount) % 1;
            drawRing(depth, Math.sin(depth * Math.PI) * (0.55 + bass * 0.4));
          }
          if (kickDepth < 1) drawRing(kickDepth, Math.sin(kickDepth * Math.PI) * 0.9);
        } else if (mode === 'ripples') {
          const time = performance.now() / 1000;
          const size = Math.min(width, height);
          const bass = frequency(1, 24);
          const cx = width / 2;
          const cy = height / 2;
          // Each kick emits a fresh ring from the center, so ripples travel out on the beat.
          if (beatStrength > 0) ripplesKickTime = time;
          const kickAge = time - ripplesKickTime;
          const kickPhase = Math.min(1, kickAge / 1.2);
          const kickFade = Math.max(0, 1 - kickPhase);
          if (kickFade > 0.01) {
            ctx.globalAlpha = kickFade * 0.7;
            ctx.lineWidth = 2 + kickFade * 3;
            ctx.beginPath();
            ctx.arc(cx, cy, size * (0.22 + kickPhase * 0.3), 0, Math.PI * 2);
            ctx.stroke();
          }
          for (let i = 0; i < 5; i++) {
            const phase = (time * 0.16 + i / 5) % 1;
            const radius = size * (0.3 + phase * 0.19 + bass * 0.015);
            ctx.globalAlpha = Math.sin(phase * Math.PI) * (0.3 + bass * 0.6);
            ctx.lineWidth = 1.5 + bass * 3;
            ctx.beginPath();
            ctx.arc(cx, cy, radius, 0, Math.PI * 2);
            ctx.stroke();
          }
        } else if (mode === 'vinyl') {
          // The disc turns with the platter, so its sheen and groove marker are fixed to the disc, not the clock.
          const bass = frequency(1, 24);
          const radius = Math.min(width, height) * (0.39 + bass * 0.012);
          const cx = width / 2;
          const cy = height / 2;
          const disc = ctx.createRadialGradient(cx, cy, radius * 0.15, cx, cy, radius);
          disc.addColorStop(0, '#2c293b');
          disc.addColorStop(0.38, '#171621');
          disc.addColorStop(0.8, '#242332');
          disc.addColorStop(1, '#09090e');
          ctx.shadowColor = `rgba(${palette.glow}, ${0.18 + bass * 0.35})`;
          ctx.shadowBlur = 16 + bass * 20;
          ctx.fillStyle = disc;
          ctx.beginPath();
          ctx.arc(cx, cy, radius, 0, Math.PI * 2);
          ctx.fill();
          ctx.shadowBlur = 0;
          ctx.lineWidth = 1;
          ctx.strokeStyle = 'rgba(255,255,255,0.09)';
          for (let i = 0; i < 12; i++) {
            ctx.beginPath();
            ctx.arc(cx, cy, radius * (0.38 + i * 0.05), 0, Math.PI * 2);
            ctx.stroke();
          }
          // Fixed reflections and a groove marker: as the platter turns, they sweep around the disc.
          // Each sheen is built from short segments whose opacity swells and fades along the arc,
          // and it is layered in several widths so the radial edges feather out instead of ending abruptly.
          const drawSheen = (start: number, span: number, lineWidth: number, peakAlpha: number, ringRadius: number) => {
            const segments = 24;
            ctx.lineWidth = lineWidth;
            ctx.lineCap = 'butt';
            for (let s = 0; s < segments; s++) {
              const t = (s + 0.5) / segments;
              ctx.strokeStyle = `rgba(200, 244, 232, ${(peakAlpha * Math.sin(Math.PI * t) ** 1.5).toFixed(3)})`;
              const a0 = start + (span * s) / segments;
              const a1 = start + (span * (s + 1)) / segments + 0.002;
              ctx.beginPath();
              ctx.arc(cx, cy, ringRadius, a0, a1);
              ctx.stroke();
            }
          };
          for (let i = 0; i < 2; i++) {
            const start = i * Math.PI - 0.15;
            drawSheen(start, 0.85, radius * 0.16, 0.07, radius * 0.7);
            drawSheen(start + 0.06, 0.73, radius * 0.09, 0.07, radius * 0.7);
            drawSheen(start + 0.12, 0.6, radius * 0.04, 0.09, radius * 0.7);
          }
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.45)';
          ctx.lineWidth = Math.max(2, radius * 0.02);
          ctx.beginPath();
          ctx.moveTo(cx + radius * 0.86, cy);
          ctx.lineTo(cx + radius * 0.97, cy);
          ctx.stroke();
        } else if (mode === 'lightning') {
          // Beats are detected from the attack of low-frequency energy, not its level. Sustained 808s and
          // heavy bass keep the level high, so a level threshold would stop firing. A rise per frame still
          // spikes on every kick. The threshold follows the track's own average rise, so loud and quiet mixes both work.
          const now = performance.now();
          if (beatStrength > 0) strikeStorm(storm, width, height, beatStrength, now);
          storm.bolts = storm.bolts.filter(bolt => now - bolt.born < bolt.life);
          if (storm.flash > 0.01) {
            ctx.globalAlpha = Math.min(0.6, storm.flash);
            ctx.fillStyle = storm.flashColor;
            ctx.fillRect(0, 0, width, height);
          }
          storm.flash *= 0.86;
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          for (const bolt of storm.bolts) {
            const age = (now - bolt.born) / bolt.life;
            // Strikes appear instantly, then flicker out.
            const fade = age < 0.1 ? 1 : (1 - age) / 0.9;
            const trace = () => {
              ctx.beginPath();
              bolt.points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
            };
            trace();
            ctx.globalAlpha = fade * 0.5;
            ctx.strokeStyle = bolt.color;
            ctx.lineWidth = bolt.width * 5;
            ctx.shadowColor = bolt.color;
            ctx.shadowBlur = 30;
            ctx.stroke();
            trace();
            ctx.globalAlpha = fade;
            ctx.lineWidth = bolt.width * 1.6;
            ctx.shadowBlur = 14;
            ctx.stroke();
            trace();
            ctx.strokeStyle = '#ffffff';
            ctx.lineWidth = Math.max(1, bolt.width * 0.5);
            ctx.shadowBlur = 0;
            ctx.stroke();
          }
        } else if (mode === 'halloween') {
          const time = performance.now() / 1000;
          // Each detected kick jumps the pulse, which then decays until the next beat.
          beatPulse = Math.max(beatStrength, beatPulse * 0.88);
          const pulse = beatPulse;
          // Ghosts drift in the upper room and bob on the beat.
          const ghostCount = width < 500 ? 5 : 8;
          const ghostTints = ['230, 225, 255', '255, 190, 120'];
          for (let i = 0; i < ghostCount; i++) {
            const level = frequency(2 + i * 2, 24);
            const x = ((i + 0.5) / ghostCount) * width + Math.sin(time * 0.6 + i * 1.7) * width * 0.03;
            const y = height * (0.12 + ((i * 0.37) % 0.3)) - pulse * height * 0.04 + Math.sin(time * 1.4 + i) * 8;
            const size = Math.min(width, height) * (0.05 + ((i * 7) % 3) * 0.01);
            drawGhost(ctx, x, y, size, 0.3 + level * 0.45, ghostTints[i % 2], time + i);
          }
          // Skeletons dance along the floor, alternating which side bounces on the beat.
          const skeletonCount = width < 500 ? 3 : 5;
          for (let i = 0; i < skeletonCount; i++) {
            const phase = i % 2 === 0 ? 0 : Math.PI;
            const swing = Math.sin(time * 6 + phase) * 0.6 + pulse * 0.6 * (i % 2 ? -1 : 1);
            const lift = pulse * height * 0.04 * (i % 2 ? 0.6 : 1);
            const x = ((i + 0.5) / skeletonCount) * width;
            const size = Math.min(width, height) * 0.09;
            drawSkeleton(ctx, x, height * 0.9 - lift, size, 0.55 + pulse * 0.35, swing);
          }
        } else if (mode === 'thanksgiving') {
          const time = performance.now() / 1000;
          beatPulse = Math.max(beatStrength, beatPulse * 0.88);
          const bass = beatPulse;
          const mid = frequency(10, 24);
          // Leaves fall at varied speeds, sway side to side, and spin faster on bass hits.
          const leaves = width < 500 ? 26 : 42;
          const leafColors = ['217, 130, 43', '242, 192, 120', '190, 70, 30', '138, 75, 31'];
          for (let i = 0; i < leaves; i++) {
            const seedX = ((i * 73.73) % 100) / 100;
            const seedY = ((i * 37.17) % 100) / 100;
            const fall = 14 + ((i * 29) % 7) * 4;
            const y = ((seedY * height + time * fall) % (height + 40)) - 20;
            const x = seedX * width + Math.sin(time * 0.9 + i * 1.3) * (14 + mid * 18);
            const size = Math.min(width, height) * (0.025 + ((i * 13) % 5) * 0.006);
            const angle = time * (0.6 + ((i * 7) % 4) * 0.2) * (i % 2 ? 1 : -1) + bass * 2 * (i % 3 ? 1 : -1);
            drawLeaf(ctx, x, y, size * (1 + bass * 0.25), angle, 0.45 + frequency(i % 24, 24) * 0.4, leafColors[i % leafColors.length]);
          }
        } else if (mode === 'valentines') {
          const time = performance.now() / 1000;
          // Each detected kick pushes the hearts up and swells them, then they settle.
          beatPulse = Math.max(beatStrength, beatPulse * 0.88);
          const pulse = beatPulse;
          const heartCount = width < 500 ? 14 : 24;
          const heartColors = ['255, 84, 141', '255, 155, 199', '255, 231, 241', '255, 110, 150'];
          for (let i = 0; i < heartCount; i++) {
            const seedX = ((i * 73.73) % 100) / 100;
            const seedY = ((i * 37.17) % 100) / 100;
            const rise = 16 + ((i * 29) % 7) * 4;
            // Hearts rise from below the room and wrap back around when they leave the top.
            const y = height + 30 - ((seedY * height + time * rise) % (height + 60));
            const x = seedX * width + Math.sin(time * 0.8 + i * 1.1) * (10 + pulse * 14);
            const size = Math.min(width, height) * (0.02 + ((i * 13) % 5) * 0.005) * (1 + pulse * 0.4);
            drawHeart(ctx, x, y, size, 0.35 + frequency(i % 24, 24) * 0.5, heartColors[i % heartColors.length]);
          }
        } else if (mode === 'christmas') {
          const time = performance.now() / 1000;
          beatPulse = Math.max(beatStrength, beatPulse * 0.88);
          const bass = beatPulse;
          // Snowfall drifts behind the garland and quickens its sparkle on bass hits.
          const flakes = width < 500 ? 40 : 70;
          ctx.shadowColor = 'rgba(255, 255, 255, 0.8)';
          ctx.fillStyle = '#ffffff';
          for (let i = 0; i < flakes; i++) {
            const seedX = ((i * 73.73) % 100) / 100;
            const seedY = ((i * 37.17) % 100) / 100;
            const speed = 12 + ((i * 29) % 7) * 4;
            const x = seedX * width + Math.sin(time * 0.7 + i) * 10;
            const y = (seedY * height + time * speed) % height;
            const radius = 0.8 + ((i * 13) % 5) / 5 * 1.6 + bass * 1.5;
            ctx.globalAlpha = 0.3 + ((i * 7) % 5) / 10 + bass * 0.2;
            ctx.shadowBlur = 6;
            ctx.beginPath();
            ctx.arc(x, y, radius, 0, Math.PI * 2);
            ctx.fill();
          }
          // The garland is a sagging wire with bulbs that brighten with each band of the spectrum.
          const wireY = (t: number) => height * 0.08 + 4 * height * 0.14 * t * (1 - t);
          ctx.globalAlpha = 0.8;
          ctx.shadowBlur = 0;
          ctx.strokeStyle = 'rgba(20, 70, 45, 0.9)';
          ctx.lineWidth = 2;
          ctx.beginPath();
          for (let x = 0; x <= width; x += 4) {
            const y = wireY(x / width);
            if (x === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
          }
          ctx.stroke();
          // Each kick gives every bulb a random delay, so the flashes scatter across the garland in no fixed direction.
          // Bulbs sit fully dark between flashes; each one flashes once, then fades back to dark.
          const bulbColors = ['#ff4d4d', '#3ddc84', '#ffd166', '#5ab8ff'];
          const bulbs = width < 500 ? 14 : 22;
          if (beatStrength > 0) {
            christmasKickTime = performance.now();
            christmasDelays = Array.from({ length: bulbs }, () => Math.random() * 0.4);
          }
          const sinceKick = (performance.now() - christmasKickTime) / 1000;
          const flashLength = 0.35;
          for (let i = 0; i < bulbs; i++) {
            const t = (i + 0.5) / bulbs;
            const age = sinceKick - (christmasDelays[i] ?? 0);
            const flash = age >= 0 && age < flashLength ? 1 - age / flashLength : 0;
            const color = bulbColors[i % bulbColors.length];
            if (flash <= 0.01) continue;
            ctx.fillStyle = color;
            ctx.shadowColor = color;
            ctx.shadowBlur = 6 + flash * 18;
            ctx.globalAlpha = flash;
            ctx.beginPath();
            ctx.arc(t * width, wireY(t) + 6, 3 + flash * 4, 0, Math.PI * 2);
            ctx.fill();
          }
        }
        ctx.globalAlpha = 1;
        ctx.shadowBlur = 0;
        // A second live connection has its own timeline and cannot be sought to the
        // audible stream's currentTime. Its bars may lag or lead slightly.
        if (!isLiveRadio && performance.now() - lastSync > 2000) {
          lastSync = performance.now();
          if (Number.isFinite(primary.currentTime) && Math.abs(audio.currentTime - primary.currentTime) > 0.5) {
            try { audio.currentTime = primary.currentTime; } catch { /* Wait for metadata. */ }
          }
        }
        frame = requestAnimationFrame(draw);
      };
      const stop = () => {
        syncGeneration++;
        window.clearTimeout(failureTimer);
        cancelAnimationFrame(frame);
        ambientLevel = 0;
        ambientRef.current?.style.removeProperty('--room-energy');
        audio.pause();
        if (isLiveRadio && sourceUrl) {
          // Disconnect the extra live stream when it is not being visualised.
          audio.removeAttribute('src');
          audio.load();
          sourceUrl = '';
        }
      };
      const sync = () => {
        stop();
        if (disposed || primary.paused || document.hidden || reducedMotion.matches) return;
        const localSource = isLocalTrack(current) ? primary.currentSrc || primary.src : '';
        const nextUrl = localSource.startsWith('blob:') ? localSource : sanitizeUrl(primary.currentSrc || primary.src || current.url);
        if (!nextUrl) { onStatus('unavailable'); return; }
        if (sourceUrl !== nextUrl) {
          sourceUrl = nextUrl;
          // Podcast publishers rarely send CORS headers, so the analysis copy goes through Ostrify's proxy.
          // The audible player keeps the publisher's URL.
          audio.src = current.source === 'podcast-index' ? corsProxyUrl(nextUrl) : nextUrl;
          audio.load();
          onStatus('loading');
        }
        audio.playbackRate = primary.playbackRate;
        if (!isLiveRadio && Number.isFinite(primary.currentTime)) {
          try { audio.currentTime = primary.currentTime; } catch { /* Retry after metadata. */ }
        }
        const generation = syncGeneration;
        failureTimer = window.setTimeout(() => {
          if (!disposed && generation === syncGeneration) { stop(); onStatus('unavailable'); }
        }, 15000);
        void audioContext.resume().then(() => {
          if (disposed || generation !== syncGeneration) return;
          return audio.play();
        }).then(() => {
          if (disposed || generation !== syncGeneration || primary.paused || document.hidden || reducedMotion.matches) return;
          window.clearTimeout(failureTimer);
          onStatus('active');
          cancelAnimationFrame(frame);
          frame = requestAnimationFrame(draw);
        }).catch(() => { if (!disposed && generation === syncGeneration) { stop(); onStatus('unavailable'); } });
      };
      const onError = () => { if (!disposed) { stop(); onStatus('unavailable'); } };
      const onMetadata = () => {
        if (!isLiveRadio && Number.isFinite(primary.currentTime)) {
          try { audio.currentTime = primary.currentTime; } catch { /* Source may not be seekable. */ }
        }
      };
      audio.addEventListener('error', onError);
      audio.addEventListener('loadedmetadata', onMetadata);
      primary.addEventListener('playing', sync);
      primary.addEventListener('pause', stop);
      primary.addEventListener('seeking', sync);
      primary.addEventListener('ratechange', sync);
      primary.addEventListener('loadeddata', sync);
      document.addEventListener('visibilitychange', sync);
      reducedMotion.addEventListener('change', sync);
      sync();
      return () => {
        disposed = true;
        stop();
        audio.removeEventListener('error', onError);
        audio.removeEventListener('loadedmetadata', onMetadata);
        primary.removeEventListener('playing', sync);
        primary.removeEventListener('pause', stop);
        primary.removeEventListener('seeking', sync);
        primary.removeEventListener('ratechange', sync);
        primary.removeEventListener('loadeddata', sync);
        document.removeEventListener('visibilitychange', sync);
        reducedMotion.removeEventListener('change', sync);
        audio.removeAttribute('src');
        audio.load();
        void audioContext.close();
      };
    } catch {
      if (context) void context.close();
      onStatus('unavailable');
    }
  }, [enabled, mode, current?.id, current?.url, current?.source, getPlaybackElement, onStatus, ambientRef]);

  return <canvas ref={canvasRef} aria-hidden="true" className="h-full w-full" />;
}

const actionClass = 'size-11 rounded-full text-white/70 hover:bg-white/10 hover:text-white focus-visible:ring-green-300';

export function RadioFavoriteButton({ track, station, className, iconClassName }: { track: Track; station?: RadioStation; className?: string; iconClassName?: string }) {
  const { favorites, toggleFavorite } = useRadioFavorites();
  const id = /^radio-browser:([\da-f-]{36})$/i.exec(track.id)?.[1];
  const saved = favorites.find(station => station.id === id);
  return <Button type="button" variant="ghost" size="icon" className={cn('size-8 rounded-full text-muted-foreground hover:text-foreground', saved && 'text-primary', className)} aria-label={`${saved ? 'Remove' : 'Add'} ${track.title} ${saved ? 'from' : 'to'} favorite radio stations`} title={saved ? 'Remove from favorite radio stations' : 'Save to favorite radio stations'} aria-pressed={!!saved} disabled={!id} onClick={() => {
    if (!id) return;
    toggleFavorite(saved ?? (station?.id.toLowerCase() === id.toLowerCase() ? station : { id, name: track.title, url: sanitizeUrl(track.url), image: sanitizeUrl(track.image), location: track.artist === 'Live radio' ? '' : track.artist ?? '', tags: track.topics.join(' · '), hls: track.mimeType === 'application/vnd.apple.mpegurl' || /\.m3u8(?:[?#]|$)/i.test(track.url) }));
  }}><Heart className={cn('size-4', iconClassName, saved && 'fill-current')} /></Button>;
}

function AudiobookFavoriteButton({ track, source, catalogId }: { track: Track; source: AudiobookSource; catalogId: string }) {
  const library = useAudiobookLibrary();
  const sync = useAudiobookLibrarySync();
  const favorite = library.isFavorite(catalogId, source);
  const existing = library.getBook(`${source}:${catalogId}`);
  const librivox = useLibriVoxBook(source === 'librivox' ? catalogId : undefined);
  const gutenberg = useGutenbergAudiobook(source === 'gutenberg' ? catalogId : undefined);
  const details = source === 'librivox' ? librivox.data : gutenberg.data;
  const cover = sanitizeUrl(track.image);
  const book: SavedAudiobook = existing ?? { id: `${source}:${catalogId}`, source, catalogId, title: details?.title ?? track.album ?? track.title, author: details?.author ?? track.artist ?? 'Unknown author', covers: details?.covers ?? (cover ? [cover] : []), language: details?.language, duration: details?.duration, sectionCount: details?.sectionCount ?? 0 };
  return <Button type="button" variant="ghost" size="icon" className={cn(actionClass, favorite && 'text-green-300')} aria-label={`${favorite ? 'Remove' : 'Add'} ${book.title} ${favorite ? 'from' : 'to'} favorite audiobooks`} aria-pressed={favorite} onClick={() => { sync.requestSyncSoon(); library.toggleFavorite(book); }}><Heart className={cn('size-5', favorite && 'fill-current')} /></Button>;
}

function ListeningRoomLike({ track }: { track: Track }) {
  if (isLocalTrack(track)) return null;
  if (track.source === 'radio-browser') return <RadioFavoriteButton track={track} className={cn(actionClass, 'aria-pressed:text-green-300')} iconClassName="size-5" />;
  if (track.kind === 'podcast') return <PodcastEpisodeSaveButton track={track} size={20} className={`${actionClass} aria-pressed:text-green-300`} />;
  const chapter = /^(librivox|gutenberg):([a-z0-9][a-z0-9_-]{0,159})(?::|$)/i.exec(track.id);
  if (track.kind === 'audiobook' && chapter && (chapter[1] === 'librivox' || chapter[1] === 'gutenberg')) return <AudiobookFavoriteButton track={track} source={chapter[1]} catalogId={chapter[2]} />;
  return <LikeButton trackId={track.id} collection={streamCollectionFor(track)} size={20} className={`${actionClass} aria-pressed:text-green-300`} />;
}

/** Not-for-me for the current Smart Shuffle recommendation. Save is the Like button beside it. */
function ListeningRoomRecommendationActions({ track, onNotForMe }: { track: Track; onNotForMe: () => void }) {
  return <Button type="button" variant="ghost" size="icon" className={actionClass} aria-label={`Not for me: skip ${track.title}`} title="Not for me — skip this recommendation" onClick={onNotForMe}><ThumbsDown className="size-5" /></Button>;
}

export function NowPlaying({ open, onOpenChange, onQueueToggle }: { open: boolean; onOpenChange: (open: boolean) => void; onQueueToggle?: () => void }) {
  const player = usePlayer();
  const { current } = player;
  // Opening the listening room is the listener's opt-in for this session.
  const [status, setStatus] = useState<VisualiserStatus>('loading');
  const [mode, setMode] = useState<VisualiserMode>(readVisualiserMode);
  useEffect(() => {
    const update = () => setMode(readVisualiserMode());
    window.addEventListener(VISUALISER_CHANGE_EVENT, update);
    return () => window.removeEventListener(VISUALISER_CHANGE_EVENT, update);
  }, []);
  const ambientRef = useRef<HTMLDivElement>(null);
  const [reducedMotion, setReducedMotion] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  useEffect(() => {
    const preference = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setReducedMotion(preference.matches);
    preference.addEventListener('change', update);
    return () => preference.removeEventListener('change', update);
  }, []);
  const isRadio = current?.source === 'radio-browser';
  const isLocal = isLocalTrack(current);
  const localArtwork = useLocalArtworkUrl(isLocal && current ? localTrackId(current) : undefined);
  const activeSeason = useActiveSeason();
  // Holiday visualizers are listed only while their seasonal look is applied to the page.
  const availableModes = visualiserModes.filter(option => !option.season || option.season === activeSeason);
  const effectiveMode: VisualiserMode = availableModes.some(option => option.value === mode) ? mode : 'circle';
  const artworkVisualiser = effectiveMode === 'circle' || effectiveMode === 'ripples' || effectiveMode === 'vinyl' || effectiveMode === 'tunnel';
  // Full-room visualizers (storm and snow) draw behind the content, so their canvas lives in the background layer.
  const backgroundVisualiser = effectiveMode === 'lightning' || effectiveMode === 'christmas' || effectiveMode === 'halloween' || effectiveMode === 'thanksgiving' || effectiveMode === 'valentines';
  const bottomVisualiser = !artworkVisualiser && !backgroundVisualiser;
  const vinylActive = mode === 'vinyl' && status === 'active' && player.isPlaying && !reducedMotion;
  const artwork = localArtwork ?? sanitizeUrl(current?.image);
  const lyricsSource = current && current.kind !== 'audiobook' && current.source !== 'radio-browser' && !isLocalTrack(current) ? current : undefined;
  const lyrics = useLyrics(lyricsSource);
  const [lyricsOpen, setLyricsOpen] = useState(false);
  const changeMode = (value: string) => {
    const next = availableModes.find(option => option.value === value)?.value;
    if (!next) return;
    setStatus('loading');
    setMode(next);
    writeVisualiserPreference(next);
  };
  const control = 'inline-flex size-11 items-center justify-center rounded-full text-white/70 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-green-300 disabled:opacity-30';
  const isSilent = player.muted || player.volume === 0;
  const VolumeIcon = isSilent ? VolumeX : player.volume < 0.5 ? Volume1 : Volume2;

  const changeOpen = (value: boolean) => {
    if (!value) setStatus('loading');
    onOpenChange(value);
  };
  // Phone-only transport: mirrors the player bar so the room is usable without it.
  const canSeek = !isRadio && !!current && !player.videoActive && player.duration > 0;
  const canGoNext = !isRadio && !!current && (player.index < player.queue.length - 1 || player.repeat === 'all' || (player.shuffle && player.queue.length > 1));
  const upNext = player.index >= 0 ? player.queue.slice(player.index + 1, player.index + 4) : [];
  const closeOnNavigation = (event: MouseEvent<HTMLElement>) => {
    const target = event.target;
    if (target instanceof Element && target.closest('a') && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) changeOpen(false);
  };
  let podcastShowPath = '/podcasts';
  if (current?.kind === 'podcast') {
    const guid = fountainShowGuid(current.showId);
    if (guid) podcastShowPath = `/podcasts/fountain/${encodeURIComponent(guid)}`;
    else if (current.showId && /^podcast-index:\d{1,12}$/.test(current.showId)) podcastShowPath = `/podcasts?source=directory&show=${encodeURIComponent(current.showId)}`;
    else if (/^[0-9a-f]{64}$/i.test(current.pubkey)) podcastShowPath = `/podcasts/show/${current.pubkey.toLowerCase()}`;
  }

  return <section aria-label="Listening room" className="relative isolate flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto bg-[#100e1d] pb-[env(safe-area-inset-bottom)] text-white md:pb-0">
      <div ref={ambientRef} aria-hidden="true" className={cn('listening-atmosphere pointer-events-none absolute inset-0 overflow-hidden', player.isPlaying && 'listening-atmosphere-playing')}>
        {backgroundVisualiser ? <>
          <div className={cn('absolute inset-0', effectiveMode === 'christmas' ? 'bg-[radial-gradient(ellipse_at_50%_-10%,#1d4a33,#0c2118_55%,#050e0a)]' : effectiveMode === 'halloween' ? 'bg-[radial-gradient(ellipse_at_50%_-10%,#4a1a2e,#1a0a1c_55%,#080409)]' : effectiveMode === 'thanksgiving' ? 'bg-[radial-gradient(ellipse_at_50%_-10%,#5a3217,#2a170b_55%,#120a05)]' : effectiveMode === 'valentines' ? 'bg-[radial-gradient(ellipse_at_50%_-10%,#5c1838,#22091a_55%,#0b0408)]' : 'bg-[radial-gradient(ellipse_at_50%_-10%,#3b1d6e,#140b2e_55%,#06040e)]')} />
          <div className="absolute inset-0"><Spectrum enabled={open} mode={effectiveMode} onStatus={setStatus} ambientRef={ambientRef} /></div>
          <div className="absolute inset-0 bg-[linear-gradient(180deg,rgba(8,7,18,0.15),rgba(8,7,18,0.35)_60%,rgba(8,7,18,0.7))]" />
        </> : <>
          {artwork && <img src={artwork} alt="" className="absolute inset-0 size-full scale-110 object-cover opacity-85 blur-[28px] saturate-125" />}
          <div className="absolute inset-0 bg-[linear-gradient(110deg,rgba(12,8,28,0.55),rgba(15,11,29,0.54)_55%,rgba(6,18,25,0.75))]" />
          <div className="listening-bloom listening-bloom-violet" />
          <div className="listening-bloom listening-bloom-green" />
          <div className="listening-reactive-glow" />
          <div className="absolute inset-0 bg-[linear-gradient(90deg,rgba(8,7,18,0.12),rgba(8,7,18,0.25)_48%,rgba(8,7,18,0.65))]" />
        </>}
      </div>
      <header className="relative flex shrink-0 items-center justify-between px-5 py-4 sm:px-10 sm:py-6">
        <div><p className="text-[10px] font-bold uppercase tracking-[0.24em] text-green-300">Ostrify / listening room</p><p className="mt-1 text-sm text-white/65">A little space for sound</p></div>
        <button type="button" className={control} aria-label="Close listening room" onClick={() => changeOpen(false)}><ChevronDown className="size-6" /></button>
      </header>
      {current ? <main className="relative mx-auto flex w-full max-w-6xl flex-1 shrink-0 flex-col justify-center gap-4 px-6 pb-8 sm:px-10 lg:flex-row lg:items-center lg:gap-12">
        <div className="relative mx-auto flex aspect-square w-full max-w-[340px] shrink-0 items-center justify-center sm:max-w-[430px] lg:w-[45%] lg:max-w-[500px]">
          <div aria-hidden="true" className="absolute inset-[14%] rounded-full bg-emerald-300/20 blur-3xl" />
          <div aria-hidden="true" className="absolute inset-[12%] rounded-full border border-white/10" />
          {effectiveMode === 'vinyl' ? (
            // The disc and the cover share one platter so they turn and scratch together.
            // Keeping this tree shape stable across play/pause avoids remounting the visualiser.
            <>
              <ScratchablePlatter enabled={vinylActive} className="absolute inset-0">
                <div className="pointer-events-none absolute inset-0"><Spectrum enabled={open} mode={effectiveMode} onStatus={setStatus} ambientRef={ambientRef} /></div>
                {/* The cover stays label-sized and round when paused, so it never spills past the record. */}
              <TrackArtwork track={current} priority rounded="rounded-full" className="aspect-square w-[26%] shadow-[0_25px_80px_rgba(0,0,0,0.55)] ring-1 ring-white/20" />
              </ScratchablePlatter>
              {/* The spindle is fixed above the platter, so it stays still while the record turns. */}
              <div aria-hidden="true" className="pointer-events-none absolute left-1/2 top-1/2 z-10 -translate-x-1/2 -translate-y-1/2">
                <div className="size-5 rounded-full bg-[radial-gradient(circle_at_35%_30%,#ffffff,#9ca3af_40%,#3f3f46_80%,#18181b)] shadow-[0_2px_6px_rgba(0,0,0,0.7)] ring-1 ring-black/60 sm:size-6" />
              </div>
            </>
          ) : (
            <>
              {artworkVisualiser && <div className="pointer-events-none absolute inset-0"><Spectrum enabled={open} mode={effectiveMode} onStatus={setStatus} ambientRef={ambientRef} /></div>}
              <TrackArtwork track={current} priority rounded="rounded-2xl" className="aspect-square w-[58%] shadow-[0_25px_80px_rgba(0,0,0,0.55)] ring-1 ring-white/20 sm:rounded-3xl" />
            </>
          )}
        </div>
        <div className="mx-auto flex w-full min-w-0 max-w-xl flex-col lg:mx-0">
          <div className="min-w-0 text-center lg:text-left" onClick={closeOnNavigation}>
            <p className="mb-2 text-xs font-bold uppercase tracking-[0.2em] text-green-300">{isLocal ? 'Local file' : isRadio ? 'Live radio' : current.kind === 'podcast' ? 'Podcast' : current.kind === 'audiobook' ? 'Audiobook' : 'In your ears'}</p>
            <h2 className="min-w-0 text-2xl font-bold tracking-tight sm:text-4xl">{isLocal ? <span title={current.title} className="block truncate">{current.title}</span> : <Link to={isRadio ? '/radio' : audioDetailPath(current)} title={current.title} className="block truncate rounded-sm hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-green-300">{current.title}</Link>}</h2>
            <div className="mt-2 truncate text-base text-white/65 sm:text-lg" title={current.artist || undefined}>
              {isLocal ? <span>{current.artist || 'Local file'}</span> : isRadio ? <Link to="/radio" className="hover:text-white hover:underline focus-visible:outline-2 focus-visible:outline-green-300">{current.artist || 'Live radio'}</Link> : current.kind === 'podcast' ? <Link to={podcastShowPath} className="hover:text-white hover:underline focus-visible:outline-2 focus-visible:outline-green-300">{current.artist || 'Podcast show'}</Link> : <ArtistLink pubkey={current.pubkey} artistId={current.artistId} artistPubkey={current.artistPubkey} podcastIndexFeedId={current.source === 'podcast-index' && current.kind === 'music' ? current.podcastIndexFeedId : undefined} podcastIndexEpisodeId={current.source === 'podcast-index' && current.kind === 'music' && !current.podcastIndexFeedId ? current.podcastIndexEpisodeId ?? Number(/^podcast-index:episode:id:([1-9]\d{0,11})$/.exec(current.id)?.[1]) : undefined} fallbackName={current.artist} isUnverifiedArtist={!!current.event && !!current.artist} stopPropagation={false} className="hover:!text-white focus-visible:outline-2 focus-visible:outline-green-300" />}
            </div>
          </div>
          {/* Phone-only transport. Desktop keeps the player bar as the single set of controls. */}
          <div className="mt-6 md:hidden" aria-label="Playback controls">
            {isRadio ? <div className="flex items-center justify-center gap-2 text-xs font-semibold uppercase tracking-wider text-green-300"><span className="size-2 rounded-full bg-red-500" aria-hidden="true" /> Live radio</div> : <div className="flex items-center gap-2">
              <span className="w-11 text-right text-xs tabular-nums text-white/70">{formatDuration(player.progress)}</span>
              <Slider
                value={[player.duration ? (player.progress / player.duration) * 100 : 0]}
                max={100}
                step={0.1}
                onValueChange={([v]) => { if (player.duration) player.seek((v / 100) * player.duration); }}
                aria-label="Seek"
                disabled={!canSeek}
                className="flex-1"
              />
              <span className="w-11 text-xs tabular-nums text-white/70">{formatDuration(player.duration)}</span>
            </div>}
            <div className="mt-4 flex items-center justify-center gap-4">
              {!isRadio && <button type="button" onClick={player.cycleShuffleSmart} disabled={player.videoActive} aria-label={player.shuffle ? 'Shuffle on' : player.smartShuffle ? 'Smart Shuffle on' : 'Shuffle and Smart Shuffle off'} aria-pressed={player.shuffle || player.smartShuffle} className={cn(control, 'size-11', (player.shuffle || player.smartShuffle) && 'text-green-300')}>{player.smartShuffle ? <Sparkles className="size-5" /> : <Shuffle className="size-5" />}</button>}
              <button type="button" onClick={player.previous} disabled={!current || isRadio || player.videoActive} aria-label="Previous" className={cn(control, 'size-12')}><SkipBack className="size-6 fill-current" /></button>
              <button type="button" onClick={player.togglePlay} disabled={!current || player.videoActive} aria-label={player.isPlaying ? 'Pause' : 'Play'} className="inline-flex size-16 items-center justify-center rounded-full bg-white text-[#100e1d] shadow-[0_10px_30px_rgba(0,0,0,0.4)] transition-transform active:scale-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-green-300 disabled:opacity-30">
                {player.isPlaying ? <Pause className="size-7 fill-current" /> : <Play className="ml-1 size-7 fill-current" />}
              </button>
              <button type="button" onClick={player.next} disabled={!canGoNext || player.videoActive} aria-label="Next" className={cn(control, 'size-12')}><SkipForward className="size-6 fill-current" /></button>
              {!isRadio && <button type="button" onClick={player.cycleRepeat} disabled={player.videoActive} aria-label={`Repeat: ${player.repeat}`} aria-pressed={player.repeat !== 'off'} className={cn(control, 'size-11', player.repeat !== 'off' && 'text-green-300')}>{player.repeat === 'one' ? <Repeat1 className="size-5" /> : <Repeat className="size-5" />}</button>}
            </div>
            <div className="mt-4 flex items-center gap-3" aria-label="Volume controls">
              <button type="button" onClick={player.toggleMute} aria-label={isSilent ? 'Unmute' : 'Mute'} title={isSilent ? 'Unmute audio' : 'Mute audio'} className={cn(control, 'size-10 shrink-0')}>
                <VolumeIcon className="size-5" />
              </button>
              <Slider
                value={[player.muted ? 0 : player.volume * 100]}
                max={100}
                onValueChange={([v]) => player.setVolume(v / 100)}
                aria-label="Volume"
                className="flex-1 [&_[data-slot=slider-track]]:bg-white/20 [&_[data-slot=slider-range]]:bg-green-300 [&_[data-slot=slider-thumb]]:border-green-300"
              />
              <span className="w-10 text-right text-xs tabular-nums text-white/70">{Math.round((player.muted ? 0 : player.volume) * 100)}%</span>
            </div>
            <div className="mt-4 flex items-center justify-center gap-3">
              {onQueueToggle && <button type="button" onClick={onQueueToggle} aria-label={`Open queue, ${Math.max(0, player.queue.length - player.index - 1)} up next`} className={cn(control, 'size-11')}><ListMusic className="size-5" /></button>}
              {current?.kind === 'audiobook' && <AudiobookControls />}
            </div>
            {upNext.length > 0 && <div className="mt-5 rounded-2xl border border-white/10 bg-black/20 p-3">
              <p className="px-1 text-[10px] font-bold uppercase tracking-[0.2em] text-green-300">Up next</p>
              <ol className="mt-2 space-y-1">
                {upNext.map((track, offset) => <li key={`${track.id}-${offset}`}>
                  <div className="flex w-full min-w-0 items-center gap-3 rounded-xl p-2 transition-colors hover:bg-white/10">
                    <button type="button" onClick={() => player.playQueue(player.queue, player.index + 1 + offset)} aria-label={`Play ${track.title}`} className="flex size-10 shrink-0 rounded-md focus-visible:outline-2 focus-visible:outline-green-300"><TrackArtwork track={track} className="size-10 shrink-0" rounded="rounded-md" /></button>
                    <div className="min-w-0 flex-1">
                      <button type="button" onClick={() => player.playQueue(player.queue, player.index + 1 + offset)} className="block w-full truncate text-left text-sm font-medium text-white focus-visible:outline-2 focus-visible:outline-green-300">{track.title}</button>
                      {isLocalTrack(track)
                        ? <span className="block truncate text-xs text-white/60">{track.artist || 'Local file'}</span>
                        : track.source === 'radio-browser'
                        ? <span className="block truncate text-xs text-white/60">{track.artist || 'Live radio'}</span>
                        : <span className="block truncate text-xs text-white/60"><ArtistLink pubkey={track.pubkey} artistId={track.artistId} artistPubkey={track.artistPubkey} podcastIndexFeedId={track.source === 'podcast-index' && track.kind === 'music' ? track.podcastIndexFeedId : undefined} fallbackName={track.artist ?? track.album ?? (track.kind === 'audiobook' ? 'Audiobook' : track.kind === 'podcast' ? 'Podcast episode' : 'Unknown artist')} isUnverifiedArtist={!!track.event && !!track.artist} className="hover:text-white" /></span>}
                    </div>
                  </div>
                </li>)}
              </ol>
            </div>}
          </div>
          <div className="mt-6 flex items-center justify-between gap-4 sm:mt-8">
            <div><p className="text-[10px] font-bold uppercase tracking-[0.2em] text-green-300">The visualizer</p><p className="mt-1 text-xs text-white/60">Make it your own</p></div>
            <label className="relative shrink-0">
              <span className="sr-only">Visualizer style</span>
              <select value={effectiveMode} onChange={event => changeMode(event.target.value)} className="h-10 max-w-[190px] appearance-none rounded-full border border-white/20 bg-[#171629] py-2 pl-4 pr-9 text-sm text-white outline-none transition-colors hover:border-white/40 focus-visible:ring-2 focus-visible:ring-green-300">
                {availableModes.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select>
              <ChevronDown aria-hidden="true" className="pointer-events-none absolute right-3 top-3 size-4 text-white/70" />
            </label>
          </div>
            <div className={cn('relative mt-4 overflow-hidden rounded-2xl border border-white/10 bg-black/20', artworkVisualiser || backgroundVisualiser ? 'min-h-14' : 'h-32 sm:h-44')}>
            {bottomVisualiser && <div className="absolute inset-4"><Spectrum enabled={open} mode={effectiveMode} onStatus={setStatus} ambientRef={ambientRef} /></div>}
            {(artworkVisualiser || backgroundVisualiser) && status === 'active' && player.isPlaying && !reducedMotion && <div className="flex min-h-14 items-center justify-center gap-2 px-4 text-xs text-white/70"><span className="size-1.5 rounded-full bg-green-300" /> Audio reactive</div>}
            {(status === 'unavailable' || reducedMotion || !player.isPlaying) && <div className="absolute inset-0 flex items-center justify-center px-4 text-center">
              <div className="max-w-sm"><p className="text-xs leading-relaxed text-white/75">{reducedMotion ? 'Visualiser paused to respect your reduced motion preference.' : status === 'unavailable' ? isRadio ? 'Visualisation unavailable for this station or device. Playback is unaffected.' : 'Visualisation unavailable for this source or device. Playback is unaffected.' : 'Visualiser is ready when playback starts.'}</p></div>
            </div>}
            {status === 'loading' && player.isPlaying && !reducedMotion && <div className="absolute inset-0 flex items-center justify-center gap-2 text-xs text-white/70" role="status"><AudioLines aria-hidden="true" className="size-4 text-green-300" /> Connecting visualiser…</div>}
          </div>
          {lyrics.data && <Collapsible open={lyricsOpen} onOpenChange={setLyricsOpen} className="mt-4 rounded-2xl border border-white/10 bg-black/20">
            <CollapsibleTrigger className="flex w-full items-center justify-between gap-3 rounded-2xl px-4 py-3 text-left text-sm font-semibold text-white/85 transition-colors hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-green-300">
              <span>Lyrics{lyrics.data.synced ? ' · synced' : ''}</span>
              <ChevronDown aria-hidden="true" className={cn('size-4 shrink-0 transition-transform motion-reduce:transition-none', lyricsOpen && 'rotate-180')} />
            </CollapsibleTrigger>
            <CollapsibleContent className="max-h-72 overflow-y-auto px-4 pb-4">
              <SyncedLyrics lyrics={lyrics.data} position={player.progress} onSeek={player.seek} canSeek={!player.videoActive && player.duration > 0} tone="dark" />
            </CollapsibleContent>
          </Collapsible>}
          <div className="mt-3 flex items-center justify-center gap-2" aria-label="Listening actions">
            <ListeningRoomLike track={current} />
            {!isLocal && player.recommendedQueueIndexes.has(player.index) && <ListeningRoomRecommendationActions track={current} onNotForMe={() => player.dismissRecommendation(player.index)} />}
            {!isLocal && <ShareTrackButton track={current} className={actionClass} iconClassName="size-5" />}
            {/* Isolate the keyed zap dialog so its payment state resets without replacing sibling actions. */}
            {!isLocal && <div className="contents"><PlayerZapButton key={current.id} track={current} streamingSats className={actionClass} iconClassName="size-5" /></div>}
          </div>
          {player.playbackError && <p role="status" className="mt-3 text-sm text-red-300">{player.playbackError}</p>}
        </div>
      </main> : <div className="relative flex flex-1 items-center justify-center text-white/65">Choose something to listen to.</div>}
  </section>;
}
