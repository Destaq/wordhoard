#!/bin/bash
# Try sync with Apple's iCloud: Development environment, zones called Trial,
# invented writing. Nothing appears on the screen.
#   desktop/Trial/trial.sh [--build] [scenario ...]
# Without a name, all scenarios run. The zones they made are removed at the end.
#   desktop/Trial/trial.sh --proof <provisioning-profile> [--build] [scenario ...]
# The same code in Production, where a schema can't grow by itself. A program of
# its own that takes only zones called Trial-proof-…, only the scenarios that
# stay far from Apple's limits, and stops at the first fault. The profile is the
# one from production-profile.sh. Nothing is registered at Apple.
#   desktop/Trial/trial.sh --proof <provisioning-profile> --sandbox [--build] [scenario ...]
# The same with the entitlements of the App Store's Mac app, in Apple's sandbox.
# It has an ID and a container of its own, com.simonilincev.wordhoard.storeproof,
# and may use the one folder its invented journals are in.
set -euo pipefail
profile=
sandbox=false
if [[ "${1:-}" == --proof ]]; then
    [[ -f "${2:-}" ]] || { echo "--proof needs a provisioning profile." >&2; exit 2; }
    profile="$(cd "$(dirname "$2")" && pwd)/$(basename "$2")"
    shift 2
    if [[ "${1:-}" == --sandbox ]]; then sandbox=true; shift; fi
fi
cd "$(dirname "$0")/.."
export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"
# Spotlight leaves folders with this ending alone.
built="${TRIAL_BUILD:-$PWD/build/$([[ -n "$profile" ]] && echo proof || echo trial).noindex}"
app="$built/Build/Products/Release/WordhoardTrial.app"

binary="$app/Contents/MacOS/WordhoardTrial"
if [[ "${1:-}" == --build || ! -x "$binary" || -n "$(find Sources Tests/Sync*.swift Tests/FakeCloud.swift Trial -type f -newer "$binary" -not -path '*/xcuserdata/*' | head -1)" ]]; then
    [[ "${1:-}" == --build ]] && shift
    mkdir -p "$built"
    build=(xcodebuild -project Trial/Trial.xcodeproj -scheme WordhoardTrial -configuration Release -destination 'platform=macOS,arch=arm64'
        -derivedDataPath "$built" -jobs 4 -quiet COMPILER_INDEX_STORE_ENABLE=NO)
    if [[ -n "$profile" ]]; then
        entitlements=Wordhoard-Trial-Production.entitlements
        python3 -I check-profile.py "$profile" "$entitlements"
        rm -rf "$app"
        "${build[@]}" CODE_SIGNING_ALLOWED=NO SWIFT_ACTIVE_COMPILATION_CONDITIONS=TRIAL_PROOF build
        cp "$profile" "$app/Contents/embedded.provisionprofile"
        codesign --force --sign "Developer ID Application" --options runtime --timestamp=none --entitlements "$entitlements" "$app"
    else
        # Xcode makes the development profile, and registers this Mac for it, if that's missing.
        # It registers a device only for a destination, and a destination needs a scheme.
        "${build[@]}" -allowProvisioningUpdates -allowProvisioningDeviceRegistration build
    fi
fi
if $sandbox; then
    boxed="$built/sandbox/WordhoardTrial.app"
    export TRIAL_FOLDER="$built/journals"
    mkdir -p "$TRIAL_FOLDER"
    rm -rf "$built/sandbox"
    mkdir -p "$built/sandbox"
    cp -R "$app" "$boxed"
    plutil -replace CFBundleIdentifier -string com.simonilincev.wordhoard.storeproof "$boxed/Contents/Info.plist"
    rights="$built/sandbox/rights.plist"
    cp Store/Wordhoard-Store.entitlements "$rights"
    set_right() { /usr/libexec/PlistBuddy -c "Add :$1 $2 ${3:-}" "$rights"; }
    set_right com.apple.application-identifier string 74XZC9N7BV.com.simonilincev.wordhoard
    set_right com.apple.developer.team-identifier string 74XZC9N7BV
    set_right com.apple.security.temporary-exception.files.absolute-path.read-write array
    set_right com.apple.security.temporary-exception.files.absolute-path.read-write:0 string "$TRIAL_FOLDER/"
    codesign --force --sign "Developer ID Application" --options runtime --timestamp=none --entitlements "$rights" "$boxed"
    app="$boxed"
    binary="$app/Contents/MacOS/WordhoardTrial"
fi
codesign --verify --strict "$app"
if [[ "${1:-}" == --only-build ]]; then exit; fi
cd ..
[[ -n "$profile" ]] && export TRIAL_PROOF=1
TRIAL_PROGRAM="$binary" exec node --no-warnings tests/icloud-trial.ts "$@"
