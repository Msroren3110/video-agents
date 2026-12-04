#!/bin/bash
# Double-click to start the studio on a Mac. Close this window (or press Ctrl+C) to stop it.
cd "$(dirname "$0")"
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is not installed - opening the download page (install the LTS version, then double-click again)."
  open "https://nodejs.org"
  read -n 1 -s -r -p "Press any key to close..."
  exit 1
fi
command -v ffmpeg >/dev/null 2>&1 || echo "Note: ffmpeg is not installed (needed for joining clips, songs, music and subtitles): brew install ffmpeg"
echo "Starting the studio... (keep this window open while you work)"
(sleep 2 && open "http://localhost:${PORT:-3000}") &
node server.js
