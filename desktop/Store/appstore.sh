#!/bin/bash
# Build the Mac app for the App Store, one step at a time.
#
#   desktop/Store/appstore.sh build              build it unsigned and look inside. Asks Apple nothing
#   desktop/Store/appstore.sh archive            build and sign from the committed files
#   desktop/Store/appstore.sh export             make the .pkg. Nothing leaves this Mac
#   desktop/Store/appstore.sh check              look inside the .pkg, its signature included
#   desktop/Store/appstore.sh validate           ask App Store Connect whether it would take the build
#   desktop/Store/appstore.sh upload "1.2 (2)"   send it. The version and build number have to be
#                                                typed, so it can't happen by accident
#
# Never open the app made here on a Mac with a journal that matters. It looks
# for the journal in the real place, as it must. build-store.sh makes the one
# to try.
#
# Signs with the Apple ID in Xcode (Settings, Accounts), team 74XZC9N7BV, and
# lets Xcode make the certificates and profiles. App Store Connect needs the
# platform macOS in the record of com.simonilincev.wordhoard first. It takes
# each build number once: raise CURRENT_PROJECT_VERSION in the project.
set -euo pipefail
cd "$(dirname "$0")/../.."
export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"

fail() { echo "$1" >&2; exit 1; }
project=desktop/WordhoardStore.xcodeproj
setting() {
    local found
    found=$(sed -n "s/.*$1 = \(.*\);/\1/p" "$project/project.pbxproj" | tr -d '"' | sort -u)
    [[ -n "$found" && "$found" != *$'\n'* ]] || fail "The Xcode project should have one $1."
    echo "$found"
}
version=$(setting MARKETING_VERSION)
build=$(setting CURRENT_PROJECT_VERSION)
name=$(setting PRODUCT_NAME)
id=com.simonilincev.wordhoard
team=74XZC9N7BV
out="$PWD/desktop/build/appstore.noindex" # Spotlight skips this folder.
label="Wordhoard-Mac-$version-$build"
archive="$out/$label.xcarchive"
exported="$out/$label"
package="$exported/Wordhoard.pkg" # Xcode takes the name of the scheme, not of the app.
# What ends up in the app.
sources=(desktop/Sources desktop/Store "$project" desktop/tsconfig.json desktop/SelfTest.ts ios/PrivacyInfo.xcprivacy src public scripts
         package.json package-lock.json tsconfig.json tsconfig.build.json
         ':!desktop/Store/Tests' ':!desktop/Store/Trial.swift' ':!desktop/Store/*.sh' ':!desktop/Store/README.md')

