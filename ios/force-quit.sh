#!/bin/bash
# Kill the simulator's debug app while it is being typed in, and compare what is
# left with what was typed. ios/ForceQuit has the tests.
#   ios/force-quit.sh <simulator> [test name…]   names as in ForceQuitTests,
#   or LockTests/testLock for the lock and the reminders
# KILLS=20 sets the kills per test. PICTURES=<folder> keeps screenshots. SEED=<folder>
# starts from a journal with a manuscript called "The long shore", for
# testDuringASave. VOLUME=APFS or VOLUME=HFS+ puts the journal on a 48 MB disk
# image, which testNearlyFullDevice fills. A full APFS volume still takes writes
# of a few kilobytes. HFS+ takes none.
set -euo pipefail
cd "$(dirname "$0")/.."
[[ $# -gt 0 ]] || { sed -n '2,11s/^# //p' "$0" >&2; exit 2; }
simulator=$1
shift
only=()
for name in "$@"; do
    [[ "$name" == */* ]] || name="ForceQuitTests/$name"
    only+=("-only-testing:ForceQuit/$name")
done

work=$(mktemp -d)
clean() {
    if [[ -d "$work/volume" ]]; then hdiutil detach -quiet -force "$work/volume" || true; fi
    rm -rf "$work"
}
trap clean EXIT
export TEST_RUNNER_KILLS="${KILLS:-6}"
if [[ -n "${PICTURES:-}" ]]; then export TEST_RUNNER_PICTURES="$PICTURES"; fi
if [[ -n "${SEED:-}" ]]; then export TEST_RUNNER_SEED="$SEED"; fi
if [[ -n "${VOLUME:-}" ]]; then
    hdiutil create -quiet -size 48m -fs "$VOLUME" -volname "Wordhoard test" "$work/small.dmg"
    mkdir "$work/volume"
    hdiutil attach -quiet -nobrowse -owners on -mountpoint "$work/volume" "$work/small.dmg"
    chmod 700 "$work/volume"
    export TEST_RUNNER_VOLUME="$work/volume"
fi
xcodebuild test -project ios/Wordhoard.xcodeproj -scheme "Force quit" -destination "platform=iOS Simulator,id=$simulator" \
    -derivedDataPath ios/build -jobs 4 -parallel-testing-enabled NO ${only[@]+"${only[@]}"}
