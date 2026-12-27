#!/bin/bash
# Build the App Store's Mac app as a test. It has a name and bundle ID of its
# own, and looks for an existing journal only in the folder given here. The app
# for the store itself comes from Store/appstore.sh. Never start that one on a
# Mac with a journal that matters: it looks in the real place.
set -euo pipefail
cd "$(dirname "$0")"

usage() {
    echo "Usage: desktop/build-store.sh --old-journal <invented folder> [--sign <identity>|unsigned] [--trial] [--version <number>]" >&2
    exit 2
}
old=
identity=-
trial=false
version=1.0
while [[ $# -gt 0 ]]; do
    case "$1" in
        --trial) trial=true ;;
        --old-journal|--sign|--version)
            [[ $# -gt 1 && -n "$2" && "$2" != -* ]] || usage
            case "$1" in --old-journal) old="$2" ;; --sign) identity="$2" ;; --version) version="$2" ;; esac
            shift ;;
        *) usage ;;
    esac
    shift
done
[[ -n "$old" ]] || usage
[[ "$identity" != unsigned ]] || identity=-

export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"
export PATH="$DEVELOPER_DIR/Toolchains/XcodeDefault.xctoolchain/usr/bin:$DEVELOPER_DIR/usr/bin:$PATH"
export SDKROOT="$DEVELOPER_DIR/Platforms/MacOSX.platform/Developer/SDKs/MacOSX.sdk"
out="$PWD/build/store"
export TMPDIR="$out/tmp"
mkdir -p "$TMPDIR" build/ModuleCache
flags=(-swift-version 6 -warnings-as-errors -module-cache-path "$PWD/build/ModuleCache")

# The guard comes first. Without it nothing is built.
swiftc "${flags[@]}" Store/OldJournal.swift Store/Tests/OldJournalTests.swift -o "$out/guard-tests"
"$out/guard-tests"

(cd .. && npm run build)
# Spotlight skips folders with this ending. Otherwise a search for Wordhoard
# offers the test app beside the real one.
app="$out/app.noindex/Wordhoard Sandbox Test.app"
contents="$app/Contents"
resources="$contents/Resources"
rm -rf "$app"
mkdir -p "$contents/MacOS" "$resources"
cp Store/Info.plist "$contents/"
plutil -insert WordhoardOldJournal -string "$old" "$contents/Info.plist"
set_info() { plutil -replace "$1" -string "$2" "$contents/Info.plist"; }
set_info CFBundleExecutable WordhoardSandboxTest
set_info CFBundleIdentifier com.simonilincev.wordhoard.sandboxtest
set_info CFBundleName "Wordhoard Sandbox Test"
set_info CFBundleDisplayName "Wordhoard Sandbox Test"
set_info CFBundleShortVersionString "$version"
set_info CFBundleVersion "$version"
set_info CFBundleIconFile Wordhoard.icns
set_info LSMinimumSystemVersion 14.0
# Only the app for the store may reach iCloud.
set_info WordhoardICloud off
set_info WordhoardICloudZone Trial
cp build/SelfTest.js ../ios/PrivacyInfo.xcprivacy "$resources/"
rsync -a --exclude .DS_Store ../public/ "$resources/public/"

icons="$out/Wordhoard.iconset"
mkdir -p "$icons"
for size in 16 32 128 256 512; do
    sips -z "$size" "$size" icon-1024.png --out "$icons/icon_${size}x${size}.png" >/dev/null
    sips -z "$((size*2))" "$((size*2))" icon-1024.png --out "$icons/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil -c icns -o "$resources/Wordhoard.icns" "$icons"

# The App Store updates this app, WebKit reads the page straight from it, and
# the command-line modes would open any folder.
sources=()
for source in Store/*.swift Sources/*.swift; do
    case "$source" in Store/Trial.swift|Sources/Updates.swift|Sources/Loopback.swift|Sources/Stdio.swift) continue ;; esac
    sources+=("$source")
done
flags+=(-D STORE)
if $trial; then
    # Without a Dock icon, so a test never shows up on screen.
    plutil -insert LSUIElement -bool true "$contents/Info.plist"
    flags+=(-D SANDBOX_TRIAL)
    # A folder stands in for iCloud, and an app without anything in it for the
    # download. Neither is in the app for the store.
    sources+=(Store/Trial.swift Tests/FakeCloud.swift)
    # The sandbox lets the app read others only in /Applications. The folder
    # Applications here stands in for that one, and Elsewhere for all others.
    rm -rf "$out/app.noindex/Pretend Download"*.app
    for pretend in "Applications/Pretend Download" "Applications/Pretend Download without sync" "Elsewhere/Pretend Download without sync"; do
        other="$out/app.noindex/$pretend.app/Contents"
        pretend="${pretend#*/}"
        rm -rf "$other"
        mkdir -p "$other/MacOS"
        [[ -x "$out/pretend" ]] || swiftc "${flags[@]}" Store/Tests/PretendDownload.swift -o "$out/pretend"
        cp "$out/pretend" "$other/MacOS/Pretend"
        cp Store/Info.plist "$other/"
        for pair in CFBundleExecutable=Pretend CFBundleIdentifier=local.wordhoard.desktop.pretend "CFBundleName=$pretend" "CFBundleDisplayName=$pretend" \
            CFBundleShortVersionString=1.1.0 CFBundleVersion=1 LSMinimumSystemVersion=14.0 WordhoardICloud=Production WordhoardICloudZone=Writing; do
            plutil -replace "${pair%%=*}" -string "${pair#*=}" "$other/Info.plist"
        done
        plutil -insert LSUIElement -bool true "$other/Info.plist"
        # 1.0.9 says nothing about iCloud.
        [[ "$pretend" != *without* ]] || for key in WordhoardICloud WordhoardICloudZone; do plutil -remove "$key" "$other/Info.plist"; done
        codesign --force --sign "$identity" "${other%/Contents}"
    done
fi
swiftc "${flags[@]}" -target "$(uname -m)-apple-macosx14.0" -O -framework AppKit -framework WebKit "${sources[@]}" -o "$contents/MacOS/WordhoardSandboxTest"

xattr -cr "$app"
rights="$out/rights.entitlements"
cp Store/Wordhoard-Store-Test.entitlements "$rights"
if $trial; then
    /usr/libexec/PlistBuddy -c "Add :com.apple.security.temporary-exception.files.absolute-path.read-only array" \
        -c "Add :com.apple.security.temporary-exception.files.absolute-path.read-only:0 string $out/app.noindex/Applications/" "$rights"
fi
codesign --force --sign "$identity" --options runtime --entitlements "$rights" "$app"
codesign --verify --strict "$app"
echo "Built $app"
