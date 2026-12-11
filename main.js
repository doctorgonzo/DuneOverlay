// Dune Deep Desert map overlay: a floating, always-on-top window that shows
// the method.gg Deep Desert map over a fullscreen GeForce Now stream.
const { app, BrowserWindow, clipboard, globalShortcut, ipcMain, session, shell, screen } = require('electron');
const crypto = require('crypto');
const { execFile } = require('child_process');
const os = require('os');
const locate = require('./locate');
const { ElectronBlocker } = require('@ghostery/adblocker-electron');
const fs = require('fs');
const path = require('path');

// Map sources the overlay can switch between (the ⇄ button or Ctrl+Option+S).
const MAPS = [
  {
    id: 'method',
    label: 'method.gg',
    url: 'https://www.method.gg/dune-awakening/deep-desert-companion#desert-map',
    host: 'www.method.gg',
    scrollTo: 'desert-map', // element id to scroll to once the page loads
    compactable: true, // hide the site's header/nav/ads in compact mode
    // Fit mode: the grid is a fixed-size block, so isolate it and scale it to the window.
    fit: { selectors: ['.ddc-basic-map .grid-wrapper', '.grid-wrapper', '[class*="ddc-"][class*="map"]'] },
  },
  {
    id: 'gamingtools',
    label: 'gaming.tools',
    url: 'https://dune.gaming.tools/deep-desert',
    host: 'dune.gaming.tools',
    scrollTo: null,
    compactable: false, // its header/nav hold the map's own controls
    fit: null, // no fit mode: hiding its sidebar/header breaks features you need; use the site's own zoom
  },
];
const currentMap = () => MAPS.find((m) => m.id === settings.map) || MAPS[0];
const nextMap = () => MAPS[(MAPS.indexOf(currentMap()) + 1) % MAPS.length];
const ALLOWED_HOSTS = new Set(MAPS.map((m) => m.host));

// For testing: DUNE_OVERLAY_PROFILE=name runs with its own settings folder (and its own
// single-instance lock), so it doesn't clash with the installed app or overwrite its settings.
if (process.env.DUNE_OVERLAY_PROFILE) {
  app.setPath('userData', path.join(app.getPath('appData'), `Dune Overlay (${process.env.DUNE_OVERLAY_PROFILE})`));
}

// Let the hidden sound window play audio without a user gesture.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
// Auto-locate captures the screen with desktopCapturer. With these on, recent macOS routes that
// through the system screen-sharing picker, which never appears for a Dock-less panel app, so the
// capture would wait forever. Off, it uses the plain Screen Recording permission.
app.commandLine.appendSwitch('disable-features', 'ScreenCaptureKitPickerScreen,ScreenCaptureKitStreamPickerSonoma');

// ---------- persisted settings ----------
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
const defaults = { bounds: null, opacity: 0.85, zoom: 0.8, compact: true, map: 'method', adblock: true, dock: { h: null, v: null }, locked: false, sounds: true, volume: 0.5, fit: true, shaded: false, expandedHeight: null };
let settings = { ...defaults };

function loadSettings() {
  try {
    settings = { ...defaults, ...JSON.parse(fs.readFileSync(settingsFile(), 'utf8')) };
  } catch {
    settings = { ...defaults };
  }
}

let saveTimer = null;
function writeSettingsNow() {
  clearTimeout(saveTimer);
  try {
    fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2));
  } catch (e) {
    console.error('Could not save settings:', e.message);
  }
}
function saveSettings() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(writeSettingsNow, 300);
}

// ---------- ad blocking (uBlock-style EasyList / tracker filter lists) ----------
let blocker = null;
const FILTER_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

async function setupAdblock() {
  const cache = path.join(app.getPath('userData'), 'adblock-engine.bin');
  try {
    // Re-download the filter lists once a week; otherwise start from the local cache.
    const stat = await fs.promises.stat(cache).catch(() => null);
    if (stat && Date.now() - stat.mtimeMs > FILTER_MAX_AGE_MS) await fs.promises.unlink(cache).catch(() => {});

    const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error('timed out loading filter lists')), 15000));
    blocker = await Promise.race([
      ElectronBlocker.fromPrebuiltAdsAndTracking(fetch, {
        path: cache,
        read: fs.promises.readFile,
        write: fs.promises.writeFile,
      }),
      timeout,
    ]);
    applyAdblock();
  } catch (e) {
    console.warn('Ad blocking unavailable:', e.message); // the overlay still works, just with ads
  }
}

function applyAdblock() {
  if (!blocker) return;
  const ses = session.defaultSession;
  const on = blocker.isBlockingEnabled(ses);
  if (settings.adblock && !on) blocker.enableBlockingInSession(ses);
  if (!settings.adblock && on) blocker.disableBlockingInSession(ses);
  console.log(`Ad blocking ${settings.adblock ? 'on' : 'off'}.`);
}

// ---------- sound effects ----------
// Synthesized in sound.html, which runs in a hidden window so sounds survive page navigation and quitting.
let soundWin = null;

function createSoundWindow() {
  soundWin = new BrowserWindow({
    show: false,
    skipTaskbar: true,
    webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false },
  });
  soundWin.loadFile(path.join(__dirname, 'sound.html'));
  soundWin.webContents.once('did-finish-load', applyVolume);
}

function applyVolume() {
  if (soundWin && !soundWin.isDestroyed()) {
    soundWin.webContents.executeJavaScript(`setVolume(${Number(settings.volume)})`).catch(() => {});
  }
}

function play(name) {
  if (!settings.sounds || !soundWin || soundWin.isDestroyed()) return;
  soundWin.webContents.executeJavaScript(`play(${JSON.stringify(name)})`).catch(() => {});
}

// Hide right away, let the close sound finish, then quit.
let quitting = false;
function quitWithSound() {
  if (quitting) return;
  quitting = true;
  if (win && !win.isDestroyed()) {
    settings.bounds = win.getBounds();
    win.hide();
  }
  play('close');
  setTimeout(() => app.quit(), settings.sounds ? 450 : 0);
}

// ---------- window ----------
let win = null;
let clickThrough = false;

function defaultBounds() {
  const { workArea } = screen.getPrimaryDisplay();
  const width = 460;
  const height = 520;
  return { width, height, x: workArea.x + workArea.width - width - 20, y: workArea.y + 20 };
}

