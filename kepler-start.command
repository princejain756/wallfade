#!/bin/sh
# One-click start file written by Kepler. Double-click (macOS) or run: sh kepler-start.command
cd "$(dirname "$0")" || exit 1
PORT="${PORT:-5173}"
export PORT
HOST=127.0.0.1
export HOST
if ! command -v npm >/dev/null 2>&1; then
  echo "Node.js is needed to run this project. Install it, then run this file again." >&2
  exit 1
fi
if [ ! -d node_modules ]; then npm install || exit 1; fi
if [ "${KEPLER_NO_BROWSER:-0}" != "1" ]; then
  (sleep 5; if command -v open >/dev/null 2>&1; then open "http://127.0.0.1:$PORT/"; elif command -v xdg-open >/dev/null 2>&1; then xdg-open "http://127.0.0.1:$PORT/"; fi) &
fi
exec npm run dev -- --port "$PORT" --host 127.0.0.1 --strictPort
