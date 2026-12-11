#!/bin/zsh
# Launch the Deep Desert map overlay (installs Electron on first run).
cd "$(dirname "$0")"
[ -d node_modules/electron ] || npm install
npm start