// ---------- edge snapping / docking ----------
// Within SNAP px of a screen edge, the window is pulled flush against it ("magnet") and docked there.
// A docked edge is remembered, so the window stays stuck to it across restarts and display changes.
const SNAP = 28;
const workAreaFor = (b) => screen.getDisplayMatching(b).workArea;
const near = (a, b) => Math.abs(a - b) <= SNAP;

// Keep the window on screen and flush against its docked edges.
function anchor(b, dock = settings.dock) {
  const wa = workAreaFor(b);
  const width = Math.min(b.width, wa.width);
  const height = Math.min(b.height, wa.height);
  const clampX = (x) => Math.min(Math.max(x, wa.x), wa.x + wa.width - width);
  const clampY = (y) => Math.min(Math.max(y, wa.y), wa.y + wa.height - height);
  return {
    width,
    height,
    x: dock.h === 'left' ? wa.x : dock.h === 'right' ? wa.x + wa.width - width : clampX(b.x),
    y: dock.v === 'top' ? wa.y : dock.v === 'bottom' ? wa.y + wa.height - height : clampY(b.y),
  };
}

// After a move: which edges is the window close enough to stick to?
function dockAfterMove(b) {
  const wa = workAreaFor(b);
  return {
    h: near(b.x, wa.x) ? 'left' : near(b.x + b.width, wa.x + wa.width) ? 'right' : null,
    v: near(b.y, wa.y) ? 'top' : near(b.y + b.height, wa.y + wa.height) ? 'bottom' : null,
  };
}

// After a resize: stretch any edge that ends up near the screen edge onto it.
function snapResize(b) {
  const wa = workAreaFor(b);
  let { x, y, width, height } = b;
  const waR = wa.x + wa.width;
  const waB = wa.y + wa.height;
  if (near(x, wa.x)) { width += x - wa.x; x = wa.x; }
  if (near(x + width, waR)) width = waR - x;
  if (near(y, wa.y)) { height += y - wa.y; y = wa.y; }
  if (near(y + height, waB)) height = waB - y;
  const bounds = { x, y, width, height };
  return { bounds, dock: dockAfterMove(bounds) };
}

let snapping = false;
function applySnap(bounds, dock) {
  const prev = settings.dock || {};
  if ((dock.h && dock.h !== prev.h) || (dock.v && dock.v !== prev.v)) play('snap');
  settings.dock = dock;
  const cur = win.getBounds();
  if (cur.x !== bounds.x || cur.y !== bounds.y || cur.width !== bounds.width || cur.height !== bounds.height) {
    snapping = true; // our own setBounds fires moved/resized again; ignore those
    win.setBounds(bounds, true); // animated on macOS: the "pull" onto the edge
    setTimeout(() => (snapping = false), 400);
  }
  settings.bounds = bounds;
  saveSettings();
  updateStatus();
}

// Saved bounds, kept on a connected display and against any docked edges.
function startBounds() {
  return settings.bounds ? anchor(settings.bounds) : defaultBounds();
}

const BAR_H = 22; // height of the overlay's title bar; a rolled-up window is just this
const MIN_W = 200;
const MIN_H = 120;

function createWindow() {
  win = new BrowserWindow({
    ...startBounds(),
    minWidth: MIN_W,
    minHeight: settings.shaded ? BAR_H : MIN_H,
    resizable: true, // drag any edge or corner
    movable: true, // moved by our own drag code on the title bar (see dragStart)
    frame: false,
    // An NSPanel can float over another app's fullscreen Space.
    type: process.platform === 'darwin' ? 'panel' : undefined,
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: true,
    show: false,
    // Act on the first click even while the game has focus (otherwise that click only focuses the overlay).
    acceptFirstMouse: true,
    // Transparent window: the opacity slider fades the page (<body>) only, so the title bar stays solid.
    transparent: true,
    backgroundColor: '#00000000',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(__dirname, 'preload.js'),
    },
  });

  // Stay above fullscreen apps (GeForce Now in fullscreen lives in its own Space).
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });

  win.once('ready-to-show', () => {
    win.showInactive();
    play('open');
  });
  // The hidden sound window keeps the app alive, so quit when the overlay itself goes away.
  win.on('closed', () => app.quit());

  // dom-ready fires once the HTML is parsed; did-finish-load can be held up for a long time by ads.
  win.webContents.on('dom-ready', applyPageTweaks);
  win.webContents.on('did-finish-load', applyPageTweaks);
  win.webContents.on('did-navigate-in-page', applyPageTweaks);
  win.webContents.on('did-start-navigation', (_e, _url, isInPlace, isMainFrame) => {
    if (isMainFrame && !isInPlace) baseCssKey = compactCssKey = null; // a new page drops inserted CSS
  });

  // Keep the overlay on method.gg; open any other link in the default browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    try {
      if (!ALLOWED_HOSTS.has(new URL(url).host)) {
        e.preventDefault();
        shell.openExternal(url);
      }
    } catch {
      e.preventDefault();
    }
  });

  // On macOS 'moved' fires continuously while dragging, so snap once the window has
  // stopped moving for a moment. Pausing near an edge pulls it on, like a magnet.
  let moveTimer = null;
  win.on('moved', () => {
    if (snapping || drag || win.isDestroyed()) return;
    clearTimeout(moveTimer);
    moveTimer = setTimeout(() => {
      if (snapping || win.isDestroyed()) return;
      const dock = dockAfterMove(win.getBounds());
      applySnap(anchor(win.getBounds(), dock), dock);
    }, 250);
  });
  win.on('resized', () => {
    if (snapping || win.isDestroyed()) return;
    const { bounds, dock } = snapResize(win.getBounds());
    applySnap(bounds, dock);
  });
  applyLock();

  win.loadURL(currentMap().url);
}

// ---------- dragging the title bar (with a live magnet) ----------
// The bar is not a native drag region: macOS would swallow double-clicks on it, and we want
// double-click to roll the window up. Instead the page reports press/release and we follow the
// cursor from here. Near a screen edge the window sticks to it until you pull SNAP px past.
let drag = null;

