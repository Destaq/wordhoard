#!/bin/bash
# Runs ios/Tests and the tests with real fingers on another version of iOS, on a
# small and a large iPhone and an iPad. It makes its own simulators, never shows
# them, uses one at a time and deletes them afterward.
#   ios/older-ios.sh 18.5 <folder for logs and pictures>
# The simulator for that version must be installed: xcrun simctl runtime list
# DEVICES="iPhone-SE-3rd-generation" takes other ones. PARTS="tests typing" leaves
# out what isn't named, here the pages and the widgets. SEED is a folder with a
# journal that has The Glass Orchard in it. Without it, the novel is left out.
# Xcode 27 has no simulator below iOS 26, so use an older one for those. APP is
# then the app as a newer Xcode built it, for the tests with fingers.
# A new simulator may have no Czech dictionary yet. Two spelling tests are left
# out then.
# On iOS 18 and 26 a finger on a word sometimes only places the caret, if the
# keyboard was away. testSelectingWithAFinger fails then.
set -euo pipefail
cd "$(dirname "$0")/.."
[[ $# == 2 ]] || { sed -n '2,15s/^# //p' "$0" >&2; exit 2; }
runtime=com.apple.CoreSimulator.SimRuntime.iOS-${1//./-}
xcrun simctl list runtimes available | grep -q "$runtime\$" || { echo "iOS $1 isn't installed." >&2; exit 1; }
mkdir -p "$2"
folder=$(cd "$2" && pwd) device=
clean() { [[ -z "$device" ]] || { xcrun simctl shutdown "$device" 2>/dev/null || true; xcrun simctl delete "$device"; }; }
trap clean EXIT

# Each scheme has a folder of its own. The second one built in the same place
# would take the tests out of the app again.
xcodebuild build-for-testing -project ios/Wordhoard.xcodeproj -scheme Wordhoard -destination "generic/platform=iOS Simulator" \
    -derivedDataPath ios/build/older/tests -jobs 4 >"$folder/build-tests.log"
# With iCloud built in, Settings has its switch. The simulator has no account.
xcodebuild build-for-testing -project ios/Wordhoard.xcodeproj -scheme "Force quit" -destination "generic/platform=iOS Simulator" \
    -derivedDataPath ios/build/older/fingers -jobs 4 APP_NAME=Wordhoard WORDHOARD_ICLOUD=Development >"$folder/build-fingers.log"
products=ios/build/older/fingers/Build/Products/Debug-iphonesimulator
[[ -z "${APP:-}" ]] || { rm -rf "$products/Wordhoard.app"; cp -R "$APP" "$products/Wordhoard.app"; }

export TEST_RUNNER_KILLS="${KILLS:-2}"
[[ -z "${SEED:-}" ]] || export TEST_RUNNER_SEED="$SEED"
failed=0
run() { # name, derived data, scheme, what to run
    local name=$1 data=$2 scheme=$3 log="$folder/$1.log"
    shift 3
    [[ " ${PARTS:-tests typing pages widgets} " == *" ${name##*-} "* ]] || return 0
    export TEST_RUNNER_PICTURES="$folder/$name"
    xcodebuild test-without-building -project ios/Wordhoard.xcodeproj -scheme "$scheme" -destination "platform=iOS Simulator,id=$device" \
        -derivedDataPath "ios/build/older/$data" -parallel-testing-enabled NO -resultBundlePath "$folder/$name.xcresult" "$@" >"$log" 2>&1 || failed=1
    echo "$name: $(grep -c "^Test Case .* passed" "$log" || true) passed, $(grep -c "^Test Case .* skipped" "$log" || true) skipped, $(grep -c "^Test Case .* failed" "$log" || true) failed"
    grep -E "^Test Case .* failed|: error: " "$log" | cut -c1-300 || true
}
for type in ${DEVICES:-iPhone-SE-3rd-generation iPhone-16-Pro-Max iPad-mini-A17-Pro}; do
    device=$(xcrun simctl create "Wordhoard $1" "com.apple.CoreSimulator.SimDeviceType.$type" "$runtime")
    xcrun simctl bootstatus "$device" -b >/dev/null
    run "$type-tests" tests Wordhoard
    # The other tests that need SEED want another novel or a small disk.
    unset TEST_RUNNER_SEED
    run "$type-typing" fingers "Force quit" -only-testing:ForceQuit/ForceQuitTests -only-testing:ForceQuit/SpellingTests -only-testing:ForceQuit/LockTests
    [[ -z "${SEED:-}" ]] || export TEST_RUNNER_SEED="$SEED"
    run "$type-pages" fingers "Force quit" -only-testing:ForceQuit/OlderSystemTests -only-testing:ForceQuit/LayoutTests -only-testing:ForceQuit/MenuTests
    run "$type-widgets" fingers "Force quit" -only-testing:ForceQuit/WidgetScreenTests
    xcrun simctl shutdown "$device" || true
    xcrun simctl delete "$device"
    device=
done
exit "$failed"
