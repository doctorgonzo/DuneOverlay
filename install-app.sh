#!/bin/zsh
# Copies the packaged app to ~/Applications and pins it to the Dock (once).
set -e
cd "$(dirname "$0")"

SRC="dist/Dune Overlay-darwin-arm64/Dune Overlay.app"
# Update the copy in /Applications if that's where it lives; otherwise install to ~/Applications.
if [ -d "/Applications/Dune Overlay.app" ]; then
  DEST="/Applications/Dune Overlay.app"
else
  DEST="$HOME/Applications/Dune Overlay.app"
fi

[ -d "$SRC" ] || { echo "Build it first: npm run package"; exit 1; }

# Quit a running copy so it can be replaced.
pkill -f "Dune Overlay.app/Contents/MacOS/Dune Overlay" 2>/dev/null && sleep 1 || true

mkdir -p "$(dirname "$DEST")"
rm -rf "$DEST"
cp -R "$SRC" "$DEST"

# Sign with the local certificate from build/make-signing-cert.sh if it exists: a stable identity
# means macOS keeps the Screen Recording permission (auto-locate) across rebuilds. Otherwise
# ad-hoc sign, which Apple Silicon needs to run the renamed bundle, but every build looks new to macOS.
IDENTITY="Dune Overlay Local Signing"
if security find-certificate -c "$IDENTITY" >/dev/null 2>&1; then
  codesign --force --deep --sign "$IDENTITY" "$DEST"
else
  echo "No \"$IDENTITY\" certificate (run build/make-signing-cert.sh): ad-hoc signing."
  codesign --force --deep --sign - "$DEST"
fi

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