function dragStart() {
  if (settings.locked || drag) return;
  const c = screen.getCursorScreenPoint();
  const b = win.getBounds();
  drag = {
    off: { x: c.x - b.x, y: c.y - b.y },
    start: b,
    moved: false,
    liveDock: settings.dock || { h: null, v: null },
    timer: setInterval(dragTick, 8),
  };
}

function dragTick() {
  if (!drag || win.isDestroyed()) return;
  const c = screen.getCursorScreenPoint();
  const b = win.getBounds();
  const free = { x: c.x - drag.off.x, y: c.y - drag.off.y, width: b.width, height: b.height };
  if (!drag.moved && Math.abs(free.x - drag.start.x) + Math.abs(free.y - drag.start.y) < 3) return; // a click, not a drag
  drag.moved = true;
  const dock = dockAfterMove(free);
  const a = anchor(free, dock);
  const pos = { x: dock.h ? a.x : free.x, y: dock.v ? a.y : free.y }; // undocked axes follow the cursor freely
  const prev = drag.liveDock;
  if ((dock.h && dock.h !== prev.h) || (dock.v && dock.v !== prev.v)) play('snap');
  drag.liveDock = dock;
  if (pos.x !== b.x || pos.y !== b.y) win.setPosition(pos.x, pos.y);
}

function dragEnd() {
  if (!drag) return;
  clearInterval(drag.timer);
  const { moved, liveDock } = drag;
  drag = null;
  if (!moved || win.isDestroyed()) return;
  settings.dock = liveDock; // already announced with a snap sound during the drag
  const b = win.getBounds();
  applySnap(anchor(b, liveDock), liveDock); // also pulls it fully onto its display
}

// ---------- roll up to the title bar (double-click the bar) ----------
function setShadedResizable() {
  win.setResizable(!settings.locked && !settings.shaded);
}

function toggleShade() {
  if (!win || win.isDestroyed()) return;
  const b = win.getBounds();
  const fromBottom = settings.dock.v === 'bottom'; // docked to the bottom: roll down onto that edge
  let target;
  if (!settings.shaded) {
    settings.expandedHeight = b.height;
    win.setMinimumSize(MIN_W, BAR_H);
    target = { ...b, height: BAR_H, y: fromBottom ? b.y + b.height - BAR_H : b.y };
    play('shade');
  } else {
    const h = Math.max(MIN_H, settings.expandedHeight || 400);
    target = anchor({ ...b, height: h, y: fromBottom ? b.y + BAR_H - h : b.y });
    play('unshade');
  }
  settings.shaded = !settings.shaded;
  snapping = true;
  win.setBounds(target, true); // macOS animates the frame change: the roll-up/roll-down
  setTimeout(() => {
    snapping = false;
    if (!settings.shaded && !win.isDestroyed()) win.setMinimumSize(MIN_W, MIN_H);
  }, 450);
  setShadedResizable();
  settings.bounds = target;
  saveSettings();
  updateStatus();
}

// ---------- fit map: show the whole map at any window size ----------
const FIT_JS = fs.readFileSync(path.join(__dirname, 'page', 'fit.js'), 'utf8');

function applyFit() {
  if (!win || win.isDestroyed()) return;
  const fit = currentMap().fit;
  const call = settings.fit && fit ? `__duneFit.enable(${JSON.stringify(fit)})` : '__duneFit.disable()';
  win.webContents.mainFrame.executeJavaScript(`window.__duneFit && ${call}`).catch(() => {});
}

function toggleFit() {
  settings.fit = !settings.fit;
  saveSettings();
  play('switch');
  applyFit();
  updateStatus();
}

function switchMap() {
  settings.map = nextMap().id;
  saveSettings();
  play('switch');
  win.loadURL(currentMap().url);
}

