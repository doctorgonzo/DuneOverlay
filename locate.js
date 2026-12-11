// Auto-locate: read which sector you're in off the in-game map.
//
// GeForce NOW only sends us video, so there's no position data to read. But with the in-game map
// open, its MAP AREA panel names your sector ("Sector A-5"). We take a screenshot, run macOS's
// Vision text recognition on it (native/ocr, a tiny Swift helper) and pick that name out.
//
// The screenshot normally comes from the clipboard: macOS's own ⌘⌃⇧3 shortcut copies the screen
// there, which needs no Screen Recording permission for this app. Capturing the screen ourselves
// (captureScreen) is only a fallback, because macOS can refuse it even with the permission switched on.
//
// Everything here runs on the Mac's own screen image; nothing touches the game or the stream.
const { desktopCapturer, screen, systemPreferences } = require('electron');
const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

function screenPermission() {
  if (process.platform !== 'darwin') return 'granted';
  return systemPreferences.getMediaAccessStatus('screen'); // granted | denied | restricted | not-determined | unknown
}

const withTimeout = (promise, ms, what) =>
  Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error(`${what} timed out`)), ms))]);

const run = (file, args, ms, what) =>
  withTimeout(
    new Promise((resolve, reject) => {
      execFile(file, args, { maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) =>
        err ? reject(new Error((stderr || err.message).trim())) : resolve(stdout));
    }),
    ms,
    what,
  );

// Electron's capture (ScreenCaptureKit underneath), saved as a PNG.
async function captureWithElectron(display, file) {
  const width = Math.round(display.bounds.width * display.scaleFactor);
  const height = Math.round(display.bounds.height * display.scaleFactor);
  const sources = await withTimeout(
    desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width, height } }),
    6000,
    'screen capture',
  );
  const src = sources.find((s) => s.display_id === String(display.id)) || (sources.length === 1 ? sources[0] : null);
  if (!src || src.thumbnail.isEmpty()) throw new Error('screen capture returned nothing');
  await fs.promises.writeFile(file, src.thumbnail.toPNG());
}

// Fallback: macOS's own screencapture tool, run as a child of the app (so it uses the app's permission).
async function captureWithTool(display, file) {
  const primary = screen.getPrimaryDisplay();
  const others = screen.getAllDisplays().filter((d) => d.id !== primary.id);
  const index = display.id === primary.id ? 1 : 2 + others.findIndex((d) => d.id === display.id); // -D counts from the main display
  await run('/usr/sbin/screencapture', ['-x', '-t', 'png', '-D', String(index), file], 8000, 'screencapture');
}

// Capture the display the mouse is on (with GeForce NOW fullscreen, that's the game's display).
async function captureScreen(file) {
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  try {
    await captureWithElectron(display, file);
  } catch (e) {
    console.warn(`[locate] Electron capture failed (${e.message}); trying screencapture`);
    try {
      await captureWithTool(display, file);
    } catch (e2) {
      throw new Error(`couldn't capture the screen (${e.message}; ${e2.message})`);
    }
  }
}

// Text in the image, as [{ text, conf, x, y, w, h }] with positions as fractions of the image.
// The first run after login loads Vision's models and can take ~30 s; after that it's ~0.2 s.
async function readText(ocrPath, file) {
  return JSON.parse(await run(ocrPath, [file], 45000, 'text recognition'));
}

// "Sector A-5" (and close misreads: "A5", "A - 5", S for 5, I/l for 1) -> { row: 'A', col: 5 }.
const SECTOR_RE = /sector\s*([a-i])\s*[-–—_.]?\s*([1-9sil|])\b/i;
function parseSector(text) {
  const m = SECTOR_RE.exec(text);
  if (!m) return null;
  const digit = { s: '5', S: '5', i: '1', I: '1', l: '1', '|': '1' }[m[2]] || m[2];
  return { row: m[1].toUpperCase(), col: Number(digit), sector: `${m[1].toUpperCase()}-${digit}` };
}

// Pick your sector out of everything on screen. The map also labels the sectors it shows, so prefer
// the line right under the MAP AREA heading; failing that, the sector named most often.
function findSector(lines) {
  const hits = lines.map((l) => ({ ...l, ...parseSector(l.text) })).filter((l) => l.row);
  if (!hits.length) return null;
  const heading = lines.find((l) => /map\s*area/i.test(l.text));
  if (heading) {
    const below = hits
      .filter((h) => h.y > heading.y && h.y - heading.y < 0.1 && Math.abs(h.x - heading.x) < 0.1)
      .sort((a, b) => a.y - b.y)[0];
    if (below) return { ...below, source: 'MAP AREA panel' };
  }
  const counts = {};
  for (const h of hits) counts[h.sector] = (counts[h.sector] || 0) + 1;
  const best = hits.sort((a, b) => counts[b.sector] - counts[a.sector])[0];
  return { ...best, source: 'map label' };
}

// Read and find, from a screenshot (PNG bytes) when given one, otherwise from a capture of our own.
// Keeps the image and what was read in `debugDir` for troubleshooting.
async function locateSector(ocrPath, debugDir, png = null) {
  await fs.promises.mkdir(debugDir, { recursive: true });
  const file = path.join(debugDir, 'last-capture.png');
  const t0 = Date.now();
  if (png) await fs.promises.writeFile(file, png);
  else await captureScreen(file);
  const t1 = Date.now();
  const lines = await readText(ocrPath, file);
  const t2 = Date.now();
  await fs.promises
    .writeFile(path.join(debugDir, 'last-text.txt'), lines.map((l) => `${l.y.toFixed(3)} ${l.x.toFixed(3)}  ${l.text}`).join('\n'))
    .catch(() => {});
  console.log(`[locate] capture ${t1 - t0} ms, text ${t2 - t1} ms, ${lines.length} lines`);
  return { found: findSector(lines), lines };
}

module.exports = { screenPermission, locateSector, parseSector, findSector };
