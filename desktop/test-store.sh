#!/bin/bash
# Test how the store app finds the journal, against invented folders. Opens no
# window and builds no app. Takes about a minute.
set -euo pipefail
cd "$(dirname "$0")"
export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"
export PATH="$DEVELOPER_DIR/Toolchains/XcodeDefault.xctoolchain/usr/bin:$DEVELOPER_DIR/usr/bin:$PATH"
export SDKROOT="$DEVELOPER_DIR/Platforms/MacOSX.platform/Developer/SDKs/MacOSX.sdk"
out="$PWD/build/store"
export TMPDIR="$out/tmp"
mkdir -p "$TMPDIR" build/ModuleCache
flags=(-swift-version 6 -warnings-as-errors -module-cache-path "$PWD/build/ModuleCache")

# The guard comes first. It keeps every test build out of the real journal.
swiftc "${flags[@]}" Store/OldJournal.swift Store/Tests/OldJournalTests.swift -o "$out/guard-tests"
"$out/guard-tests"

sources=(Store/Tests/JournalFinderTests.swift)
for source in Store/*.swift Sources/*.swift; do
    case "$source" in Store/Trial.swift|Store/StoreLaunch.swift|Sources/main.swift|Sources/Menus.swift|Sources/WebView.swift|\
        Sources/Updates.swift|Sources/Loopback.swift|Sources/Stdio.swift) continue ;; esac
    sources+=("$source")
done
swiftc "${flags[@]}" -D STORE -target "$(uname -m)-apple-macosx14.0" "${sources[@]}" -o "$out/finder-tests"
"$out/finder-tests"
