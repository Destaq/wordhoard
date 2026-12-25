#!/bin/bash
# Makes every picture in the README. See README.md in this folder.
# make.sh [folder]              photograph the app, then make all pictures
# make.sh folder only [name …]  make them again from a folder of photographs
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"; root="$here/../.."
shots="${1:-$(mktemp -d)}"; mkdir -p "$shots"
if [[ "${2:-}" == only ]]; then exec node "$here/compose.mjs" "$shots" "${@:3}"; fi
port="${PORT:-7582}"
if lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null; then echo "Port $port is in use. Set PORT to a free one." >&2; exit 1; fi
cd "$root"
npm run build
server=
trap '[[ -z "$server" ]] || kill "$server" 2>/dev/null || true' EXIT
# Each round writes in an empty journal of its own, never in yours.
photograph() {
  WORDS_HOME="$(mktemp -d)/journal"; export WORDS_HOME
  mkdir -m 700 "$WORDS_HOME"
  python3 -B server.py --port "$port" >/dev/null 2>&1 & server=$!
  for _ in {1..50}; do curl -s -o /dev/null "http://127.0.0.1:$port/" && break; sleep .2; done
  python3 -B server.py --port "$port" --launch-url | python3 -B "$here/seed.py"
  python3 -B server.py --port "$port" --launch-url | node "$here/capture.mjs" "$@"
  kill "$server"; wait "$server" 2>/dev/null || true; server=
}
photograph stills "$shots"
photograph goal "$shots" day
photograph goal "$shots" night
node "$here/compose.mjs" "$shots"
echo "The photographs are in $shots"