// ---------- page tweaks (drag bar, status badge, compact mode) ----------
const BASE_CSS = `
  #dune-overlay-bar {
    position: fixed; top: 0; left: 0; right: 0; height: 22px; z-index: 2147483647;
    cursor: grab;
    background: rgb(20, 16, 10); color: #e8c27a;
    font: 11px/22px -apple-system, sans-serif; padding: 0 8px;
    display: flex; align-items: center; gap: 8px; user-select: none; box-sizing: border-box;
  }
  #dune-overlay-bar .dob-title { flex: 1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  #dune-overlay-bar .dob-status { white-space: nowrap; opacity: 0.8; }
  #dune-overlay-bar input[type=range] { width: 110px; height: 12px; margin: 0; accent-color: #e8c27a; cursor: pointer; }
  #dune-overlay-bar .dob-opacity { min-width: 32px; text-align: right; opacity: 0.85; font-variant-numeric: tabular-nums; cursor: ns-resize; }
  #dune-overlay-bar button {
    all: unset; width: 16px; height: 16px; line-height: 16px; text-align: center;
    border-radius: 3px; color: #e8c27a; cursor: pointer; font-size: 13px;
  }
  #dune-overlay-bar button:hover { background: #b33; color: #fff; }
  #dune-overlay-bar #dune-overlay-lock { font-size: 11px; }
  #dune-overlay-bar #dune-overlay-lock:hover { background: rgba(232, 194, 122, 0.3); }
  #dune-overlay-bar.dragging { cursor: grabbing; }
  #dune-overlay-bar.locked { cursor: default; }
  #dune-overlay-bar button.dob-shade { width: 12px; font-size: 10px; }
  #dune-overlay-bar button.dob-shade:hover, #dune-overlay-bar button.dob-fit:hover { background: rgba(232, 194, 122, 0.3); color: #e8c27a; }
  #dune-overlay-bar button.dob-fit { font-size: 12px; opacity: 0.55; }
  #dune-overlay-bar button.dob-fit.on { opacity: 1; background: rgba(232, 194, 122, 0.2); }
  /* Small windows: drop the less important bits so the controls still fit. */
  @media (max-width: 500px) { #dune-overlay-bar .dob-status { display: none; } }
  @media (max-width: 380px) { #dune-overlay-bar input[type=range] { width: 70px; } }
  @media (max-width: 340px) {
    #dune-overlay-bar input[type=range] { width: 44px; }
    #dune-overlay-bar .dob-opacity { display: none; }
    #dune-overlay-bar .dob-title { display: none; }
  }
  #dune-overlay-bar button.dob-swap {
    width: auto; padding: 0 6px; font-size: 11px; border: 1px solid rgba(232, 194, 122, 0.5);
  }
  #dune-overlay-bar button.dob-swap:hover { background: #e8c27a; color: #1a140c; }
  body { padding-top: 22px !important; }
  #dune-overlay-toast {
    position: fixed; top: 26px; left: 50%; transform: translateX(-50%); z-index: 2147483647;
    max-width: calc(100% - 16px); box-sizing: border-box; padding: 4px 10px; border-radius: 4px;
    background: rgba(20, 16, 10, 0.92); color: #e8c27a; border: 1px solid rgba(232, 194, 122, 0.5);
    font: 11px/1.35 -apple-system, sans-serif; text-align: center; pointer-events: none;
    transition: opacity 0.3s; opacity: 0;
  }
  #dune-overlay-toast.show { opacity: 1; }
  /* "You are here" dot from auto-locate. Lives inside the map cell, so it scales with Fit map. */
  .dune-player-cell { outline: 2px solid rgba(80, 255, 120, 0.85) !important; outline-offset: -2px; position: relative; }
  .dune-player-dot {
    position: absolute; width: 14px; height: 14px; margin: -7px 0 0 -7px; border-radius: 50%; z-index: 50;
    background: #3dff6e; border: 2px solid #0b2a14; box-shadow: 0 0 0 3px rgba(61, 255, 110, 0.35);
    pointer-events: none; animation: dune-pulse 1.6s ease-out infinite;
  }
  @keyframes dune-pulse {
    0% { box-shadow: 0 0 0 0 rgba(61, 255, 110, 0.7); }
    100% { box-shadow: 0 0 0 14px rgba(61, 255, 110, 0); }
  }
  /* The site's own background, on a layer inside <body> so it fades with the map (see __duneFade). */
  body::before {
    content: '' !important; position: fixed !important; inset: 0 !important; z-index: -1 !important;
    pointer-events: none !important; display: block !important;
    background-color: var(--dune-bg-color, #111) !important;
    background-image: var(--dune-bg-image, none) !important;
    background-size: var(--dune-bg-size, auto) !important;
    background-position: var(--dune-bg-position, 0 0) !important;
    background-repeat: var(--dune-bg-repeat, repeat) !important;
  }
`;
const COMPACT_CSS = `
  header, nav, footer, .navbar, [class*="cookie"], [id*="cookie"],
  [class*="advert"], [id*="advert"], [class*="ad-slot"], [id*="google_ads"], ins.adsbygoogle {
    display: none !important;
  }
`;

let baseCssKey = null;
let compactCssKey = null;

