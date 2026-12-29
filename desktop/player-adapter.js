// Reads and drives the player bar of the live Ostrify site from the desktop
// shell. The site is not changed for this: the shell uses the same controls
// the listener can see, found through their accessible names.
//
// The page keeps its sandbox. This code runs in the page only through the
// shell's main process, and nothing from the page is handed back except a
// small, plain description of the player.

/// How often the mini-player refreshes while it is visible.
const POLL_INTERVAL_MS = 500;

/// A small description of the player, or `null` when the site has no player.
function pageSnapshot() {
  const footer = document.querySelector('footer.ostrify-player');
  if (!footer) return null;

  const text = (element) => (element?.textContent || '').replace(/\s+/g, ' ').trim();
  const first = footer.firstElementChild;
  // The player bar renders a full identity on wide windows and a compact one
  // on narrow windows. Either can supply the track.
  const desktop = first ? first.querySelector(':scope > div.hidden') : null;
  const mobile = first ? first.querySelector('button[aria-label^="Open listening room for"]') : null;
  const identity = desktop || mobile;

  let title = '';
  let artist = '';
  let artwork = '';
  if (desktop) {
    const titleElement = desktop.querySelector('a[title], span[title]');
    title = titleElement ? (titleElement.getAttribute('title') || text(titleElement)) : '';
    const artistElement = desktop.querySelector('div.truncate');
    artist = artistElement ? text(artistElement.firstElementChild || artistElement) : '';
    const image = desktop.querySelector('img[class*="object-cover"]');
    artwork = image ? (image.currentSrc || image.src) : '';
  } else if (mobile) {
    const lines = mobile.querySelectorAll('span.truncate');
    title = lines[0] ? text(lines[0]) : '';
    artist = lines[1] ? text(lines[1]) : '';
    const image = mobile.querySelector('img[class*="object-cover"]');
    artwork = image ? (image.currentSrc || image.src) : '';
  }

  const playButton = footer.querySelector('button.player-play-button');
  const isPlaying = playButton?.getAttribute('aria-label') === 'Pause';
  const nextButton = footer.querySelector('button[aria-label="Next"]');
  const previousButton = footer.querySelector('button[aria-label="Previous"]');
  const seek = footer.querySelector('[aria-label="Seek"]');
  const seekThumb = seek?.querySelector('[role="slider"]');
  const volume = footer.querySelector('[aria-label="Global volume"]');
  const volumeThumb = volume?.querySelector('[role="slider"]');
  const muteButton = footer.querySelector('button[aria-label="Mute"], button[aria-label="Unmute"]');

  const duration = parseTime(seek?.nextElementSibling?.textContent);
  const seekPercent = Number(seekThumb?.getAttribute('aria-valuenow'));
  const volumePercent = Number(volumeThumb?.getAttribute('aria-valuenow'));
  const muted = muteButton?.getAttribute('aria-label') === 'Unmute';

  return {
    hasTrack: Boolean(title),
    title: title.slice(0, 500),
    artist: artist.slice(0, 300),
    artwork,
    isPlaying: Boolean(isPlaying),
    live: Boolean(title && !seek),
    duration: duration > 0 && Number.isFinite(duration) ? duration : 0,
    progress: duration > 0 && Number.isFinite(seekPercent) ? (duration * seekPercent) / 100 : 0,
    // The slider is switched off while a video is open.
    canSeek: Boolean(seekThumb && duration > 0 && !isDisabled(seek) && !isDisabled(seekThumb)),
    canNext: Boolean(nextButton && !nextButton.disabled),
    canPrevious: Boolean(previousButton && !previousButton.disabled),
    volume: Number.isFinite(volumePercent) ? Math.min(1, Math.max(0, volumePercent / 100)) : 1,
    muted: Boolean(muted),
  };
}

/// Whether the site's slider, which is not a form control, is switched off.
function isDisabled(element) {
  return element.hasAttribute('data-disabled') || element.getAttribute('aria-disabled') === 'true';
}

/// Reads a time shown as `m:ss` or `h:mm:ss`.
function parseTime(value) {
  if (!value || !/^\d+(?::\d+)*$/.test(value.trim())) return 0;
  return value.trim().split(':').reduce((total, part) => total * 60 + Number(part), 0);
}

/// Reads the picture of a local track from the page. Its address is a `blob:`
/// that only the page can read, so the picture is drawn small and returned as
/// a data address the shell's own page can show.
function pageArtwork(url) {
  return new Promise((resolve) => {
    if (typeof url !== 'string' || !url.startsWith('blob:')) {
      resolve('');
      return;
    }
    const image = new Image();
    let done = false;
    const finish = (result) => {
      if (done) return;
      done = true;
      image.onload = null;
      image.onerror = null;
      resolve(result);
    };
    image.onload = () => {
      try {
        const limit = 256;
        const scale = Math.min(1, limit / Math.max(image.width || 1, image.height || 1));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round((image.width || 1) * scale));
        canvas.height = Math.max(1, Math.round((image.height || 1) * scale));
        const context = canvas.getContext('2d');
        if (!context) {
          finish('');
          return;
        }
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        finish(canvas.toDataURL('image/jpeg', 0.85));
      } catch {
        finish('');
      }
    };
    image.onerror = () => finish('');
    image.src = url;
    setTimeout(() => finish(''), 5000);
  });
}

