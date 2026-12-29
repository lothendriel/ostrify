// The mini-player window. It only shows what the shell sends it and sends
// plain commands back; it has no access to the site or the computer.

const emptyState = {
  hasTrack: false,
  title: '',
  artist: '',
  artwork: '',
  isPlaying: false,
  live: false,
  duration: 0,
  progress: 0,
  canSeek: false,
  canNext: false,
  canPrevious: false,
  volume: 1,
  muted: false,
};

let state = { ...emptyState };
/// The shell names the mode in the page's address so the first paint is right.
let mode = new URLSearchParams(location.search).get('mode') === 'compact' ? 'compact' : 'full';
let seeking = false;
let adjustingVolume = false;
let popoverOpen = false;
let popoverCloseTimer = null;
let openMainTimer = null;
/// How long one click on the compact bar waits for a second one.
const DOUBLE_CLICK_MS = 220;

const byId = (id) => document.getElementById(id);
const elements = {
  card: byId('card'),
  collapse: byId('collapse'),
  close: byId('close'),
  cover: byId('cover'),
  artwork: byId('artwork'),
  artworkFallback: byId('artwork-fallback'),
  meta: byId('meta'),
  title: byId('title'),
  artist: byId('artist'),
  timeCurrent: byId('time-current'),
  timeTotal: byId('time-total'),
  seek: byId('seek'),
  previous: byId('previous'),
  play: byId('play'),
  next: byId('next'),
  mute: byId('mute'),
  volume: byId('volume'),
  coverCompact: byId('cover-compact'),
  artworkCompact: byId('artwork-compact'),
  artworkFallbackCompact: byId('artwork-fallback-compact'),
  metaCompact: byId('meta-compact'),
  titleCompact: byId('title-compact'),
  artistCompact: byId('artist-compact'),
  playCompact: byId('play-compact'),
  volumeWrap: byId('volume-wrap'),
  muteCompact: byId('mute-compact'),
  volumePopover: byId('volume-popover'),
  volumeCompact: byId('volume-compact'),
  expand: byId('expand'),
  closeCompact: byId('close-compact'),
};

function command(name, value) {
  window.miniPlayer?.command({ command: name, value });
}