async function applyPageTweaks() {
  if (!win || win.isDestroyed()) return;
  const wc = win.webContents;
  wc.setZoomFactor(settings.zoom);
  try {
    // Remove what we inserted earlier first, so running this more than once doesn't stack the CSS.
    for (const key of [baseCssKey, compactCssKey]) {
      if (key) await wc.removeInsertedCSS(key).catch(() => {});
    }
    baseCssKey = await wc.insertCSS(BASE_CSS);
    compactCssKey = settings.compact && currentMap().compactable ? await wc.insertCSS(COMPACT_CSS) : null;
    await wc.mainFrame.executeJavaScript(`
      (() => {
        // Fade the page, not the bar: the bar lives outside <body>, so body opacity leaves it solid.
        // <html> and <body> must both be transparent: otherwise CSS paints their background on the
        // canvas behind the page, which body opacity doesn't reach. The site's background is copied
        // onto a fixed body::before layer instead (see BASE_CSS), which fades with the rest of <body>.
        window.__duneFade = (op) => {
          const html = document.documentElement;
          const body = document.body;
          if (!body) return;
          html.style.removeProperty('background');
          body.style.removeProperty('background');
          const clear = (c) => !c || c === 'transparent' || /^rgba\\(.*,\\s*0\\)$/.test(c);
          const bs = getComputedStyle(body);
          const hs = getComputedStyle(html);
          const src = !clear(bs.backgroundColor) || bs.backgroundImage !== 'none' ? bs
            : !clear(hs.backgroundColor) || hs.backgroundImage !== 'none' ? hs : null;
          const vars = {
            '--dune-bg-color': src && !clear(src.backgroundColor) ? src.backgroundColor : '#111',
            '--dune-bg-image': src ? src.backgroundImage : 'none',
            '--dune-bg-size': src ? src.backgroundSize : 'auto',
            '--dune-bg-position': src ? src.backgroundPosition : '0 0',
            '--dune-bg-repeat': src ? src.backgroundRepeat : 'repeat',
          };
          for (const [k, v] of Object.entries(vars)) body.style.setProperty(k, v);
          html.style.setProperty('background', 'transparent', 'important');
          body.style.setProperty('background', 'transparent', 'important');
          body.style.setProperty('opacity', String(op), 'important');
        };
        let bar = document.getElementById('dune-overlay-bar');
        if (!bar) {
          const el = (tag, props) => Object.assign(document.createElement(tag), props);
          bar = el('div', { id: 'dune-overlay-bar' });
          // Opacity slider: ${SLIDER_STEPS} steps on a square curve, so the low end (where small changes
          // are most visible) gets the finest control. Scroll over it for 0.5% steps (Shift: 0.1%).
          const MIN = ${OPACITY_MIN};
          const STEPS = ${SLIDER_STEPS};
          const toOp = (pos) => MIN + (1 - MIN) * Math.pow(pos / STEPS, 2);
          const toPos = (op) => Math.round(STEPS * Math.sqrt(Math.max(0, Math.min(1, (op - MIN) / (1 - MIN)))));
          const fmt = (op) => (op < 0.1 ? (op * 100).toFixed(1) : String(Math.round(op * 100))) + '%';
          window.__duneOpacity = ${settings.opacity};
          const slider = el('input', {
            id: 'dune-overlay-opacity', type: 'range', min: 0, max: STEPS, step: 1,
            value: toPos(window.__duneOpacity), title: 'Map opacity (scroll for fine steps, Shift for finer)',
          });
          const readout = el('span', {
            id: 'dune-overlay-opacity-value', className: 'dob-opacity',
            textContent: fmt(window.__duneOpacity), title: slider.title,
          });
          const setOp = (op) => {
            const v = Math.round(Math.max(MIN, Math.min(1, op)) * 1000) / 1000;
            window.__duneOpacity = v;
            readout.textContent = fmt(v);
            window.__duneFade(v);
            window.duneOverlay && window.duneOverlay.setOpacity(v);
          };
          slider.addEventListener('input', () => setOp(toOp(Number(slider.value))));
          let wheelAcc = 0;
          const onWheel = (e) => {
            e.preventDefault();
            wheelAcc += e.deltaY || e.deltaX; // Shift+wheel arrives as horizontal scroll on macOS
            const n = Math.trunc(wheelAcc / 25);
            if (!n) return;
            wheelAcc -= n * 25;
            setOp(window.__duneOpacity - n * (e.shiftKey ? 0.001 : 0.005));
            slider.value = toPos(window.__duneOpacity);
          };
          slider.addEventListener('wheel', onWheel, { passive: false });
          readout.addEventListener('wheel', onWheel, { passive: false });
          const close = el('button', { textContent: '\\u2715', title: 'Close overlay (Ctrl+Option+Q)' });
          close.addEventListener('click', () => window.duneOverlay && window.duneOverlay.close());
          const swap = el('button', {
            className: 'dob-swap',
            textContent: '\\u21C4 ' + ${JSON.stringify(nextMap().label)},
            title: 'Switch map source (Ctrl+Option+S)',
          });
          swap.addEventListener('click', () => window.duneOverlay && window.duneOverlay.switchMap());
          const lock = el('button', { id: 'dune-overlay-lock', title: 'Lock position and size (Ctrl+Option+L)' });
          lock.addEventListener('click', () => window.duneOverlay && window.duneOverlay.toggleLock());
          const shade = el('button', { className: 'dob-shade', title: 'Roll up / down (double-click the bar)' });
          shade.addEventListener('click', () => window.duneOverlay && window.duneOverlay.toggleShade());
          const fit = el('button', { className: 'dob-fit', textContent: '\u2922', title: 'Fit the whole map to the window (Ctrl+Option+G)' });
          fit.addEventListener('click', () => window.duneOverlay && window.duneOverlay.toggleFit());
          if (${!currentMap().fit}) fit.style.display = 'none'; // this site has no fit mode

          // Drag the window by the bar; double-click it to roll up. Buttons and the slider are excluded.
          const onControl = (e) => e.target.closest('button, input');
          bar.addEventListener('pointerdown', (e) => {
            if (e.button !== 0 || onControl(e) || !window.duneOverlay) return;
            bar.setPointerCapture(e.pointerId);
            bar.classList.add('dragging');
            window.duneOverlay.dragStart();
          });
          const endDrag = () => {
            if (!bar.classList.contains('dragging')) return;
            bar.classList.remove('dragging');
            window.duneOverlay && window.duneOverlay.dragEnd();
          };
          bar.addEventListener('pointerup', endDrag);
          bar.addEventListener('pointercancel', endDrag);
          bar.addEventListener('lostpointercapture', endDrag);
          bar.addEventListener('dblclick', (e) => {
            if (!onControl(e) && window.duneOverlay) window.duneOverlay.toggleShade();
          });

          bar.append(
            shade,
            el('span', { className: 'dob-title', textContent: ${JSON.stringify(currentMap().label)} }),
            swap,
            el('span', { id: 'dune-overlay-status', className: 'dob-status' }),
            slider,
            readout,
            fit,
            lock,
            close,
          );
          document.documentElement.appendChild(bar);
        }
        const target = ${JSON.stringify(currentMap().scrollTo)} && document.getElementById(${JSON.stringify(currentMap().scrollTo)});
        if (target && !window.__duneOverlayScrolled) {
          window.__duneOverlayScrolled = true;
          target.scrollIntoView({ block: 'start' });
        }
      })();
    `);
    await wc.mainFrame.executeJavaScript(FIT_JS);
    applyFit();
    updateStatus();
    showPlayer(); // a reload or map switch drops the dot; put it back
  } catch (e) {
    console.error('Page tweak failed:', e && e.message ? e.message : e);
  }
}

function updateStatus() {
  if (!win || win.isDestroyed()) return;
  const docked = [settings.dock.v, settings.dock.h].filter(Boolean).join('-');
  const text = [
    `zoom ${Math.round(settings.zoom * 100)}%`,
    docked && `docked ${docked}`,
    clickThrough && 'CLICK-THROUGH',
  ].filter(Boolean).join(' · ');
  win.webContents.mainFrame
    .executeJavaScript(`(() => {
      const s = document.getElementById('dune-overlay-status'); if (s) s.textContent = ${JSON.stringify(text)};
      window.__duneOpacity = ${settings.opacity};
      const o = document.getElementById('dune-overlay-opacity');
      if (o && document.activeElement !== o) o.value = ${opacityToPos(settings.opacity)};
      const ov = document.getElementById('dune-overlay-opacity-value');
      if (ov) ov.textContent = ${JSON.stringify(fmtOpacity(settings.opacity))};
      if (window.__duneFade) window.__duneFade(${settings.opacity});
      const bar = document.getElementById('dune-overlay-bar');
      if (bar) bar.classList.toggle('locked', ${settings.locked});
      const sh = bar && bar.querySelector('.dob-shade');
      if (sh) sh.textContent = ${JSON.stringify(settings.shaded ? '▸' : '▾')};
      const f = bar && bar.querySelector('.dob-fit');
      if (f) f.classList.toggle('on', ${settings.fit});
      const l = document.getElementById('dune-overlay-lock');
      if (l) {
        l.textContent = ${JSON.stringify(settings.locked ? '🔒' : '🔓')};
        l.title = ${JSON.stringify(settings.locked ? 'Unlock (Ctrl+Option+L)' : 'Lock position and size (Ctrl+Option+L)')};
      }
    })();`)
    .catch(() => {});
}

