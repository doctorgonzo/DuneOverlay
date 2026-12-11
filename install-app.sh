#!/bin/zsh
# Copies the packaged app to ~/Applications and pins it to the Dock (once).
set -e
cd "$(dirname "$0")"

SRC="dist/Dune Overlay-darwin-arm64/Dune Overlay.app"
DEST="$HOME/Applications/Dune Overlay.app"

[ -d "$SRC" ] || { echo "Build it first: npm run package"; exit 1; }

# Quit a running copy so it can be replaced.
pkill -f "Dune Overlay.app/Contents/MacOS/Dune Overlay" 2>/dev/null && sleep 1 || true

mkdir -p "$HOME/Applications"
rm -rf "$DEST"
cp -R "$SRC" "$DEST"

# Ad-hoc sign so Apple Silicon will run the renamed bundle.
codesign --force --deep --sign - "$DEST"

# Pin to the Dock unless it is already there.
if defaults read com.apple.dock persistent-apps 2>/dev/null | grep -q "Dune%20Overlay.app"; then
  echo "Already in the Dock."
else
  defaults write com.apple.dock persistent-apps -array-add \
    "<dict><key>tile-data</key><dict><key>file-data</key><dict><key>_CFURLString</key><string>file://${DEST// /%20}/</string><key>_CFURLStringType</key><integer>15</integer></dict></dict></dict>"
  killall Dock
  echo "Added to the Dock."
fi

echo "Installed: $DEST"
