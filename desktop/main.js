// Ostrify desktop shell.
//
// The shell never bundles the web app. It opens the live site in a window, so
// every deploy of ostrify.studio314.us reaches every installed copy of the app
// the next time the app starts or reloads.
//
// The page is remote, so the shell gives it nothing: its JavaScript runs in
// the engine's own sandbox, with no bridge to this computer. The shell only
// provides a menu, hands external links to the default browser, asks where
// downloads are saved, remembers where the window was, and offers a mini-player
// of its own: a small window that reads the page's player bar and drives its
// controls from the outside, the way a listener would.

const {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  Notification,
  screen,
  session,
  shell,
  Tray,
} = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const updater = require('./updater');
const player = require('./player-adapter');

/// The live Ostrify site.
const APP_URL = 'https://ostrify.studio314.us/';

/// Opens this address instead of the live site. It is set only to test the
/// shell against a copy of the site on this computer.
const START_URL = process.env.OSTRIFY_START_URL || APP_URL;
const APP_ORIGIN = new URL(START_URL).origin;

/// Address schemes that are handed to the program that handles them, as a
/// browser does.
const SYSTEM_SCHEMES = new Set(['mailto:', 'nostr:', 'bitcoin:', 'lightning:', 'magnet:']);

/// What the page may use. "Copy" needs the clipboard, and video may go full
/// screen. The page never asks for the camera, the microphone, or Web MIDI, so
/// those stay out: granting them here would hand the live site (and anything
/// that ever hijacked it) silent access on the desktop shell.
const PERMISSIONS = new Set([
  'clipboard-sanitized-write',
  'fullscreen',
  'notifications',
  'pointerLock',
]);

/// Where the window was last shown.
const STATE_FILE = 'window-state.json';

/// The size of a window that has never been placed.
const DEFAULT_SIZE = { width: 1280, height: 800 };

/// The page's own dark background, so the window is not white while loading.
const BACKGROUND_COLOR = '#121212';

/// The code Chromium reports for a load that was abandoned on purpose, such as
/// a page that is reloaded while still loading.
const ERR_ABORTED = -3;

/// How often the page may close on its own before the app stops reopening it.
const MAX_CRASHES_PER_MINUTE = 3;

/// The zoom limits and step remembered in the settings.
const ZOOM_MIN = 0.5;
const ZOOM_MAX = 3;
const ZOOM_STEP = 1.2;

/// The mini-player's two sizes, in pixels of its card. The compact bar grows
/// while its volume slider is open, so the slider can sit above the bar.
const MINI_PLAYER_SIZE = {
  full: { width: 300, height: 390 },
  compact: { width: 340, height: 64 },
};
/// Room left around the card for its shadow.
const MINI_PLAYER_SHADOW = 12;
/// Space between the mini-player and the edges of the screen.
const MINI_PLAYER_MARGIN = 8;
const MINI_PLAYER_POPOVER_HEIGHT = 32;

/// The mini-player page may only ask for these.
const MINI_PLAYER_COMMANDS = new Set([
  'toggle-play',
  'next',
  'previous',
  'toggle-mute',
  'seek',
  'volume',
  'mode',
  'close',
  'open-main',
  'popover',
]);

/// Whether an address belongs to the app itself.
function isAppUrl(url) {
  try {
    return new URL(url).origin === APP_ORIGIN;
  } catch {
    return false;
  }
}

/// Opens a web address in the user's default browser.
function openInBrowser(url) {
  shell.openExternal(url).catch((error) => {
    console.error(`Failed to open ${url} outside the app: ${error}`);
  });
}

/// Keeps everything that is not the app out of the window. Web addresses go to
/// the default browser instead, as do the system's own link schemes. Returns
/// `true` when the address was kept out.
function keepOutOfWindow(url) {
  if (isAppUrl(url)) {
    return false;
  }
  let scheme;
  try {
    scheme = new URL(url).protocol;
  } catch {
    return true;
  }
  if (/^https?:$/.test(scheme) || SYSTEM_SCHEMES.has(scheme)) {
    openInBrowser(url);
  }
  return true;
}