// ---------- auto-locate: read your sector off the in-game map (see locate.js) ----------
// With the in-game map open, take a screenshot: ⌘⇧3 saves one per display to the screenshot folder,
// which the overlay watches (below). A screenshot copied to the clipboard (⌘⌃⇧3, ⌘⌃⇧4) works too.
// The overlay sees the new screenshot on the clipboard, reads "Sector A-5" from the map's MAP AREA
// panel and highlights that sector on the method.gg map. ⌃⌥P does the same on demand.
//
// Going through the clipboard means macOS's own screenshot tool does the capturing, so this app
// needs no Screen Recording permission (which macOS kept refusing even with the switch on).
const locateDir = () => path.join(app.getPath('userData'), 'locate');
// The Vision text-recognition helper: bundled next to the app's resources, or built in native/ when run from source.
const ocrPath = () => (app.isPackaged ? path.join(process.resourcesPath, 'ocr') : path.join(__dirname, 'native', 'ocr'));
let lastFix = null; // { sector, row, col } of the last located sector
let locating = false;
let lastShotHash = null; // the last clipboard image we read, so it isn't read twice

function toast(text, ms = 4000) {
  if (!win || win.isDestroyed()) return;
  console.log(`[locate] ${text}`);
  win.webContents.mainFrame
    .executeJavaScript(`(() => {
      let t = document.getElementById('dune-overlay-toast');
      if (!t) { t = document.createElement('div'); t.id = 'dune-overlay-toast'; document.documentElement.appendChild(t); }
      t.textContent = ${JSON.stringify(text)};
      t.classList.add('show');
      clearTimeout(window.__duneToastTimer);
      window.__duneToastTimer = setTimeout(() => t.classList.remove('show'), ${ms});
    })();`)
    .catch(() => {});
}

const clipboardHasImage = () => clipboard.availableFormats().some((f) => f.startsWith('image/'));

// A clipboard image we haven't read yet, as PNG bytes, or null.
function newClipboardShot() {
  if (!clipboardHasImage()) return null;
  const img = clipboard.readImage();
  if (img.isEmpty()) return null;
  const png = img.toPNG();
  const hash = crypto.createHash('sha1').update(png).digest('hex');
  if (hash === lastShotHash) return null;
  return { png, hash, size: img.getSize() };
}

// Is this image a ⌘⌃⇧3 shot of the main display while there are others? That shortcut only copies
// the main display, so a game on another display isn't in it.
function mainDisplayOnlyShot(size) {
  const displays = screen.getAllDisplays();
  if (displays.length < 2) return false;
  const main = screen.getPrimaryDisplay();
  return Math.abs(size.width - main.bounds.width * main.scaleFactor) <= 2
    && Math.abs(size.height - main.bounds.height * main.scaleFactor) <= 2;
}
const OTHER_DISPLAY_HINT = '⌘⌃⇧3 only copies your main display. Press ⌘⇧3 instead: it saves every display, and the overlay picks out the game.';

// auto: started by the clipboard watcher. Stays quiet unless it finds a sector, since the image
// may be anything you copied.
async function locateNow({ auto = false } = {}) {
  if (locating) return;
  if (!fs.existsSync(ocrPath())) {
    if (!auto) toast('The text-recognition helper is missing. Rebuild with npm run install-app.', 7000);
    return;
  }
  const shot = newClipboardShot();
  // Without a new screenshot, capture the screen ourselves, but only if macOS says we may:
  // otherwise every press would bring up permission prompts.
  if (!shot && (auto || locate.screenPermission() !== 'granted')) {
    if (!auto) {
      toast('Open the in-game map and press ⌘⇧3. The overlay picks the screenshot up from there.', 8000);
    }
    return;
  }
  locating = true;
  const slow = setTimeout(() => toast('Reading the map… (the first time after login takes up to 30 s)', 30000), 1500);
  try {
    if (shot) lastShotHash = shot.hash;
    const { found, lines } = await locate.locateSector(ocrPath(), locateDir(), shot && shot.png);
    if (!found) {
      if (shot && mainDisplayOnlyShot(shot.size)) toast(OTHER_DISPLAY_HINT, 9000); // most likely meant for us, even if auto
      else if (!auto) {
        toast(lines.length
          ? 'No "Sector" name in the screenshot. Open the in-game map (M) and take the screenshot again. ⌃⌥⇧K shows what it read.'
          : 'The screenshot came back blank. Open the in-game map and take it again.', 8000);
      }
      return;
    }
    // It was a map screenshot: take it off the clipboard, so the next ⌘⌃⇧3 shows up as new.
    if (shot && clipboardHasImage()) clipboard.clear();
    applyFound(found, shot ? 'clipboard' : 'own capture');
  } catch (e) {
    console.warn(`[locate] failed: ${e.message}`);
    if (!auto) toast(`Locate failed: ${e.message}`, 8000);
  } finally {
    clearTimeout(slow);
    locating = false;
  }
}

function applyFound(found, via) {
  console.log(`[locate] ${found.sector} from the ${found.source} (${via})`);
  lastFix = { sector: found.sector, row: found.row, col: found.col };
  play('snap');
  toast(`You're in ${found.sector}${found.source === 'map label' ? ' (from a map label, check it)' : ''}`, 5000);
  showPlayer(true);
}

// ---------- screenshot folder: ⌘⇧3 saves one file per display, wherever the game is ----------
// The overlay watches the folder macOS saves screenshots to. When new ones arrive (a ⌘⇧3 with two
// displays gives two files at once), it reads them; if one shows the in-game map, it uses that
// and moves that whole batch to the Trash, so locating doesn't litter the folder. Screenshots
// without a sector are left alone.
const SHOT_EXT = /\.(png|jpe?g|heic|tiff?)$/i;
let shotDir = null;
let shotWatcher = null;
let shotBatch = new Set();
let shotTimer = null;
let shotDirWarned = false;

function screenshotDir() {
  return new Promise((resolve) => {
    execFile('/usr/bin/defaults', ['read', 'com.apple.screencapture', 'location'], (err, out) => {
      const dir = !err && out.trim() ? out.trim().replace(/^~(?=$|\/)/, os.homedir()) : path.join(os.homedir(), 'Desktop');
      resolve(dir);
    });
  });
}