function formatTime(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const mm = String(minutes).padStart(2, '0');
  const ss = String(secs).padStart(2, '0');
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${minutes}:${ss}`;
}

function setRangeFill(input, percent) {
  input.style.setProperty('--fill', `${Math.min(100, Math.max(0, percent))}%`);
}

/// Only pictures the shell vouches for are shown: those of the site and the
/// ones it converted for a local track.
function setArtwork(image, fallback, source) {
  const safe = typeof source === 'string' && /^(https:\/\/|data:image\/)/.test(source) ? source : '';
  if (safe) {
    if (image.getAttribute('src') !== safe) image.src = safe;
    image.hidden = false;
    fallback.hidden = true;
  } else {
    image.removeAttribute('src');
    image.hidden = true;
    fallback.hidden = false;
  }
}

function setPlayButton(button, hasTrack) {
  button.classList.toggle('is-playing', Boolean(state.isPlaying && hasTrack));
  const label = state.isPlaying ? 'Pause' : 'Play';
  button.setAttribute('aria-label', label);
  button.title = label;
  button.disabled = !hasTrack;
}

function setMuteButton(button, hasTrack) {
  const silent = state.muted || state.volume <= 0;
  button.dataset.level = silent ? 'muted' : state.volume < 0.5 ? 'low' : 'high';
  const label = silent ? 'Unmute' : 'Mute';
  button.setAttribute('aria-label', label);
  button.title = label;
  button.disabled = !hasTrack;
}

function render() {
  const hasTrack = Boolean(state.hasTrack);
  const title = hasTrack ? state.title || 'Untitled' : 'Nothing playing';
  const artist = hasTrack ? state.artist || '' : 'Choose something in Ostrify';

  elements.title.textContent = title;
  elements.artist.textContent = artist;
  elements.titleCompact.textContent = title;
  elements.artistCompact.textContent = artist;

  setArtwork(elements.artwork, elements.artworkFallback, hasTrack ? state.artwork : '');
  setArtwork(elements.artworkCompact, elements.artworkFallbackCompact, hasTrack ? state.artwork : '');

  setPlayButton(elements.play, hasTrack);
  setPlayButton(elements.playCompact, hasTrack);
  elements.previous.disabled = !hasTrack || !state.canPrevious;
  elements.next.disabled = !hasTrack || !state.canNext;

  const duration = Number(state.duration) || 0;
  const progress = Number(state.progress) || 0;
  const seekValue = duration > 0 ? Math.min(1000, Math.round((progress / duration) * 1000)) : 0;
  elements.seek.disabled = !hasTrack || !state.canSeek;
  elements.seek.setAttribute('aria-valuetext', `${formatTime(progress)} of ${formatTime(duration)}`);
  setRangeFill(elements.seek, seekValue / 10);
  if (!seeking) {
    elements.seek.value = String(seekValue);
    elements.timeCurrent.textContent = state.live ? 'Live' : formatTime(progress);
    elements.timeTotal.textContent = state.live ? '' : formatTime(duration);
  }

  const volumePercent = Math.round((Number(state.volume) || 0) * 100);
  elements.volume.disabled = !hasTrack;
  elements.volumeCompact.disabled = !hasTrack;
  setRangeFill(elements.volume, volumePercent);
  setRangeFill(elements.volumeCompact, volumePercent);
  if (!adjustingVolume) {
    elements.volume.value = String(volumePercent);
    elements.volumeCompact.value = String(volumePercent);
  }
  setMuteButton(elements.mute, hasTrack);
  setMuteButton(elements.muteCompact, hasTrack);
}

function applyMode(next) {
  mode = next === 'compact' ? 'compact' : 'full';
  document.body.classList.toggle('mode-compact', mode === 'compact');
  document.body.classList.toggle('mode-full', mode === 'full');
  setPopover(false, false);
  render();
}

function setPopover(open, notify = true) {
  if (mode !== 'compact') open = false;
  clearTimeout(popoverCloseTimer);
  if (popoverOpen === open) return;
  popoverOpen = open;
  elements.volumePopover.classList.toggle('open', open);
  if (notify) command('popover', open);
}

function openPopover() {
  clearTimeout(popoverCloseTimer);
  setPopover(true);
}

function closePopoverSoon() {
  clearTimeout(popoverCloseTimer);
  popoverCloseTimer = setTimeout(() => setPopover(false), 180);
}

function togglePlay() {
  if (!state.hasTrack) return;
  state = { ...state, isPlaying: !state.isPlaying };
  render();
  command('toggle-play');
}

function toggleMute() {
  if (!state.hasTrack) return;
  state = { ...state, muted: !state.muted };
  render();
  command('toggle-mute');
}

/// Follows the pointer while the slider is dragged; the track is seeked when
/// the slider is let go (see the `change` listener).
function handleSeekInput() {
  const value = Number(elements.seek.value);
  const duration = Number(state.duration) || 0;
  seeking = true;
  const progress = (value / 1000) * duration;
  state = { ...state, progress };
  elements.timeCurrent.textContent = formatTime(progress);
  setRangeFill(elements.seek, value / 10);
}

function handleVolumeInput(value) {
  adjustingVolume = true;
  state = { ...state, volume: value / 100 };
  elements.volume.value = String(value);
  elements.volumeCompact.value = String(value);
  setRangeFill(elements.volume, value);
  setRangeFill(elements.volumeCompact, value);
  render();
  command('volume', value / 100);
}

function init() {
  elements.artwork.addEventListener('error', () => {
    elements.artwork.hidden = true;
    elements.artworkFallback.hidden = false;
  });
  elements.artwork.addEventListener('load', () => {
    elements.artwork.hidden = false;
    elements.artworkFallback.hidden = true;
  });
  elements.artworkCompact.addEventListener('error', () => {
    elements.artworkCompact.hidden = true;
    elements.artworkFallbackCompact.hidden = false;
  });
  elements.artworkCompact.addEventListener('load', () => {
    elements.artworkCompact.hidden = false;
    elements.artworkFallbackCompact.hidden = true;
  });

  elements.play.addEventListener('click', togglePlay);
  elements.playCompact.addEventListener('click', togglePlay);
  elements.mute.addEventListener('click', toggleMute);
  elements.muteCompact.addEventListener('click', toggleMute);
  elements.previous.addEventListener('click', () => command('previous'));
  elements.next.addEventListener('click', () => command('next'));

  elements.collapse.addEventListener('click', () => command('mode', 'compact'));
  elements.expand.addEventListener('click', () => command('mode', 'full'));
  elements.close.addEventListener('click', () => command('close'));
  elements.closeCompact.addEventListener('click', () => command('close'));
  elements.cover.addEventListener('click', () => command('open-main'));
  elements.meta.addEventListener('click', () => command('open-main'));
  // A double-click on the compact bar expands it, so one click there waits
  // briefly to see whether a second one follows.
  const openMainSoon = () => {
    clearTimeout(openMainTimer);
    openMainTimer = setTimeout(() => command('open-main'), DOUBLE_CLICK_MS);
  };
  elements.coverCompact.addEventListener('click', openMainSoon);
  elements.metaCompact.addEventListener('click', openMainSoon);

  elements.seek.addEventListener('input', handleSeekInput);
  elements.seek.addEventListener('change', () => {
    seeking = false;
    command('seek', state.progress);
  });
  elements.volume.addEventListener('input', () => handleVolumeInput(Number(elements.volume.value)));
  elements.volume.addEventListener('change', () => {
    adjustingVolume = false;
    render();
  });
  elements.volumeCompact.addEventListener('input', () => handleVolumeInput(Number(elements.volumeCompact.value)));
  elements.volumeCompact.addEventListener('change', () => {
    adjustingVolume = false;
    render();
  });

  elements.volumeWrap.addEventListener('mouseenter', openPopover);
  elements.volumeWrap.addEventListener('mouseleave', closePopoverSoon);
  elements.volumeWrap.addEventListener('focusin', openPopover);
  elements.volumeWrap.addEventListener('focusout', (event) => {
    if (!elements.volumeWrap.contains(event.relatedTarget)) setPopover(false);
  });
  document.addEventListener('pointerdown', (event) => {
    if (popoverOpen && !elements.volumeWrap.contains(event.target)) setPopover(false);
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && popoverOpen) {
      event.preventDefault();
      setPopover(false);
    }
  });

  elements.card.addEventListener('dblclick', (event) => {
    if (mode !== 'compact') return;
    clearTimeout(openMainTimer);
    command('mode', 'full');
  });

  window.miniPlayer?.onState((next) => {
    const previous = state;
    state = { ...emptyState, ...(next && typeof next === 'object' ? next : {}) };
    // Keep the value under the pointer while a slider is being dragged.
    if (seeking) state.progress = previous.progress;
    if (adjustingVolume) state.volume = previous.volume;
    render();
  });
  window.miniPlayer?.onMode(applyMode);

  applyMode(mode);
  render();
}

init();
