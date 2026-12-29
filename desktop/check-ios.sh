#!/bin/bash
# Compile the Swift shared with the iOS app against the iOS SDKs. Writes no
# files and needs no signing or simulator.
set -euo pipefail
cd "$(dirname "$0")"

# The iOS target in ios/Wordhoard.xcodeproj lists these files one by one.
shared=(Assets Backups BridgeRequest Clock Closeness CloudKitCloud DataFolder ExternalLinks Gzip HandoffFile Journal JournalValidation
        LockSession RecoveryFiles Reminders SQLite SchemeHandler
        SyncAncestry SyncApply SyncInbox SyncLibrary SyncLineCheck SyncLoop SyncParts
        SyncRecords SyncRoutes SyncRunner SyncStore SyncTables SyncTypes SyncWriter WebService)
mac_only=(About Dictation Downloads Loopback Menus NativeBridge PrivacyLock QuitRequest Quotes
          SelfTest Spelling Stdio Updates WebView main)

# Decide for every new file whether iOS needs it.
known=$(printf '%s\n' "${shared[@]}" "${mac_only[@]}" | LC_ALL=C sort)
found=$(for file in Sources/*.swift; do basename "$file" .swift; done | LC_ALL=C sort)
if [[ "$known" != "$found" ]]; then
    echo "Update the file lists in desktop/check-ios.sh (< listed, > in Sources):" >&2
    diff <(echo "$known") <(echo "$found") >&2 || true
    exit 1
fi

export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"
mkdir -p build/ModuleCache build/tmp
export TMPDIR="$PWD/build/tmp"
sources=()
for name in "${shared[@]}"; do sources+=("Sources/$name.swift"); done

check() {
    # Some Swift 6 concurrency errors appear only after type checking, so
    # continue to SIL instead of stopping at -typecheck.
    xcrun --sdk "$1" swiftc -swift-version 6 -warnings-as-errors -parse-as-library -module-name Wordhoard \
        -module-cache-path "$PWD/build/ModuleCache" -target "$2" -wmo -emit-sil "${sources[@]}" -o /dev/null
    echo "iOS sources compile for $2"
}
# The oldest system the app says it runs on, so newer interfaces fail here too.
oldest=$(sed -n 's/.*IPHONEOS_DEPLOYMENT_TARGET = \([0-9.]*\);.*/\1/p' ../ios/Wordhoard.xcodeproj/project.pbxproj | sort -u)
if [[ ! "$oldest" =~ ^[0-9]+\.[0-9]+$ ]]; then
    echo "The Xcode project should name one lowest iOS version, but has: ${oldest:-none}" >&2
    exit 1
fi
check iphoneos "arm64-apple-ios$oldest"
check iphonesimulator "arm64-apple-ios$oldest-simulator"