async function watchScreenshots() {
  const dir = await screenshotDir();
  if (dir === shotDir && shotWatcher) return;
  if (shotWatcher) shotWatcher.close();
  shotWatcher = null;
  shotDir = dir;
  try {
    fs.readdirSync(dir); // the first touch makes macOS ask for access to Desktop / Documents / Downloads
    shotWatcher = fs.watch(dir, (_ev, name) => {
      if (!name || name.startsWith('.') || !SHOT_EXT.test(name)) return; // macOS writes .Screenshot… first, then renames
      shotBatch.add(path.join(dir, name));
      clearTimeout(shotTimer);
      shotTimer = setTimeout(readScreenshotBatch, 900); // let every display's file land
    });
    shotWatcher.on('error', (e) => console.warn(`[locate] screenshot folder watch: ${e.message}`));
    console.log(`[locate] watching ${dir} for screenshots`);
  } catch (e) {
    console.warn(`[locate] can't read the screenshot folder ${dir}: ${e.message}`);
    if (!shotDirWarned) {
      shotDirWarned = true;
      toast(`Auto-locate can't read your screenshot folder (${path.basename(dir)}). Allow access when macOS asks, or press ⌘⇧5 › Options and save screenshots to another folder.`, 12000);
    }
  }
}

async function readScreenshotBatch() {
  const batch = [...shotBatch];
  shotBatch = new Set();
  const now = Date.now();
  const fresh = batch.filter((f) => {
    try {
      const st = fs.statSync(f);
      return st.isFile() && now - st.birthtimeMs < 20000; // just taken, not an old file renamed or moved in
    } catch {
      return false;
    }
  });
  if (!fresh.length || !fs.existsSync(ocrPath())) return;
  if (locating) {
    fresh.forEach((f) => shotBatch.add(f)); // busy: try again in a moment
    shotTimer = setTimeout(readScreenshotBatch, 1000);
    return;
  }
  locating = true;
  const slow = setTimeout(() => toast('Reading the map… (the first time after login takes up to 30 s)', 30000), 1500);
  try {
    for (const file of fresh) {
      const { found } = await locate.locateSector(ocrPath(), locateDir(), fs.readFileSync(file));
      if (!found) continue;
      for (const f of fresh) await shell.trashItem(f).catch((e) => console.warn(`[locate] couldn't trash ${f}: ${e.message}`));
      applyFound(found, `screenshot ${path.basename(file)}`);
      return;
    }
    console.log(`[locate] ${fresh.length} new screenshot(s), no sector in them`);
  } catch (e) {
    console.warn(`[locate] reading screenshots failed: ${e.message}`);
  } finally {
    clearTimeout(slow);
    locating = false;
  }
}

// Watch for a new image on the clipboard. Only the list of formats is checked each second (cheap);
// the image itself is read once, when one appears.
function watchClipboard() {
  let had = clipboardHasImage();
  setInterval(() => {
    const has = clipboardHasImage();
    if (has && !had) locateNow({ auto: true });
    had = has;
  }, 1000);
}

// Highlight the located sector on the method.gg map. Other map sources just get the toast.
function showPlayer(scroll = false, tries = 0) {
  if (!lastFix || !win || win.isDestroyed() || currentMap().id !== 'method') return;
  const f = lastFix;
  win.webContents.mainFrame
    .executeJavaScript(`(() => {
      document.querySelectorAll('.dune-player-dot').forEach((e) => e.remove());
      document.querySelectorAll('.dune-player-cell').forEach((e) => e.classList.remove('dune-player-cell'));
      const cell = document.querySelector('[data-main-cell="${f.row}:${f.col}"]');
      if (!cell) return false;
      cell.classList.add('dune-player-cell');
      const dot = document.createElement('div');
      dot.className = 'dune-player-dot'; // centre of the sector: the panel only names the sector
      dot.style.left = dot.style.top = '50%';
      cell.appendChild(dot);
      if (${scroll} && !document.documentElement.classList.contains('dune-fit-scale')) {
        cell.scrollIntoView({ block: 'center', inline: 'center', behavior: 'smooth' });
      }
      return true;
    })();`)
    .then((ok) => {
      if (!ok && tries < 10) setTimeout(() => showPlayer(scroll, tries + 1), 1000); // map not rendered yet
    })
    .catch(() => {});
}

// ---------- hotkeys ----------
const clamp =(v, lo, hi) => Math.min(hi, Math.max(lo, v));

// Map opacity: 1%–100%, stored to 0.1%. The slider maps its position on a square curve.
const OPACITY_MIN = 0.01;
const SLIDER_STEPS = 1000;
const opacityToPos = (op) => Math.round(SLIDER_STEPS * Math.sqrt(clamp((op - OPACITY_MIN) / (1 - OPACITY_MIN), 0, 1)));
const fmtOpacity = (op) => (op < 0.1 ? (op * 100).toFixed(1) : String(Math.round(op * 100))) + '%';

const hotkeys = {
  // Show / hide the overlay without taking focus from the game.
  'Control+Alt+M': () => {
    if (win.isVisible()) {
      win.hide();
      play('close');
    } else {
      win.showInactive();
      play('open');
    }
  },

  // Sound effects on/off.
  'Control+Alt+N': () => {
    settings.sounds = !settings.sounds;
    saveSettings();
    play('unlock'); // confirmation tick when turning sounds back on (silent when muting)
    console.log(`Sounds ${settings.sounds ? 'on' : 'off'}.`);
  },

  // Mouse passes through to the game while on; turn off to pan/zoom the map.
  'Control+Alt+C': () => {
    clickThrough = !clickThrough;
    win.setIgnoreMouseEvents(clickThrough, { forward: true });
    updateStatus();
  },

  'Control+Alt+Up': () => setOpacity(settings.opacity + 0.01),
  'Control+Alt+Down': () => setOpacity(settings.opacity - 0.01),

  'Control+Alt+=': () => setZoom(settings.zoom + 0.1),
  'Control+Alt+-': () => setZoom(settings.zoom - 0.1),

  // Hide the site's header, nav, footer and ads.
  'Control+Alt+F': () => {
    settings.compact = !settings.compact;
    saveSettings();
    applyPageTweaks();
  },

  // Move / resize from the keyboard (works even in click-through mode).
  'Control+Alt+Shift+Left': () => nudge(-STEP, 0, 0, 0),
  'Control+Alt+Shift+Right': () => nudge(STEP, 0, 0, 0),
  'Control+Alt+Shift+Up': () => nudge(0, -STEP, 0, 0),
  'Control+Alt+Shift+Down': () => nudge(0, STEP, 0, 0),
  'Control+Alt+]': () => nudge(0, 0, STEP, STEP),
  'Control+Alt+[': () => nudge(0, 0, -STEP, -STEP),

  // Reload the map (it is updated after each weekly reset).
  'Control+Alt+R': () => win.loadURL(currentMap().url),

  // Fit the whole map to the window (method.gg only).
  'Control+Alt+G': () => currentMap().fit && toggleFit(),

  // Roll the window up to its title bar / back down.
  'Control+Alt+U': () => toggleShade(),

  // Lock / unlock the window's position and size.
  'Control+Alt+L': () => toggleLock(),

  // Switch between method.gg and gaming.tools.
  'Control+Alt+S': () => switchMap(),

  // Turn ad blocking on/off (if a map breaks with it on).
  'Control+Alt+A': () => {
    settings.adblock = !settings.adblock;
    saveSettings();
    applyAdblock();
    win.webContents.reload();
  },

  // Auto-locate (see locate.js): read your sector off the open in-game map.
  'Control+Alt+P': () => locateNow(),
  // Open the folder with the last capture and the text read from it.
  'Control+Alt+Shift+K': () => {
    fs.mkdirSync(locateDir(), { recursive: true });
    shell.openPath(locateDir());
  },

  'Control+Alt+Q': () => quitWithSound(),
};