/// Shows a page with a button that opens the app again.
function loadRetryPage(window, message) {
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Ostrify</title>
<style>
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #121212;
         color: #f4f4f5; font: 18px/1.5 system-ui, sans-serif; text-align: center; }
  main { padding: 32px; max-width: 28rem; }
  h1 { font-size: 24px; margin: 0 0 8px; }
  .buttons { margin-top: 24px; display: flex; gap: 12px; justify-content: center; flex-wrap: wrap; }
  button { padding: 10px 24px; font: inherit; color: #121212; background: #f4f4f5;
           border: 1px solid #f4f4f5; border-radius: 8px; cursor: pointer; }
  button.secondary { color: #f4f4f5; background: transparent; }
  button:focus-visible { outline: 2px solid #f4f4f5; outline-offset: 4px; }
</style>
</head>
<body>
<main>
  <h1>Ostrify could not be opened</h1>
  <p>${message}</p>
  <div class="buttons">
    <button id="try-again">Try again</button>
    <button id="clear-cache" class="secondary">Clear Cache and Try Again</button>
  </div>
</main>
<script>
  const startUrl = ${JSON.stringify(START_URL).replace(/</g, '\\u003c')};
  document.getElementById('try-again').addEventListener('click', () => location.replace(startUrl));
  document.getElementById('clear-cache').addEventListener('click', () => { location.href = 'ostrify-clear-cache:'; });
</script>
</body>
</html>`;
  window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  if (!window.isVisible()) window.show();
}

/// Removes cached files and service worker data, then reopens the site.
/// Cookies, local storage and IndexedDB are kept, so the login and settings stay.
async function clearCacheAndReload(window) {
  const ses = session.defaultSession;
  try {
    await ses.clearCache();
    await ses.clearCodeCaches({});
    await ses.clearAuthCache();
    await ses.clearStorageData({ storages: ['serviceworkers', 'cachestorage', 'shadercache'] });
  } catch (error) {
    console.error(`The cache could not be cleared: ${error}`);
  }
  if (window && !window.isDestroyed()) {
    window.loadURL(START_URL).catch((error) => {
      // A failed load is reported by the retry page, which aborts this load in turn.
      if (error && error.code === 'ERR_ABORTED') return;
      console.error(`The site could not be opened again: ${error}`);
    });
  }
}

async function clearCacheFromMenu() {
  const { response } = await showMessage({
    type: 'question',
    title: 'Clear Cache',
    message: 'Clear the cache and reload Ostrify?',
    detail: 'Cached files and service worker data are removed. Your login and settings are kept. Playback stops while the page reloads.',
    buttons: ['Clear Cache and Reload', 'Cancel'],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  });
  if (response === 0) await clearCacheAndReload(mainWindow);
}

/// The window's position and size from its last use, or `null`.
function readWindowState() {
  try {
    const state = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), STATE_FILE), 'utf8'));
    return [state.x, state.y, state.width, state.height].every(Number.isFinite) ? state : null;
  } catch {
    // First start, or an unreadable file.
    return null;
  }
}

function writeWindowState(window) {
  const { x, y, width, height } = window.getNormalBounds();
  const maximized = window.isMaximized();
  const file = path.join(app.getPath('userData'), STATE_FILE);
  fs.writeFile(file, JSON.stringify({ x, y, width, height, maximized }), () => {});
}

/// Whether a window with these bounds lies on one of the screens.
function isOnScreen({ x, y, width, height }) {
  const area = screen.getDisplayMatching({ x, y, width, height }).workArea;
  return x >= area.x && y >= area.y && x + width <= area.x + area.width && y + height <= area.y + area.height;
}

function openInBrowser() {
  shell.openExternal(APP_URL).catch((error) => {
    console.error(`Failed to open the site in the browser: ${error}`);
  });
}

/// Shows and focuses the window, restoring it if it was minimized or hidden in the tray.
/// The mini-player that took over while the window was away steps back.
function showWindow() {
  if (!mainWindow) {
    createWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

/// Hides the window to the tray. Playback keeps running; the tray icon brings the window back.
/// The mini-player takes over while the window is away when a track is loaded.
function hideToTray() {
  if (!mainWindow) return;
  writeWindowState(mainWindow);
  mainWindow.hide();
  if (!explainedTray) {
    explainedTray = true;
    new Notification({ title: 'Ostrify', body: 'Still running in the tray. Select the Ostrify icon to show the window again.' }).show();
  }
  if (showMiniPlayerWhenHidden()) void autoShowMiniPlayer();
}

async function autoShowMiniPlayer() {
  const snapshot = await player.snapshot(mainWindow);
  // The window may have come back while the page was asked.
  if (!snapshot || !snapshot.hasTrack) return;
  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()) return;
  showMiniPlayer(null, { automatic: true });
}

/// The tray icon: brings the window back, shows the mini-player, opens the site
/// in the browser, or quits for real. Without a tray (some desktops have none)
/// closing the window keeps quitting the app as before.
/// The mini-player entries, shared by the app menu and the tray menu. The
/// automatic mini-player needs the tray, since it follows a window hidden there.
function miniPlayerMenuItems() {
  const items = [
    {
      label: 'Mini-Player',
      type: 'checkbox',
      checked: isMiniPlayerShownIn('full'),
      click: () => toggleMiniPlayer('full'),
    },
    {
      label: 'Compact Mini-Player',
      type: 'checkbox',
      checked: isMiniPlayerShownIn('compact'),
      click: () => toggleMiniPlayer('compact'),
    },
  ];
  if (tray) {
    items.push({
      label: 'Show Mini-Player When Hidden to Tray',
      type: 'checkbox',
      checked: showMiniPlayerWhenHidden(),
      click: (item) => writeSettings({ ...readSettings(), showMiniPlayerWhenHidden: item.checked }),
    });
  }
  return items;
}

function trayMenuTemplate() {
  return [
    { label: 'Show Ostrify', click: showWindow },
    ...miniPlayerMenuItems(),
    { type: 'separator' },
    { label: 'Open in Browser', click: openInBrowser },
    { type: 'separator' },
    { label: 'Quit Ostrify', click: () => app.quit() },
  ];
}

/// Applies the tray menu again after the mini-player changed. The menu that was
/// just clicked is given a moment to close first.
function updateTrayMenu() {
  setTimeout(() => {
    if (!tray) return;
    tray.setContextMenu(Menu.buildFromTemplate(trayMenuTemplate()));
  }, 100);
}

function createTray() {
  if (tray) return;
  const file = process.platform === 'win32' ? 'tray-windows.ico' : 'tray-linux.png';
  try {
    tray = new Tray(path.join(__dirname, 'tray', file));
  } catch (error) {
    console.error(`The tray icon could not be created: ${error}`);
    tray = null;
    return;
  }
  tray.setToolTip('Ostrify');
  tray.setContextMenu(Menu.buildFromTemplate(trayMenuTemplate()));
  tray.on('click', showWindow);
  tray.on('double-click', showWindow);
}

/// Settings kept beside the window state: the update preference, the version
/// the user chose to skip, close-to-tray, the zoom factor and the mini-player.
const SETTINGS_FILE = 'settings.json';

function readSettings() {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), SETTINGS_FILE), 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    // First start, or an unreadable file.
    return {};
  }
}

function writeSettings(next) {
  try {
    fs.writeFileSync(path.join(app.getPath('userData'), SETTINGS_FILE), JSON.stringify(next, null, 2));
  } catch (error) {
    console.error(`The settings could not be saved: ${error}`);
  }
}

/// The zoom factor from the last run, kept within the allowed range.
function savedZoomFactor() {
  const value = readSettings().zoomFactor;
  return typeof value === 'number' && value >= ZOOM_MIN && value <= ZOOM_MAX ? value : 1;
}

function saveCurrentZoom(window) {
  if (!window || window.isDestroyed()) return;
  const factor = Math.round(window.webContents.getZoomFactor() * 100) / 100;
  writeSettings({ ...readSettings(), zoomFactor: Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, factor)) });
}

/// Sets the page zoom and remembers it for the next start.
function zoomWindow(factor) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const clamped = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, factor));
  mainWindow.webContents.setZoomFactor(clamped);
  writeSettings({ ...readSettings(), zoomFactor: Math.round(clamped * 100) / 100 });
}

function currentZoomFactor() {
  if (!mainWindow || mainWindow.isDestroyed()) return 1;
  return mainWindow.webContents.getZoomFactor();
}

/// The mini-player: a small window of the shell's own, above every other window,
/// that shows the track in the main window and controls it. It only talks to the
/// shell; the site is not changed and learns nothing about it.

let miniPlayerWindow = null;
/// Whether the mini-player is shown, and whether it came up because the window
/// was hidden to the tray (it steps back when the window returns).
let miniPlayerShown = false;
let miniPlayerAutoShown = false;
/// Set once the mini-player is dragged off its corner, so it stays where it was put.
let miniPlayerAnchored = true;
/// Where the hand left the mini-player, for when it is shown again.
let miniPlayerLastBounds = null;
let miniPlayerPopoverOpen = false;
let miniPlayerPollTimer = null;
let miniPlayerProgrammaticMove = 0;
/// The artwork for local tracks is a `blob:` address of the page, which this
/// shell's own page cannot load. The last one converted to a picture is kept here.
let miniPlayerArtwork = { source: '', data: '' };
let miniPlayerArtworkPending = null;
/// Set while the mini-player window is being made (see `guardContents`).
let creatingMiniPlayerWindow = false;

function miniPlayerMode() {
  return readSettings().miniPlayerMode === 'compact' ? 'compact' : 'full';
}

function showMiniPlayerWhenHidden() {
  return readSettings().showMiniPlayerWhenHidden !== false;
}

function isMiniPlayerShownIn(mode) {
  return miniPlayerShown && miniPlayerMode() === mode;
}

/// Brings the mini-player up in a mode, or hides it when it is already up in
/// that mode. Without a mode, the last mode is kept.
function showMiniPlayer(mode, { automatic = false } = {}) {
  if (mode) setMiniPlayerMode(mode);
  if (!miniPlayerWindow || miniPlayerWindow.isDestroyed()) {
    miniPlayerAnchored = true;
    miniPlayerLastBounds = null;
    miniPlayerPopoverOpen = false;
    miniPlayerWindow = createMiniPlayerWindow();
  }
  if (!miniPlayerWindow) return;
  miniPlayerShown = true;
  miniPlayerAutoShown = automatic;
  if (!miniPlayerWindow.isVisible()) miniPlayerWindow.showInactive();
  settleMiniPlayer();
  // Placed again once the window is up: a window shown for the first time, or
  // shown again after being hidden, may come up wherever the desktop puts it,
  // and the desktop may place it after the call above.
  setTimeout(() => {
    if (miniPlayerShown) settleMiniPlayer();
  }, 150);
  startMiniPlayerPoll();
  refreshMiniPlayerMenus();
}

/// Puts the mini-player where it belongs: in its corner, or where it was left.
function settleMiniPlayer() {
  if (miniPlayerAnchored) placeMiniPlayer();
  else if (miniPlayerLastBounds && isOnScreen(miniPlayerLastBounds)) setMiniPlayerBounds(miniPlayerLastBounds);
}

/// Hides the mini-player; the track keeps playing.
function hideMiniPlayer() {
  miniPlayerShown = false;
  miniPlayerAutoShown = false;
  stopMiniPlayerPoll();
  if (miniPlayerWindow && !miniPlayerWindow.isDestroyed()) miniPlayerWindow.hide();
  refreshMiniPlayerMenus();
}

function toggleMiniPlayer(mode) {
  if (isMiniPlayerShownIn(mode)) hideMiniPlayer();
  else showMiniPlayer(mode);
}

/// Switches between the card and the compact bar, and remembers it. A window
/// that is up keeps its corner, so only the edges facing away from it move.
function setMiniPlayerMode(mode) {
  if (mode !== miniPlayerMode()) writeSettings({ ...readSettings(), miniPlayerMode: mode });
  miniPlayerPopoverOpen = false;
  if (!miniPlayerWindow || miniPlayerWindow.isDestroyed()) return;
  miniPlayerWindow.webContents.send('mini-player-mode', mode);
  placeMiniPlayer();
  refreshMiniPlayerMenus();
}

/// Closes the mini-player window for good, so that the app can still end when
/// the main window is closed.
function closeMiniPlayerWindow() {
  miniPlayerShown = false;
  miniPlayerAutoShown = false;
  stopMiniPlayerPoll();
  if (miniPlayerWindow && !miniPlayerWindow.isDestroyed()) miniPlayerWindow.destroy();
  miniPlayerWindow = null;
}

function refreshMiniPlayerMenus() {
  updateTrayMenu();
  // The application menu is set again once the menu that was clicked has closed.
  setTimeout(buildMenu, 100);
}

function createMiniPlayerWindow() {
  const mode = miniPlayerMode();
  const card = MINI_PLAYER_SIZE[mode];
  // Set while the window is made, so the guard that runs in every page knows
  // which one this is.
  creatingMiniPlayerWindow = true;
  try {
    return makeMiniPlayerWindow(mode, card);
  } finally {
    creatingMiniPlayerWindow = false;
  }
}

function makeMiniPlayerWindow(mode, card) {
  const window = new BrowserWindow({
    width: card.width + MINI_PLAYER_SHADOW * 2,
    height: card.height + MINI_PLAYER_SHADOW * 2,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    title: 'Ostrify Mini-Player',
    webPreferences: {
      preload: path.join(__dirname, 'mini-player-preload.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  window.on('closed', () => {
    miniPlayerWindow = null;
    miniPlayerShown = false;
    miniPlayerAutoShown = false;
    stopMiniPlayerPoll();
  });
  // Only a drag by the hand leaves the corner; the window is also resized by
  // the shell when it changes mode or shows its volume slider.
  window.on('moved', () => {
    if (Date.now() - miniPlayerProgrammaticMove > 250) {
      miniPlayerAnchored = false;
      miniPlayerLastBounds = window.getBounds();
    }
  });
  window.loadFile(path.join(__dirname, 'mini-player.html'), { query: { mode } }).catch((error) => {
    console.error(`The mini-player could not be opened: ${error}`);
  });
  return window;
}

/// The screen the mini-player belongs to: the one showing the main window, or
/// the one under the pointer when there is no window.
function miniPlayerDisplay() {
  if (mainWindow && !mainWindow.isDestroyed()) return screen.getDisplayMatching(mainWindow.getBounds());
  return screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
}

/// The corner the mini-player sits in: the bottom-right of the work area, above
/// the taskbar. The card's shadow margin is left out so the card itself keeps
/// its distance from the edges.
function miniPlayerCorner(display) {
  const area = display.workArea;
  return {
    x: area.x + area.width - MINI_PLAYER_MARGIN - MINI_PLAYER_SHADOW,
    y: area.y + area.height - MINI_PLAYER_MARGIN - MINI_PLAYER_SHADOW,
  };
}

/// Sizes and places the mini-player for its mode. A window the user moved keeps
/// its bottom-right corner, where the card is, so only the top and left change.
function placeMiniPlayer() {
  const window = miniPlayerWindow;
  if (!window || window.isDestroyed()) return;
  const card = MINI_PLAYER_SIZE[miniPlayerMode()];
  const popover = miniPlayerMode() === 'compact' && miniPlayerPopoverOpen ? MINI_PLAYER_POPOVER_HEIGHT : 0;
  const width = card.width + MINI_PLAYER_SHADOW * 2;
  const height = card.height + MINI_PLAYER_SHADOW * 2 + popover;
  const display = miniPlayerDisplay();
  const current = window.getBounds();
  const corner = miniPlayerAnchored
    ? miniPlayerCorner(display)
    : { x: current.x + current.width - MINI_PLAYER_SHADOW, y: current.y + current.height - MINI_PLAYER_SHADOW };
  const bounds = {
    x: Math.round(corner.x - card.width - MINI_PLAYER_SHADOW),
    y: Math.round(corner.y - card.height - MINI_PLAYER_SHADOW - popover),
    width,
    height,
  };
  if (!isOnScreen(bounds)) {
    const reset = miniPlayerCorner(display);
    Object.assign(bounds, {
      x: Math.round(reset.x - card.width - MINI_PLAYER_SHADOW),
      y: Math.round(reset.y - card.height - MINI_PLAYER_SHADOW - popover),
    });
    miniPlayerAnchored = true;
  }
  setMiniPlayerBounds(bounds);
}

/// Moves or resizes the window without that counting as a drag by the hand.
function setMiniPlayerBounds(bounds) {
  const window = miniPlayerWindow;
  if (!window || window.isDestroyed()) return;
  const current = window.getBounds();
  if (bounds.x !== current.x || bounds.y !== current.y || bounds.width !== current.width || bounds.height !== current.height) {
    miniPlayerProgrammaticMove = Date.now();
    window.setBounds(bounds);
  }
}

/// Keeps the bottom-right corner while the compact bar grows for its volume
/// slider, so the bar stays put and the slider appears above it.
function setMiniPlayerPopover(open) {
  open = Boolean(open) && miniPlayerMode() === 'compact';
  if (miniPlayerPopoverOpen === open) return;
  miniPlayerPopoverOpen = open;
  placeMiniPlayer();
}

function startMiniPlayerPoll() {
  if (miniPlayerPollTimer) return;
  const tick = async () => {
    const snapshot = await player.snapshot(mainWindow);
    if (!miniPlayerPollTimer) return;
    pushMiniPlayerState(snapshot);
    miniPlayerPollTimer = setTimeout(tick, player.POLL_INTERVAL_MS);
  };
  miniPlayerPollTimer = setTimeout(tick, 0);
}

function stopMiniPlayerPoll() {
  if (miniPlayerPollTimer) clearTimeout(miniPlayerPollTimer);
  miniPlayerPollTimer = null;
}

/// Sends the page's player to the mini-player. Artwork of a local track is
/// fetched through the page and comes as a picture; until it is ready the
/// mini-player shows its placeholder.
function pushMiniPlayerState(snapshot) {
  if (!miniPlayerWindow || miniPlayerWindow.isDestroyed() || !miniPlayerShown) return;
  const source = snapshot && snapshot.hasTrack ? snapshot.artwork : '';
  let state = snapshot;
  if (source && !/^https:\/\//.test(source)) {
    state = { ...snapshot, artwork: miniPlayerArtwork.source === source ? miniPlayerArtwork.data : '' };
    if (miniPlayerArtwork.source !== source && !miniPlayerArtworkPending) {
      miniPlayerArtworkPending = player
        .artwork(mainWindow, source)
        .then((data) => {
          miniPlayerArtwork = { source, data };
        })
        .catch((error) => {
          console.error(`The artwork could not be read: ${error}`);
        })
        .finally(() => {
          miniPlayerArtworkPending = null;
        });
    }
  }
  miniPlayerWindow.webContents.send('player-state', state);
}

/// Answers the mini-player page. Only the shell's own mini-player window may
/// ask, from its main frame, and only for known commands.
function handleMiniPlayerCommands() {
  ipcMain.on('mini-player-command', (event, payload) => {
    if (!miniPlayerWindow || miniPlayerWindow.isDestroyed()) return;
    if (event.sender !== miniPlayerWindow.webContents || event.senderFrame !== event.sender.mainFrame) return;
    const name = payload && typeof payload === 'object' ? payload.command : '';
    if (typeof name !== 'string' || !MINI_PLAYER_COMMANDS.has(name)) return;
    const value = payload.value;
    switch (name) {
      case 'toggle-play':
      case 'next':
      case 'previous':
      case 'toggle-mute':
        void player.command(mainWindow, name);
        return;
      case 'seek':
        if (typeof value === 'number' && Number.isFinite(value) && value >= 0) void player.command(mainWindow, 'seek', value);
        return;
      case 'volume':
        if (typeof value === 'number' && Number.isFinite(value)) {
          void player.command(mainWindow, 'volume', Math.min(1, Math.max(0, value)));
        }
        return;
      case 'mode':
        setMiniPlayerMode(value === 'compact' ? 'compact' : 'full');
        return;
      case 'close':
        hideMiniPlayer();
        return;
      case 'open-main':
        showWindow();
        return;
      case 'popover':
        setMiniPlayerPopover(value === true);
        return;
      default:
    }
  });
}

/// Where the newest release is read from. Overridable for testing only.
const UPDATE_API_URL = process.env.OSTRIFY_UPDATE_API_URL || updater.RELEASES_API;
let updateCheckRunning = false;

/// Short release notes for each desktop version, so About works offline.
const RELEASE_NOTES = {
  '1.2.2': [
    'Links that open a new window or tab, such as Open preview in the embed dialogs, now open in your default browser.',
  ],
  '1.2.1': [
    'On Linux the shell now starts through X11 (XWayland) on a Wayland session, so the mini-player stays above other windows and appears in its corner; the native Wayland way lets an app ask for neither. Pass --ozone-platform=wayland, or set OSTRIFY_OZONE_PLATFORM=wayland, to start the native way.',
  ],
  '1.2.0': [
    'Mini-Player: a small window that stays above other windows and shows the cover, title and artist of the track, with a seek bar, previous, play or pause, next, mute and volume. It controls the player in the main window.',
    'Compact Mini-Player: a slim bar with the cover, the track, play or pause and a volume slider that opens above it. Double-click the bar, or select the arrow, to expand it.',
    'The mini-player appears by itself when the window is hidden to the tray while a track is loaded, and steps back when the window returns. Show Mini-Player When Hidden to Tray switches this off.',
  ],
  '1.1.4': [
    'Clear Cache and Reload in the View menu clears cached files and service worker data; the login and settings are kept.',
    'Right-click menus offer cut, copy, paste and select all in text fields, and open or copy links.',
    'Close to Tray can be switched off in the app menu, so closing the window quits; zoom is remembered between launches.',
  ],
  '1.1.3': [
    'The shell no longer grants the page camera, microphone, or Web MIDI access.',
    'The desktop login dialog opens on the Bunker sign-in, since browser extensions cannot answer inside the shell.',
  ],
  '1.1.2': [
    'Hide the window to the tray (closing the window hides it there); the tray icon shows it again, opens the site in the browser, or quits.',
    'Check for updates: from the menu, or automatically when switched on; Windows and the AppImage download, verify and install a new release, the Flatpak opens the release page.',
  ],
  '1.1.1': [
    'Saving a download, such as the account key backup, opens one save dialog.',
  ],
  '1.1.0': [
    'The site now runs in the Chromium engine (Electron), so local tracks no longer freeze the app.',
    'The window remembers its position and size; the menu has full-screen, zoom and navigation commands.',
  ],
  '1.0.2': [
    'The AppImage brings its own audio and video components; playback can start without a click.',
    'Downloads ask where to save the file.',
  ],
  '1.0.1': [
    'Add folder selects a folder instead of files.',
  ],
  '1.0.0': [
    'First Linux desktop release.',
  ],
};

/// Shows the app version, engine versions and this version's release notes.
async function showAbout() {
  const version = app.getVersion();
  const notes = RELEASE_NOTES[version] ?? [];
  const detail = [
    'A small desktop window for Ostrify that opens the live site at ostrify.studio314.us.',
    '',
    `Electron ${process.versions.electron} (Chromium ${process.versions.chrome})`,
    ...(notes.length ? ['', `What's new in ${version}:`, ...notes.map((line) => `• ${line}`)] : []),
  ].join('\n');
  const { response } = await showMessage({
    type: 'info',
    title: 'About Ostrify',
    message: `Ostrify ${version}`,
    detail,
    buttons: ['Release Notes Online', 'Close'],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  });
  if (response === 0) {
    shell.openExternal(`https://github.com/lothendriel/ostrify/releases/tag/v${version}`).catch((error) => {
      console.error(`Failed to open the release notes: ${error}`);
    });
  }
}

function showMessage(options) {
  return mainWindow ? dialog.showMessageBox(mainWindow, options) : dialog.showMessageBox(options);
}

async function showUpdateError(message, releasePage) {
  const { response } = await showMessage({
    type: 'error',
    title: 'Ostrify Update',
    message,
    detail: releasePage ? 'You can download the new version from the release page yourself.' : undefined,
    buttons: releasePage ? ['Open Release Page', 'Close'] : ['Close'],
    defaultId: 0,
    cancelId: releasePage ? 1 : 0,
    noLink: true,
  });
  if (releasePage && response === 0) {
    shell.openExternal(releasePage).catch((error) => console.error(`Failed to open the release page: ${error}`));
  }
}

/// Downloads the release's package for this system, checks its SHA-256 and
/// installs it, then quits so the new version starts.
async function downloadAndInstall(release, latest) {
  const name = updater.assetName(latest);
  const assets = Array.isArray(release.assets) ? release.assets : [];
  const asset = assets.find((item) => item && item.name === name && typeof item.browser_download_url === 'string');
  const page = typeof release.html_url === 'string' ? release.html_url : updater.RELEASE_PAGE;
  if (!name || !asset) {
    await showUpdateError(`Ostrify ${latest} does not include the package for this system (${name || 'unknown'}).`, page);
    return;
  }
  const stopProgress = () => {
    if (mainWindow) mainWindow.setProgressBar(-1);
    if (tray) tray.setToolTip('Ostrify');
  };
  try {
    const expected = await updater.expectedChecksum(release, name);
    if (!expected) {
      await showUpdateError(`Ostrify ${latest} does not publish a checksum for ${name}, so it was not installed.`, page);
      return;
    }
    const dir = fs.mkdtempSync(path.join(app.getPath('temp'), 'ostrify-update-'));
    const file = path.join(dir, name);
    if (tray) tray.setToolTip(`Ostrify — downloading ${latest}…`);
    await updater.downloadFile(asset.browser_download_url, file, (received, total) => {
      if (mainWindow && total > 0) mainWindow.setProgressBar(Math.min(1, received / total));
    });
    const actual = await updater.sha256File(file);
    if (actual !== expected) {
      fs.rmSync(dir, { recursive: true, force: true });
      await showUpdateError(`The downloaded update for ${latest} did not match its published checksum, so it was not installed.`, page);
      return;
    }
    if (process.platform === 'win32') updater.installWindows(file);
    else updater.installAppImage(file, process.env.APPIMAGE);
    stopProgress();
    app.quit();
  } catch (error) {
    stopProgress();
    const message = error instanceof Error ? error.message : String(error);
    console.error(`The update to ${latest} could not be installed: ${message}`);
    await showUpdateError(`The update could not be installed: ${message}`, page);
  }
}

/// Shows what the release check found and offers to install it.
async function promptForUpdate(release, latest) {
  const installable = updater.assetName(latest) !== undefined;
  const page = typeof release.html_url === 'string' ? release.html_url : updater.RELEASE_PAGE;
  const buttons = installable ? ['Download & Install', 'Release Notes', 'Later'] : ['Open Release Page', 'Later'];
  for (;;) {
    const { response } = await showMessage({
      type: 'info',
      title: 'Ostrify Update',
      message: `Ostrify ${latest} is available`,
      detail: installable
        ? `You have Ostrify ${app.getVersion()}. Download and install ${latest} now?`
        : `You have Ostrify ${app.getVersion()}. This copy is managed by Flatpak or a Linux package, so install the new version from the release page.`,
      buttons,
      defaultId: 0,
      cancelId: buttons.length - 1,
      noLink: true,
    });
    if (installable && response === 0) {
      await downloadAndInstall(release, latest);
      return;
    }
    if ((installable && response === 1) || (!installable && response === 0)) {
      shell.openExternal(page).catch((error) => console.error(`Failed to open the release page: ${error}`));
      if (installable) continue;
    }
    writeSettings({ ...readSettings(), skippedVersion: latest });
    return;
  }
}

/// Asks GitHub for the newest release. Manual checks always report the
/// result; automatic checks stay quiet unless a new version is found.
async function checkForUpdates(manual) {
  if (updateCheckRunning) return;
  updateCheckRunning = true;
  try {
    const release = await updater.fetchLatestRelease(UPDATE_API_URL);
    if (release.draft || release.prerelease) {
      if (manual) await showMessage({ type: 'info', title: 'Ostrify Update', message: 'No new release has been published yet.', buttons: ['OK'], noLink: true });
      return;
    }
    const latest = typeof release.tag_name === 'string' ? release.tag_name.replace(/^v/i, '') : '';
    if (!updater.isNewer(latest, app.getVersion())) {
      if (manual) await showMessage({ type: 'info', title: 'Ostrify Update', message: `Ostrify ${app.getVersion()} is up to date.`, buttons: ['OK'], noLink: true });
      return;
    }
    if (!manual && readSettings().skippedVersion === latest) return;
    await promptForUpdate(release, latest);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Could not check for updates: ${message}`);
    if (manual) await showMessage({ type: 'error', title: 'Ostrify Update', message: 'Could not check for updates.', detail: message, buttons: ['OK'], noLink: true });
  } finally {
    updateCheckRunning = false;
  }
}

function buildMenu() {
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: 'Ostrify',
        submenu: [
          { label: 'Open in Browser', click: openInBrowser },
          ...(tray ? [
            { label: 'Hide to Tray', accelerator: 'CmdOrCtrl+Shift+H', click: hideToTray },
            {
              label: 'Close to Tray',
              type: 'checkbox',
              checked: readSettings().closeToTray !== false,
              click: (item) => {
                writeSettings({ ...readSettings(), closeToTray: item.checked });
              },
            },
          ] : []),
          ...miniPlayerMenuItems(),
          { type: 'separator' },
          { label: 'Check for Updates…', click: () => { void checkForUpdates(true); } },
          {
            label: 'Check for Updates Automatically',
            type: 'checkbox',
            checked: readSettings().checkForUpdates === true,
            click: (item) => {
              writeSettings({ ...readSettings(), checkForUpdates: item.checked });
            },
          },
          { type: 'separator' },
          { label: 'About Ostrify', click: () => { void showAbout(); } },
          { type: 'separator' },
          { role: 'quit', label: 'Quit Ostrify' },
        ],
      },
      {
        label: 'View',
        submenu: [
          { role: 'reload', label: 'Reload' },
          { label: 'Clear Cache and Reload…', click: () => { void clearCacheFromMenu(); } },
          { type: 'separator' },
          { role: 'back', label: 'Go Back' },
          { role: 'forward', label: 'Go Forward' },
          { type: 'separator' },
          { role: 'togglefullscreen', label: 'Toggle Full Screen' },
          { type: 'separator' },
          { label: 'Actual Size', accelerator: 'CmdOrCtrl+0', click: () => zoomWindow(1) },
          { label: 'Zoom In', accelerator: 'CmdOrCtrl+Plus', click: () => zoomWindow(currentZoomFactor() * ZOOM_STEP) },
          { label: 'Zoom Out', accelerator: 'CmdOrCtrl+-', click: () => zoomWindow(currentZoomFactor() / ZOOM_STEP) },
          { type: 'separator' },
          { role: 'toggleDevTools', label: 'Toggle Developer Tools' },
        ],
      },
    ]),
  );
}

/// Asks where a download goes, the way a browser does.
///
/// The engine shows the one save dialog itself, once this event is over. A
/// dialog opened from inside the event would hold the event open, and the
/// engine, finding no save path yet, would open a second dialog of its own.
function handleDownloads() {
  session.defaultSession.on('will-download', (_event, item) => {
    item.setSaveDialogOptions({
      title: 'Save File',
      defaultPath: path.join(app.getPath('downloads'), item.getFilename()),
    });
    item.once('done', (_event, state) => {
      if (state === 'completed') {
        new Notification({ title: 'Ostrify', body: `Saved ${path.basename(item.getSavePath())}` }).show();
      } else if (state !== 'cancelled') {
        console.error(`Download of ${item.getFilename()} ended (${state}): ${item.getLastError()}`);
      }
    });
  });
}

/// Watches a page and reopens it if it stops running.
function watchPage(window) {
  const contents = window.webContents;
  let crashes = [];

  contents.on('did-fail-load', (_event, code, description, _url, isMainFrame) => {
    if (!isMainFrame || code === ERR_ABORTED) return;
    console.error(`The site did not load (${code}: ${description}).`);
    loadRetryPage(window, 'Check the internet connection, then try again.');
  });

  contents.on('render-process-gone', (_event, details) => {
    if (details.reason === 'clean-exit') return;
    const now = Date.now();
    crashes = crashes.filter((time) => now - time < 60_000);
    if (crashes.length >= MAX_CRASHES_PER_MINUTE) {
      console.error(`The page closed again (${details.reason}); waiting for a new attempt.`);
      loadRetryPage(window, 'The page kept closing. Try again in a moment.');
      return;
    }
    crashes.push(now);
    console.error(`The page closed unexpectedly (${details.reason}); opening it again.`);
    window.loadURL(START_URL);
  });

  window.on('unresponsive', () => {
    console.error('The page stopped responding; opening it again.');
    // Closing the page's process starts the reopening above.
    contents.forcefullyCrashRenderer();
  });
}

let mainWindow = null;
let tray = null;
/// Set when the app is really quitting, so closing the window is allowed then.
let isQuitting = false;
/// The tray note is shown once per run, not on every hide.
let explainedTray = false;

function createWindow() {
  const state = readWindowState();
  const workArea = screen.getPrimaryDisplay().workAreaSize;
  const options = {
    width: Math.min(DEFAULT_SIZE.width, workArea.width),
    height: Math.min(DEFAULT_SIZE.height, workArea.height),
    minWidth: 360,
    minHeight: 480,
    show: false,
    backgroundColor: BACKGROUND_COLOR,
    title: 'Ostrify',
    webPreferences: {
      // Hiding the window to the tray must not slow the page's timers: playback, queue
      // advances and party-room sync keep working while the window is out of sight.
      backgroundThrottling: false,
    },
  };
  if (state && isOnScreen(state)) {
    Object.assign(options, { x: state.x, y: state.y, width: state.width, height: state.height });
  }

  const window = new BrowserWindow(options);
  mainWindow = window;

  if (state?.maximized) window.maximize();
  window.once('ready-to-show', () => window.show());
  // A slow connection must not keep the app invisible.
  const showSoon = setTimeout(() => window.show(), 3000);
  window.once('ready-to-show', () => clearTimeout(showSoon));

  const save = () => writeWindowState(window);
  let saveTimer = null;
  window.on('resize', () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(save, 500);
  });
  window.on('move', () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(save, 500);
  });
  window.webContents.on('did-finish-load', () => {
    const zoom = savedZoomFactor();
    if (zoom !== 1) window.webContents.setZoomFactor(zoom);
  });
  window.webContents.on('zoom-changed', () => {
    setTimeout(() => saveCurrentZoom(window), 100);
  });
  window.on('close', (event) => {
    writeWindowState(window);
    saveCurrentZoom(window);
    // Closing the window keeps the app playing in the tray unless Close to Tray is
    // switched off; Quit (menu or tray) ends it for real.
    if (!isQuitting && tray && readSettings().closeToTray !== false) {
      event.preventDefault();
      hideToTray();
    }
  });
  window.on('show', () => {
    // The window is back, so the mini-player that stood in for it steps aside.
    if (miniPlayerAutoShown) hideMiniPlayer();
  });
  window.on('closed', () => {
    mainWindow = null;
    // There is no player left to show, and the app must still be able to end.
    closeMiniPlayerWindow();
  });

  watchPage(window);
  window.loadURL(START_URL);
}

/// The menu shown by right-clicking in the page.
function buildContextMenu(contents, params) {
  const template = [];
  if (params.isEditable) {
    const flags = params.editFlags;
    template.push(
      { label: 'Undo', enabled: flags.canUndo, click: () => contents.undo() },
      { label: 'Redo', enabled: flags.canRedo, click: () => contents.redo() },
      { type: 'separator' },
      { label: 'Cut', enabled: flags.canCut, click: () => contents.cut() },
      { label: 'Copy', enabled: flags.canCopy, click: () => contents.copy() },
      { label: 'Paste', enabled: flags.canPaste, click: () => contents.paste() },
      { type: 'separator' },
      { label: 'Select All', enabled: flags.canSelectAll, click: () => contents.selectAll() },
    );
  } else if (params.selectionText) {
    template.push({ label: 'Copy', click: () => contents.copy() });
  }
  if (params.linkURL) {
    if (!isAppUrl(params.linkURL)) {
      template.push({ label: 'Open Link in Browser', click: () => keepOutOfWindow(params.linkURL) });
    }
    template.push({ label: 'Copy Link Address', click: () => clipboard.writeText(params.linkURL) });
  }
  if (params.mediaType === 'image' && params.srcURL) {
    template.push({ label: 'Copy Image Address', click: () => clipboard.writeText(params.srcURL) });
  }
  if (template.length) template.push({ type: 'separator' });
  template.push({ label: 'Inspect Element', click: () => contents.inspectElement(params.x, params.y) });
  return Menu.buildFromTemplate(template);
}

/// Runs in every page before any of its own code: navigation stays inside the
/// app, and nothing else can be embedded. The shell's own mini-player page gets
/// the same guards, but no right-click menu.
function guardContents(contents) {
  const isMiniPlayer = creatingMiniPlayerWindow;
  contents.on('will-navigate', (event, url) => {
    // The retry page's Clear Cache button.
    if (url.startsWith('ostrify-clear-cache:') && contents.getURL().startsWith('data:text/html')) {
      event.preventDefault();
      void clearCacheAndReload(BrowserWindow.fromWebContents(contents) ?? mainWindow);
      return;
    }
    if (keepOutOfWindow(url)) event.preventDefault();
  });
  // Links with target="_blank" and window.open() calls. These open in the
  // default browser, including app links such as embed previews, because the
  // shell keeps the app itself in one window.
  contents.setWindowOpenHandler(({ url }) => {
    if (isAppUrl(url)) openInBrowser(url);
    else keepOutOfWindow(url);
    return { action: 'deny' };
  });
  contents.on('will-attach-webview', (event) => event.preventDefault());
  if (isMiniPlayer) return;
  contents.on('context-menu', (_event, params) => {
    const menu = buildContextMenu(contents, params);
    menu.popup({ window: BrowserWindow.fromWebContents(contents) ?? undefined });
  });
}

// Opening a second copy brings the first one forward.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // Playback may start from a saved queue, without a click on the page.
  app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

  // Windows files the app's notifications under the name the installer gives
  // its shortcuts, so they carry the app's own icon and name.
  if (process.platform === 'win32') app.setAppUserModelId('us.studio314.ostrify');

  app.on('second-instance', () => showWindow());

  app.on('web-contents-created', (_event, contents) => guardContents(contents));

  app.on('before-quit', () => {
    isQuitting = true;
  });

  app.whenReady().then(() => {
    session.defaultSession.setPermissionRequestHandler((_contents, permission, callback) => {
      callback(PERMISSIONS.has(permission));
    });
    session.defaultSession.setPermissionCheckHandler((_contents, permission) => PERMISSIONS.has(permission));
    handleDownloads();
    handleMiniPlayerCommands();
    // A screen that changed or went away must not leave the mini-player out of sight.
    for (const event of ['display-added', 'display-removed', 'display-metrics-changed']) {
      screen.on(event, () => {
        if (miniPlayerShown) placeMiniPlayer();
      });
    }
    createTray();
    buildMenu();
    createWindow();

    // A quiet opt-in check soon after the window opens; "Check for Updates…" in the menu always works.
    if (readSettings().checkForUpdates === true) {
      setTimeout(() => { void checkForUpdates(false); }, 8000);
    }

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
      else showWindow();
    });
  }).catch((error) => {
    // Without a window there is nothing to show, so the app ends with the cause.
    console.error(`The window could not be opened: ${error}`);
    app.quit();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
