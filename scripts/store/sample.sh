#!/bin/bash
# Makes the backup with invented writing that App Review gets, as a zip. For the
# Mac app there is another one with the same journal as a folder as well.
#   scripts/store/sample.sh <folder>
set -euo pipefail
cd "$(dirname "$0")/../.."
[[ $# == 1 ]] || { sed -n '2,4s/^# //p' "$0" >&2; exit 2; }
mkdir -p "$1"; folder="$(cd "$1" && pwd)" port=${PORT:-7594} server=
work=$(mktemp -d)
clean() { [[ -z "$server" ]] || kill "$server" 2>/dev/null || true; rm -rf "$work"; }
trap clean EXIT
if lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null; then echo "Port $port is in use. Set PORT to a free one." >&2; exit 1; fi
export WORDS_HOME="$work/journal" # Without it, server.py would open your own journal.
mkdir -m 700 "$WORDS_HOME"
python3 -B server.py --port "$port" >/dev/null 2>&1 & server=$!
for _ in {1..50}; do curl -s -o /dev/null "http://127.0.0.1:$port/" && break; sleep .2; done
link=$(python3 -B server.py --port "$port" --launch-url)
DONE=1 python3 -B scripts/showcase/seed.py <<<"$link" >/dev/null
curl -sf -H "X-Wordhoard-Key: ${link##*key=}" "http://127.0.0.1:$port/api/backup" -o "$work/wordhoard-sample.json"
rm -f "$folder/wordhoard-sample.zip"
(cd "$work" && zip -q -X "$folder/wordhoard-sample.zip" wordhoard-sample.json)
kill "$server"; wait "$server" 2>/dev/null || true; server=
# What the downloaded app would have in Application Support.
mkdir -m 700 "$work/Wordhoard"
sqlite3 "$WORDS_HOME/journal.sqlite3" "VACUUM INTO '$work/Wordhoard/journal.sqlite3'"
chmod 600 "$work/Wordhoard/journal.sqlite3"
rm -f "$folder/wordhoard-sample-mac.zip"
(cd "$work" && zip -q -X -r "$folder/wordhoard-sample-mac.zip" wordhoard-sample.json Wordhoard)
ls -l "$folder"/wordhoard-sample*.zip