const STEP = 30; // bigger than SNAP, so one nudge pulls the window off an edge
function nudge(dx, dy, dw, dh) {
  if (settings.locked) return;
  const b = win.getBounds();
  if ((dw || dh) && settings.shaded) return; // rolled up: only the bar is showing
  if (dw || dh) {
    // Resize, keeping docked edges in place (undocked: grow from the top-right corner).
    const [minW, minH] = win.getMinimumSize();
    const width = Math.max(minW, b.width + dw);
    const height = Math.max(minH, b.height + dh);
    const x = settings.dock.h === 'left' ? b.x : b.x + b.width - width;
    const y = settings.dock.v === 'bottom' ? b.y + b.height - height : b.y;
    applySnap(anchor({ x, y, width, height }), settings.dock);
  } else {
    const moved = { ...b, x: b.x + dx, y: b.y + dy };
    const dock = dockAfterMove(moved);
    applySnap(anchor(moved, dock), dock);
  }
}

// Lock: the window can't be moved or resized until unlocked.
function applyLock() {
  win.setMovable(!settings.locked);
  setShadedResizable();
  updateStatus();
}
function toggleLock() {
  settings.locked = !settings.locked;
  saveSettings();
  play(settings.locked ? 'lock' : 'unlock');
  applyLock();
}

// Keep docked windows on their edges when displays change (resolution, Dock size, monitor unplugged).
function reanchor() {
  if (!win || win.isDestroyed()) return;
  applySnap(anchor(win.getBounds()), settings.dock);
}

function setOpacity(v) {
  settings.opacity = Math.round(clamp(v, OPACITY_MIN, 1) * 1000) / 1000;
  saveSettings();
  updateStatus(); // applies the opacity to the page body (see __duneFade)
  // macOS draws a transparent window's shadow from its content; refresh it after the fade.
  setTimeout(() => win && !win.isDestroyed() && win.invalidateShadow(), 80);
}

function setZoom(v) {
  settings.zoom = Math.round(clamp(v, 0.3, 2) * 10) / 10;
  win.webContents.setZoomFactor(settings.zoom);
  saveSettings();
  updateStatus();
}

// Messages from the overlay bar. Only accept them from our own window.
function fromOverlay(event) {
  return win && !win.isDestroyed() && event.sender === win.webContents;
}
ipcMain.on('overlay:set-opacity', (event, value) => {
  if (fromOverlay(event) && Number.isFinite(value)) setOpacity(value);
});
ipcMain.on('overlay:switch-map', (event) => {
  if (fromOverlay(event)) switchMap();
});
ipcMain.on('overlay:toggle-lock', (event) => {
  if (fromOverlay(event)) toggleLock();
});
ipcMain.on('overlay:drag-start', (event) => {
  if (fromOverlay(event)) dragStart();
});
ipcMain.on('overlay:drag-end', (event) => {
  if (fromOverlay(event)) dragEnd();
});
ipcMain.on('overlay:toggle-shade', (event) => {
  if (fromOverlay(event)) toggleShade();
});
ipcMain.on('overlay:toggle-fit', (event) => {
  if (fromOverlay(event)) toggleFit();
});
ipcMain.on('overlay:close', (event) => {
  if (fromOverlay(event)) quitWithSound();
});

function registerHotkeys() {
  for (const [accel, fn] of Object.entries(hotkeys)) {
    if (!globalShortcut.register(accel, () => win && !win.isDestroyed() && fn())) {
      console.warn(`Hotkey ${accel} is taken by another app.`);
    }
  }
}

// ---------- app lifecycle ----------
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.whenReady().then(async () => {
    // Run as an accessory app (no Dock icon) so the panel can show over fullscreen apps.
    if (process.platform === 'darwin' && app.dock) app.dock.hide();
    loadSettings();
    await setupAdblock();
    createSoundWindow();
    createWindow();
    registerHotkeys();
    watchClipboard();
    watchScreenshots();
    setInterval(watchScreenshots, 60000); // follow a change of screenshot folder
    for (const ev of ['display-metrics-changed', 'display-added', 'display-removed']) screen.on(ev, reanchor);
    console.log('Dune overlay running. Ctrl+Option+M show/hide, Ctrl+Option+C click-through, Ctrl+Option+Q quit.');
  });

  // Clicking the Dock icon again brings a hidden overlay back.
  app.on('second-instance', () => {
    if (win && !win.isDestroyed() && !win.isVisible()) {
      win.showInactive();
      play('open');
    }
  });
  // Save size/position/opacity immediately on quit (normal saves wait 300 ms).
  app.on('before-quit', () => {
    if (win && !win.isDestroyed()) settings.bounds = win.getBounds();
    writeSettingsNow();
  });
  app.on('will-quit', () => globalShortcut.unregisterAll());
  app.on('window-all-closed', () => app.quit());
}