/// Runs a player command in the page. Returns whether the page accepted it.
function pageCommand(command, value) {
  const footer = document.querySelector('footer.ostrify-player');
  if (!footer) return false;

  const click = (selector) => {
    const element = footer.querySelector(selector);
    if (!element || element.disabled) return false;
    element.click();
    return true;
  };

  const sliderProps = (label) => {
    const root = footer.querySelector(`[aria-label="${label}"]`);
    if (!root) return null;
    const key = Object.getOwnPropertyNames(root).find((name) => name.startsWith('__reactFiber'));
    let fiber = root[key];
    while (fiber) {
      const props = fiber.memoizedProps;
      if (props && typeof props.onValueChange === 'function' && props['aria-label'] === label) return props;
      fiber = fiber.return;
    }
    return null;
  };

  const setSlider = (label, percent) => {
    const clamped = Math.min(100, Math.max(0, Number(percent) || 0));
    const props = sliderProps(label);
    if (props) {
      props.onValueChange([clamped]);
      return true;
    }

    const root = footer.querySelector(`[aria-label="${label}"]`);
    const thumb = root?.querySelector('[role="slider"]');
    if (!root || !thumb) return false;

    // The site's sliders are not native inputs. When their React handler is
    // not reachable, drive the thumb with the same keys a listener would use.
    const rect = root.getBoundingClientRect();
    if (rect.width > 0) {
      const original = root.setPointerCapture;
      root.setPointerCapture = () => {};
      try {
        root.dispatchEvent(new PointerEvent('pointerdown', {
          bubbles: true,
          cancelable: true,
          composed: true,
          pointerId: 1,
          pointerType: 'mouse',
          isPrimary: true,
          clientX: rect.left + (rect.width * clamped) / 100,
          clientY: rect.top + rect.height / 2,
          buttons: 1,
          button: 0,
        }));
      } finally {
        root.setPointerCapture = original;
      }
      return true;
    }

    thumb.focus({ preventScroll: true });
    const press = (key, shift = false) => thumb.dispatchEvent(
      new KeyboardEvent('keydown', { key, shiftKey: shift, bubbles: true, cancelable: true }),
    );
    press('Home');
    if (label === 'Seek') {
      const whole = Math.floor(clamped);
      const tenths = Math.round((clamped - whole) * 10);
      for (let i = 0; i < whole; i += 1) press('ArrowRight', true);
      for (let i = 0; i < tenths; i += 1) press('ArrowRight');
    } else {
      const tens = Math.floor(clamped / 10);
      const ones = Math.round(clamped % 10);
      for (let i = 0; i < tens; i += 1) press('ArrowRight', true);
      for (let i = 0; i < ones; i += 1) press('ArrowRight');
    }
    return true;
  };

  switch (command) {
    case 'toggle-play':
      return click('button.player-play-button:not([disabled])');
    case 'next':
      return click('button[aria-label="Next"]');
    case 'previous':
      return click('button[aria-label="Previous"]');
    case 'toggle-mute':
      return click('button[aria-label="Mute"], button[aria-label="Unmute"]');
    case 'seek': {
      const root = footer.querySelector('[aria-label="Seek"]');
      const duration = parseTime(root?.nextElementSibling?.textContent);
      if (!root || !(duration > 0)) return false;
      return setSlider('Seek', ((Number(value) || 0) / duration) * 100);
    }
    case 'volume':
      return setSlider('Global volume', Math.min(1, Math.max(0, Number(value) || 0)) * 100);
    default:
      return false;
  }
}

/// The page functions are handed over as source, so the helpers they call
/// have to be sent along with them.
function pageScript(fn, args, helpers) {
  const source = helpers.map((helper) => `${helper.toString()}`).join('\n');
  const values = args.map((arg) => JSON.stringify(arg)).join(', ');
  return `(() => {\n${source}\nreturn (${fn.toString()})(${values});\n})()`;
}

async function snapshot(window) {
  if (!window || window.isDestroyed()) return null;
  try {
    return await window.webContents.executeJavaScript(pageScript(pageSnapshot, [], [parseTime, isDisabled]), false);
  } catch {
    // The page is loading, or has no player yet.
    return null;
  }
}

async function command(window, name, value) {
  if (!window || window.isDestroyed()) return false;
  try {
    return await window.webContents.executeJavaScript(pageScript(pageCommand, [name, value], [parseTime]), false);
  } catch (error) {
    console.error(`The player did not take the command ${name}: ${error}`);
    return false;
  }
}

async function artwork(window, url) {
  if (!window || window.isDestroyed()) return '';
  try {
    return await window.webContents.executeJavaScript(pageScript(pageArtwork, [url], []), false);
  } catch (error) {
    console.error(`The artwork could not be read: ${error}`);
    return '';
  }
}

module.exports = { artwork, command, snapshot, POLL_INTERVAL_MS };