unchanged() {
    [[ -z "$(git status --porcelain -- "${sources[@]}")" ]] || fail "Commit these first:
$(git status --short -- "${sources[@]}")"
}
# The build has to match the files in this folder.
current() {
    [[ -d "$archive" && -f "$archive.commit" ]] || fail "There is no archive of $version ($build). Run desktop/Store/appstore.sh archive."
    unchanged
    git diff --quiet "$(<"$archive.commit")" HEAD -- "${sources[@]}" ||
        fail "The app has changed since the archive of $version ($build) was made. Archive and export again."
}
make_archive() { # <where> <xcodebuild options>
    local where="$1"
    shift
    rm -rf "$where"
    mkdir -p "$out"
    # The binary and its symbols shouldn't name folders of this Mac.
    if ! xcodebuild archive -project "$project" -scheme WordhoardStore -configuration Release -destination generic/platform=macOS \
        -archivePath "$where" -derivedDataPath "$out/DerivedData" -jobs 4 "$@" \
        OTHER_SWIFT_FLAGS="\$(inherited) -file-prefix-map $PWD=/wordhoard" >"$out/archive.log" 2>&1; then
        grep -E '(^|: )error:|ARCHIVE FAILED' "$out/archive.log" >&2 || true
        fail "The archive failed. See $out/archive.log"
    fi
}
# Export the archive, with some of the options changed.
send() {
    local options="$out/options.plist" folder="$1"
    shift
    cp desktop/Store/export.plist "$options"
    while [[ $# -gt 1 ]]; do plutil -replace "$1" -string "$2" "$options"; shift 2; done
    rm -rf "$folder"
    xcodebuild -exportArchive -archivePath "$archive" -exportOptionsPlist "$options" \
        -exportPath "$folder" -allowProvisioningUpdates
}

bad=0
ok() { echo "  ok   $1"; }
no() { echo "  BAD  $1"; bad=1; }
look_inside() { # <app>
    local app="$1" key want got contents="$1/Contents"
    info() { plutil -extract "$1" raw -o - "$contents/Info.plist" 2>/dev/null || echo none; }
    [[ "$(basename "$app")" == "$name.app" ]] && ok "named $name.app, apart from the download's Wordhoard.app" || no "named $(basename "$app")"
    while read -r key want; do
        got=$(info "$key")
        if [[ "$got" == "$want" ]]; then ok "$key $got"; else no "$key is $got, not $want"; fi
    done <<LIST
CFBundleIdentifier $id
CFBundleDisplayName $name
CFBundleShortVersionString $version
CFBundleVersion $build
LSMinimumSystemVersion $(setting MACOSX_DEPLOYMENT_TARGET)
LSApplicationCategoryType public.app-category.productivity
ITSAppUsesNonExemptEncryption false
CFBundleSupportedPlatforms.0 MacOSX
CFBundleIconFile AppIcon
LSUIElement none
NSAppTransportSecurity none
WordhoardSource none
WordhoardOldJournal none
WordhoardICloud Production
WordhoardICloudZone Writing
LIST
    for key in NSMicrophoneUsageDescription NSSpeechRecognitionUsageDescription NSLocalNetworkUsageDescription NSHumanReadableCopyright; do
        [[ "$(info "$key")" != none ]] && ok "$key" || no "no $key"
    done
    # Xcode keeps the larger ones out of AppIcon.icns.
    got=$(xcrun assetutil --info "$contents/Resources/Assets.car" | python3 -I -c '
import json, sys
print(*sorted({i["PixelWidth"] for i in json.load(sys.stdin) if i.get("AssetType") == "Icon Image" and i["Name"] == "AppIcon"}))')
    [[ "$got" == "16 32 64 128 256 512 1024" && -f "$contents/Resources/AppIcon.icns" ]] && ok "icon in $got pixels" || no "icon sizes: $got"
    cmp -s ios/PrivacyInfo.xcprivacy "$contents/Resources/PrivacyInfo.xcprivacy" ||
        [[ "$(plutil -convert json -o - "$contents/Resources/PrivacyInfo.xcprivacy")" == "$(plutil -convert json -o - ios/PrivacyInfo.xcprivacy)" ]] &&
        ok "privacy manifest" || no "the privacy manifest is missing or different"
    got=$(lipo -archs "$contents/MacOS/Wordhoard")
    [[ "$got" == *arm64* && "$got" == *x86_64* ]] && ok "architectures $got" || no "architectures: $got"

    # Sync, and what stays out: the updater, the local port, the modes for tests.
    otool -L "$contents/MacOS/Wordhoard" | grep -q '/CloudKit\.framework' && ok "linked with CloudKit" || no "not linked with CloudKit"
    strings - "$contents/MacOS/Wordhoard" >"$work/strings"
    # By the names of their types, since Swift hides short texts from strings.
    got=$(grep -m5 -E '^(Updater|UpdatePackage|Loopback|FakeCloud)$|github|hdiutil|/bin/sh' "$work/strings" || true)
    for key in JournalFinder SyncRunner CloudKitCloud DownloadedApp; do grep -qx $key "$work/strings" || got="$got, but no $key"; done
    # Trial is also the name of a zone in iCloud, which every app knows. The type
    # has its name in the section with the other types, for each processor.
    for key in $(lipo -archs "$contents/MacOS/Wordhoard"); do
        lipo "$contents/MacOS/Wordhoard" -thin "$key" -output "$work/thin"
        segedit "$work/thin" -extract __TEXT __const "$work/const"
        tr '\0' '\n' <"$work/const" | LC_ALL=C sed -nE 's/^(.*[^A-Za-z0-9_])?([A-Za-z0-9_]+)$/\2/p' >"$work/types"
        grep -qx JournalFinder "$work/types" || got="$got, but no types for $key"
        ! grep -qx Trial "$work/types" || got="$got Trial for $key"
    done
    [[ -z "$got" ]] && ok "sync, and no updater, port or test mode" || no "this doesn't belong in it: $got"
    got=$(cd "$app" && find . \( -iname '*test*' ! -name SelfTest.js -o -name '*.map' -o -name '*.ts' -o -name '*.xctest' -o -name .DS_Store \
        -o -name '*backup.json' -o -name '*.swift' -o -name '*.sh' -o -name '*.md' \) ! -path '*/public/licenses/*' -print)
    [[ -z "$got" ]] && ok "no tests or sources" || no "these don't belong in it: $got"
    echo "       $(cd "$contents" && echo * MacOS/* Resources/*)"
    got=$(find "$app" -type f -exec grep -laE "/Users/|/private/(tmp|var/folders)|$(id -un)/" {} + || true)
    [[ -z "$got" ]] && ok "no folders of this Mac" || no "a path of this Mac is in: ${got//$app\//}"
    got=$(find "$app" -type f ! -name CodeResources -exec grep -laE 'BEGIN [A-Z ]*PRIVATE KEY|ghp_[A-Za-z0-9]{20}|sk_live_' {} + || true)
    [[ -z "$got" ]] && ok "no keys" || no "something like a key is in: ${got//$app\//}"
    [[ -z "$(find "$app" -xattrname com.apple.quarantine -print)" ]] && ok "no file marked as downloaded" || no "files marked as downloaded"
    [[ -f "$contents/Resources/public/js/app.js" && -f "$contents/Resources/public/index.html" && -f "$contents/Resources/SelfTest.js" &&
       -f "$contents/Resources/public/sounds/rain-1.mp3" ]] && ok "the page, its launch check and the sounds are in it" || no "part of the page is missing"
}
look_at_signature() { # <app>
    local app="$1" got
    codesign --verify --strict --deep "$app" 2>/dev/null && ok "signature" || no "the signature is broken"
    codesign -dvv "$app" 2>&1 | grep -E '^(Authority|TeamIdentifier|flags)' | sed 's/^/       /'
    codesign -d --entitlements - --xml "$app" 2>/dev/null >"$work/entitlements.plist"
    got=$(python3 -I -c '
import plistlib, sys
team, app, have, asked = sys.argv[1:]
have, asked = (plistlib.load(open(name, "rb")) for name in (have, asked))
allowed = {**asked, "com.apple.application-identifier": f"{team}.{app}", "com.apple.developer.team-identifier": team}
print("; ".join(f"{k} = {v}" for k, v in have.items() if allowed.get(k) != v))
print("; ".join("no " + k for k in allowed if k not in have))' "$team" "$id" "$work/entitlements.plist" desktop/Store/Wordhoard-Store.entitlements | sed '/^$/d')
    [[ -z "$got" ]] && ok "entitlements: the App ID, the team and Wordhoard-Store.entitlements. Nothing else" || no "entitlements: $got"
    [[ -f "$app/Contents/embedded.provisionprofile" ]] && ok "provisioning profile" || no "no provisioning profile"
}
work_folder() {
    mkdir -p "$out"
    work=$(mktemp -d "$out/check.XXXXXX")
    trap 'rm -rf "$work"' EXIT
}
check() {
    [[ -f "$package" ]] || fail "There is no $package. Run desktop/Store/appstore.sh export."
    work_folder
    echo "$package, $(($(stat -f %z "$package") / 1000000)) MB"
    pkgutil --check-signature "$package" | sed -n '1,8p' | sed 's/^/       /'
    pkgutil --check-signature "$package" | grep -q 'Mac Developer Installer' && ok "signed for the App Store" || no "the package isn't signed for the App Store"
    pkgutil --expand-full "$package" "$work/package"
    local app
    app=$(find "$work/package" -name "*.app" -maxdepth 4 -print -quit)
    [[ -n "$app" ]] || fail "There is no app in the package."
    look_inside "$app"
    look_at_signature "$app"
    [[ $bad == 0 ]] || fail "Don't upload this build."
}

case "${1:-}" in
    build)
        make_archive "$out/Unsigned.xcarchive" CODE_SIGNING_ALLOWED=NO
        work_folder
        look_inside "$out/Unsigned.xcarchive/Products/Applications/$name.app"
        [[ $bad == 0 ]] || fail "Something is wrong with this build."
        echo "Built without a signature: $out/Unsigned.xcarchive" ;;
    archive)
        unchanged
        rm -rf public/js "$archive.commit" "$exported"
        make_archive "$archive" -allowProvisioningUpdates
        git rev-parse HEAD >"$archive.commit"
        echo "Archived $version ($build): $archive" ;;
    export)
        current
        send "$exported" >"$out/export.log" 2>&1 || { grep -i error "$out/export.log" >&2 || true; fail "The export failed. See $out/export.log"; }
        echo "Exported $package" ;;
    check) check ;;
    validate)
        current
        # Validation only takes "upload" here, but it adds no build to the app's record.
        send "$out/validate" method validation destination upload ;;
    upload)
        [[ "${2:-}" == "$version ($build)" ]] || fail "To send this build to App Store Connect, run: desktop/Store/appstore.sh upload \"$version ($build)\""
        current
        check
        send "$out/upload" destination upload
        echo "Uploaded Wordhoard $version ($build) for the Mac. App Store Connect emails when it's ready, usually after 5 to 30 minutes." ;;
    *) sed -n '2,21s/^# \{0,1\}//p' "$0" >&2; exit 2 ;;
esac
