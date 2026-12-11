<p align="center">
  <img src="build/icon.png" width="128" alt="Dune Overlay icon">
</p>

<h1 align="center">Dune Overlay</h1>

<p align="center">
  A floating, always-on-top Deep Desert map for <b>Dune: Awakening</b> on macOS.<br>
  Built for playing through <b>GeForce NOW</b>, where you can't mod the game or alt-tab to a browser without losing your view.
</p>

---

Dune Overlay puts a community Deep Desert map in a small window that floats above the game, including when GeForce NOW is fullscreen. You can dock it to a corner, fade it, shrink it, or roll it up to just its title bar.

It runs only on your Mac. It never touches the game or the stream, so there's nothing for anti-cheat to object to. It's just a window on your desktop.

## Features

- **Always on top, even over fullscreen GeForce NOW.** It's a macOS panel that floats over other apps' fullscreen Spaces without stealing focus from the game.
- **Two map sources:** [method.gg's Deep Desert companion](https://www.method.gg/dune-awakening/deep-desert-companion) and [dune.gaming.tools](https://dune.gaming.tools/deep-desert). Switch between them with one click (⇄).
- **Fit map:** on method.gg, the map grid is isolated and scaled down to fit the window, so a small overlay still shows the whole map with icons and tooltips working.
- **Fades the map, not the controls:** the opacity slider goes from 1% to 100%. It's finest at the low end, and you can scroll over it for 0.5% steps (0.1% with Shift). The title bar stays solid.
- **Magnetic edge snapping:** drag near a screen edge or corner and the window sticks to it. A docked window stays docked across restarts, resolution changes and monitor changes.
- **Roll up:** double-click the title bar to collapse the window to just its bar, with a smooth animation.
- **Lock:** freeze the position and size so you can't knock it out of place mid-fight.
- **Click-through mode:** let the mouse pass through to the game while the map stays visible.
- **Built-in ad and tracker blocking:** uses uBlock-style filter lists through [`@ghostery/adblocker-electron`](https://github.com/ghostery/adblocker).
- **Subtle sound effects:** quiet sounds generated with Web Audio for opening, closing, switching, docking and rolling up. They can be muted.
- **Remembers everything:** size, position, dock, opacity, zoom, map source and rolled-up state.
- **Global hotkeys:** control it without leaving the game.

## Requirements

- macOS on Apple Silicon. The packaging script targets `arm64`; for Intel, change `--arch` in `package.json`.
- [Node.js](https://nodejs.org/) 18 or newer
- Xcode Command Line Tools, for `codesign`, `iconutil` and `swift`; only needed to rebuild the icon or the app

## Install

```bash
git clone https://github.com/doctorgonzo/DuneOverlay.git
cd DuneOverlay
npm install
npm run install-app
```

`install-app` does three things:
1. Builds `Dune Overlay.app`.
2. Copies it to `~/Applications` with an ad-hoc signature.
3. Pins it to your Dock. The Dock restarts once.

Run it again after changing the code.

While it's running, the overlay has no Dock icon of its own; that's what lets it float over fullscreen apps. Clicking the pinned icon brings a hidden overlay back.

### Run from source

```bash
./start.sh        # installs Electron on first run, then starts the overlay
```

## Using it

| Control | What it does |
| --- | --- |
| **Drag the title bar** | Move the window. Near a screen edge it snaps and docks; pull about 28 px past the edge to break free |
| **Drag an edge or corner** | Resize. Edges close to the screen edge stretch onto it |
| **Double-click the title bar** (or ▾) | Roll up to just the bar, or back down |
| **⇄** | Switch between method.gg and dune.gaming.tools |
| **Slider** | Map opacity. Scroll over it for fine steps (Shift for finer) |
| **⤢** | Fit map on or off (method.gg only) |
| **🔓 / 🔒** | Lock or unlock position and size |
| **✕** | Close |

### Hotkeys

All hotkeys are **Ctrl + Option + …**

| Key | Action |
| --- | --- |
| M | Show / hide the overlay |
| C | Click-through on/off (the mouse goes to the game) |
| ↑ / ↓ | Map opacity ±1% |
| = / - | Zoom the map page in / out |
| Shift + ←↑→↓ | Move the overlay |
| ] / [ | Make the overlay bigger / smaller (docked edges stay put) |
| U | Roll up / down |
| G | Fit map on/off |
| L | Lock / unlock |
| S | Switch map source |
| F | Compact mode: hide method.gg's header, nav and ads |
| A | Ad blocking on/off |
| N | Sound effects on/off |
| R | Reload the map (after the weekly reset) |
| P | Auto-locate from a clipboard screenshot (⌘⇧3 with the in-game map open does it automatically) |
| Shift + K | Open the folder with the last auto-locate capture |
| Q | Quit |

If a hotkey does nothing, another app may already be using that shortcut. Running from source prints a warning for each one that couldn't be registered.

### Auto-locate (experimental)

The overlay can't read your position from the game, but it can read a screenshot of it. Open the in-game map (M) and press **⌘⇧3**, macOS's own screenshot shortcut. It saves one screenshot per display, so it works whichever display the game is on. The overlay watches your screenshot folder, finds the screenshot with the in-game map, reads your sector from the **MAP AREA** panel ("Sector A-5") with macOS's built-in text recognition, and outlines that sector on the method.gg map. On dune.gaming.tools it just tells you the sector.

- **Cleans up after itself:** the screenshots from a ⌘⇧3 that showed the map go to the Trash. Other screenshots are read once and left alone.
- **No Screen Recording permission needed:** macOS's screenshot tool does the capturing. If your screenshots save to the Desktop (the default), macOS asks once whether Dune Overlay may access your Desktop folder; allow it. Or save screenshots somewhere else: ⌘⇧5 › Options.
- **Clipboard screenshots work too:** ⌘⌃⇧3 or ⌘⌃⇧4. Note that ⌘⌃⇧3 only copies the main display. **Ctrl+Option+P** reads the clipboard on demand.
- The first read after logging in to your Mac can take up to 30 seconds while macOS loads its text recognition. After that it takes well under a second.
- It finds your sector, not your exact spot within it: the panel only gives the sector.
- If it gets something wrong, **Ctrl+Option+Shift+K** opens `last-capture.png` and `last-text.txt` (everything it read from the last screenshot).

### Settings

Settings are saved to `~/Library/Application Support/Dune Overlay/settings.json`. Everything is set from the overlay, except `volume` (0–1, default 0.5) for the sound effects, which you edit in that file.

## How it works

- **Electron app, written in plain JavaScript.** `main.js` runs the window, hotkeys, snapping and settings. `preload.js` gives the injected title bar a small IPC bridge to the app.
- **The title bar is injected into the map page,** outside `<body>`. Opacity is applied to `<body>` only, and the site's background is moved onto a layer inside `<body>`, so the map fades while the bar stays solid in a transparent window.
- **Custom dragging:** the bar reports pointer down/up, and the main process follows the cursor. This makes the live magnet possible, and it lets double-clicks reach the page, which a native drag region would swallow.
- **Fit map** (`page/fit.js`) isolates method.gg's map grid and scales it with a CSS transform. The layout is unchanged, so the map renders identically and stays interactive.
- **Sounds** are synthesized in `sound.html`, a hidden window, so they aren't cut off when the map page navigates or the app quits.
- **Auto-locate** (`locate.js`) picks up new screenshots (from the screenshot folder or the clipboard) and runs `native/ocr`, a small Swift program that uses macOS's Vision text recognition. `npm run package` compiles it and bundles it into the app.
- **Signing:** `build/make-signing-cert.sh` creates a local code-signing certificate once; `install-app` signs with it so macOS keeps recognising it as the same app across rebuilds. Without it the app is ad-hoc signed and any permissions have to be granted again after every install.
- **The icon** is drawn in code: `swift build/make-icon.swift build/icon.png`.

### Development

```bash
DUNE_OVERLAY_PROFILE=dev npm start
```

`DUNE_OVERLAY_PROFILE` gives a dev run its own settings folder and its own single-instance lock. That means it doesn't clash with the installed app or overwrite its settings.

## Limitations

- **The map doesn't follow your player live.** GeForce NOW gives no access to the game's memory or telemetry. Auto-locate reads your sector off a screenshot of the in-game map (⌘⇧3) when you take one.
- **The maps are only as current as their sources.** The Deep Desert changes with each weekly reset; reload after the reset (Ctrl+Option+R).
- **Fit map depends on method.gg's page structure,** so it may need updating if the site's layout changes.
- **macOS only.** The window-level tricks (panel above fullscreen apps, Dock behavior) are macOS-specific.

## Credits and disclaimer

The map data and content belong to [method.gg](https://www.method.gg) and [dune.gaming.tools](https://dune.gaming.tools). This app only displays their public pages in a window, for personal use. Please support those sites. method.gg detects the ad blocker; press Ctrl+Option+A to turn blocking off for them.

This is an unofficial fan project. It isn't affiliated with or endorsed by Funcom, NVIDIA, method.gg or dune.gaming.tools. *Dune: Awakening* and *GeForce NOW* are trademarks of their respective owners.

## License

[MIT](LICENSE) © 2026 Nick. The license covers this app's code only, not the map sites' content shown inside it.
