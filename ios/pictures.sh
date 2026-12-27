#!/bin/bash
# Photographs the app in a simulator for the App Store, with an invented journal.
#   ios/pictures.sh <simulator> <steps> <folder>
# <steps> is a file from scripts/store. ios/ForceQuit/PictureTests.swift follows it.
# TIME=10:15 sets another time than 9:41. With a date in it, the iPad shows the wrong weekday.
# ONLY=book,stats takes the parts that start like that. It empties the journal of
# the simulator's debug app, so don't run ios/force-quit.sh there at the same time.
set -euo pipefail
cd "$(dirname "$0")/.."
[[ $# == 3 ]] || { sed -n '2,7s/^# //p' "$0" >&2; exit 2; }
simulator=$1 steps=$2 folder=$3
work=$(mktemp -d) server= region=
clean() {
    [[ -z "$server" ]] || kill "$server" 2>/dev/null || true
    xcrun simctl status_bar "$simulator" clear 2>/dev/null || true
    [[ -z "$region" ]] || xcrun simctl spawn "$simulator" defaults write -g AppleLocale "$region" 2>/dev/null || true
    rm -rf "$work"
}
trap clean EXIT
export WORDS_HOME="$work/journal" # Without it, server.py would open your own journal.
mkdir -m 700 "$WORDS_HOME"
npm run build >/dev/null
port=$(python3 -c 'import socket; s = socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])')
python3 -B server.py --port "$port" >/dev/null 2>&1 & server=$!
for _ in {1..50}; do curl -s -o /dev/null "http://127.0.0.1:$port/" && break; sleep .2; done
python3 -B server.py --port "$port" --launch-url | DONE=1 python3 -B scripts/showcase/seed.py >/dev/null
kill "$server"; wait "$server" 2>/dev/null || true; server=
xcrun simctl bootstatus "$simulator" -b >/dev/null
# The iPad's status bar has a date, in the order of the simulator's region.
was=$(xcrun simctl spawn "$simulator" defaults read -g AppleLocale 2>/dev/null || true)
if [[ -n "$was" && "$was" != en_US ]]; then
    region=$was
    xcrun simctl spawn "$simulator" defaults write -g AppleLocale en_US
    xcrun simctl shutdown "$simulator"
    xcrun simctl bootstatus "$simulator" -b >/dev/null
fi
xcrun simctl status_bar "$simulator" override --time "${TIME:-9:41}" --batteryState discharging --batteryLevel 100 --wifiBars 3 --cellularMode active --cellularBars 4
export TEST_RUNNER_SEED="$WORDS_HOME" TEST_RUNNER_STEPS="$(cd "$(dirname "$steps")" && pwd)/$(basename "$steps")"
mkdir -p "$folder"; TEST_RUNNER_PICTURES="$(cd "$folder" && pwd)"; export TEST_RUNNER_PICTURES
[[ -z "${ONLY:-}" ]] || export TEST_RUNNER_ONLY="$ONLY"
[[ -z "${FOLLOW:-}" ]] || export TEST_RUNNER_FOLLOW="$FOLLOW"
# With iCloud built in, Settings has its switch. Nothing turns it on.
xcodebuild test -project ios/Wordhoard.xcodeproj -scheme "Force quit" -destination "platform=iOS Simulator,id=$simulator" \
    -derivedDataPath ios/build -jobs 4 -parallel-testing-enabled NO -only-testing:ForceQuit/PictureTests \
    APP_NAME=Wordhoard WORDHOARD_ICLOUD=Development
