#!/bin/bash
# Build Wordhoard for TestFlight, one step at a time.
#
#   ios/testflight.sh archive              build and sign from the committed files
#   ios/testflight.sh export               make the .ipa. Nothing leaves this Mac
#   ios/testflight.sh check                look inside the .ipa, its iCloud settings included
#   ios/testflight.sh validate             ask App Store Connect whether it would take the
#                                          build. Needs the app record
#   ios/testflight.sh upload "1.2 (5)"     send it to TestFlight. The version and build
#                                          number have to be typed, so it can't happen by accident
#
# Signs with the Apple ID in Xcode (Settings, Accounts), team 74XZC9N7BV, and
# lets Xcode register the App ID and make the profiles. App Store Connect takes
# each build number once: raise CURRENT_PROJECT_VERSION in the project first.
# ExportOptions.plist allows internal testers only. Such a build can't go to
# outside testers or to the App Store. For one that can, put STORE=1 in front of
# every step. It has a file of its own.
#
# TestFlight builds always use iCloud's Production environment. The zone below
# decides where the writing goes. "Writing" is for real journals. Up to build 2
# it was "Trial", for invented writing. An app that comes from the other zone
# asks before it connects.
set -euo pipefail
cd "$(dirname "$0")/.."
export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"

fail() { echo "$1" >&2; exit 1; }
setting() {
    local found
    found=$(sed -n "s/.*$1 = \(.*\);/\1/p" ios/Wordhoard.xcodeproj/project.pbxproj | sort -u)
    [[ -n "$found" && "$found" != *$'\n'* ]] || fail "The Xcode project should have one $1."
    echo "$found"
}
version=$(setting MARKETING_VERSION)
build=$(setting CURRENT_PROJECT_VERSION)
id=com.simonilincev.wordhoard
team=74XZC9N7BV
environment=Production
zone=Writing
container=iCloud.com.simonilincev.wordhoard
group=group.com.simonilincev.wordhoard # What the app shares with its widgets.
out="$PWD/ios/build/testflight.noindex" # Spotlight skips this folder.
name="Wordhoard-$version-$build${STORE:+-store}"
archive="$out/$name.xcarchive"
exported="$out/$name"
ipa="$exported/Wordhoard.ipa"
# What ends up in the app.
sources=(ios desktop/Sources desktop/tsconfig.json src public scripts package.json package-lock.json
         tsconfig.json tsconfig.build.json ':!ios/testflight.sh' ':!ios/Tests' ':!ios/ForceQuit' ':!ios/force-quit.sh')

unchanged() {
    [[ -z "$(git status --porcelain -- "${sources[@]}")" ]] || fail "Commit these first:
$(git status --short -- "${sources[@]}")"
}
# The build has to match the files in this folder.
current() {
    [[ -d "$archive" && -f "$archive.commit" ]] || fail "There is no archive of $version ($build). Run ios/testflight.sh archive."
    unchanged
    git diff --quiet "$(<"$archive.commit")" HEAD -- "${sources[@]}" ||
        fail "The app has changed since the archive of $version ($build) was made. Archive and export again."
    local info="$archive/Products/Applications/Wordhoard.app/Info.plist"
    [[ "$(plutil -extract WordhoardICloud raw -o - "$info") $(plutil -extract WordhoardICloudZone raw -o - "$info")" == "$environment $zone" ]] ||
        fail "The archive of $version ($build) was made for another place in iCloud. Archive and export again."
}
# Export the archive, with some of the options changed.
send() {
    local options="$out/options.plist" folder="$1"
    shift
    cp ios/ExportOptions.plist "$options"
    [[ -z "${STORE:-}" ]] || plutil -replace testFlightInternalTestingOnly -bool NO "$options"
    while [[ $# -gt 1 ]]; do plutil -replace "$1" -string "$2" "$options"; shift 2; done
    rm -rf "$folder"
    xcodebuild -exportArchive -archivePath "$archive" -exportOptionsPlist "$options" \
        -exportPath "$folder" -allowProvisioningUpdates
}

check() {
    [[ -f "$ipa" ]] || fail "There is no $ipa. Run ios/testflight.sh export."
    work=$(mktemp -d "$out/check.XXXXXX")
    trap 'rm -rf "$work"' EXIT
    ditto -x -k "$ipa" "$work"
    local app="$work/Payload/Wordhoard.app" bad=0 key want got
    ok() { echo "  ok   $1"; }
    no() { echo "  BAD  $1"; bad=1; }
    info() { plutil -extract "$1" raw -o - "$app/Info.plist" 2>/dev/null || echo none; }

    echo "$ipa, $(($(stat -f %z "$ipa") / 1000000)) MB"
    while read -r key want; do
        got=$(info "$key")
        if [[ "$got" == "$want" ]]; then ok "$key $got"; else no "$key is $got, not $want"; fi
    done <<LIST
CFBundleIdentifier $id
CFBundleDisplayName Wordhoard
CFBundleShortVersionString $version
CFBundleVersion $build
MinimumOSVersion $(setting IPHONEOS_DEPLOYMENT_TARGET)
ITSAppUsesNonExemptEncryption false
UIDeviceFamily.0 1
UIDeviceFamily.1 2
CFBundleSupportedPlatforms.0 iPhoneOS
WordhoardICloud $environment
WordhoardICloudZone $zone
LIST
    # The widgets are an app of their own inside this one, with the same numbers.
    local widgets="$app/PlugIns/WordhoardWidgets.appex"
    while read -r key want; do
        got=$(plutil -extract "$key" raw -o - "$widgets/Info.plist" 2>/dev/null || echo none)
        if [[ "$got" == "$want" ]]; then ok "widgets: $key $got"; else no "widgets: $key is $got, not $want"; fi
    done <<LIST
CFBundleIdentifier $id.widgets
CFBundleDisplayName Wordhoard
CFBundleShortVersionString $version
CFBundleVersion $build
MinimumOSVersion $(setting IPHONEOS_DEPLOYMENT_TARGET)
NSExtension.NSExtensionPointIdentifier com.apple.widgetkit-extension
WordhoardGroup $group
LIST
    [[ "$(info WordhoardGroup)" == "$group" ]] && ok "the app writes for them" || no "the app writes for the widgets in $(info WordhoardGroup)"
    got=$(find "$app/PlugIns" -mindepth 1 -maxdepth 1 ! -name WordhoardWidgets.appex -print)
    [[ -z "$got" ]] && ok "no other extension" || no "another extension: $got"
    [[ "$(info NSFaceIDUsageDescription)" != none ]] && ok "Face ID text" || no "no Face ID text"
    [[ "$(info NSPhotoLibraryAddUsageDescription)" != none ]] && ok "Photos text" || no "no Photos text"
    [[ "$(info CFBundleIcons.CFBundlePrimaryIcon.CFBundleIconName)" == AppIcon &&
       "$(info CFBundleIcons~ipad.CFBundlePrimaryIcon.CFBundleIconName)" == AppIcon &&
       -f "$app/Assets.car" ]] && ok "icons for iPhone and iPad" || no "an icon is missing"
    cmp -s ios/PrivacyInfo.xcprivacy "$app/PrivacyInfo.xcprivacy" || plutil -lint -s "$app/PrivacyInfo.xcprivacy" &&
        [[ "$(plutil -convert json -o - "$app/PrivacyInfo.xcprivacy")" == "$(plutil -convert json -o - ios/PrivacyInfo.xcprivacy)" ]] &&
        ok "privacy manifest" || no "the privacy manifest is missing or different"
    # Apple wants a reason for each of these. The upload doesn't always say so.
    for got in "$app/Wordhoard" "$widgets/WordhoardWidgets"; do nm -um "$got"; strings - "$got"; done >"$work/names" 2>/dev/null
    got=""
    while read -r category names; do
        grep -qE "(^|[ ])($names)( |$)" "$work/names" || continue
        grep -q "NSPrivacyAccessedAPICategory$category<" ios/PrivacyInfo.xcprivacy || got+=" $category"
    done <<'LIST'
ActiveKeyboards activeInputModes
UserDefaults standardUserDefaults|_OBJC_CLASS_\$_NSUserDefaults
SystemBootTime systemUptime|_mach_absolute_time
DiskSpace _f?statv?fs|volumeAvailableCapacity.*|systemFreeSize
FileTimestamp NSURLContentModificationDateKey|NSURLCreationDateKey|fileModificationDate|_f?stat
LIST
    [[ -z "$got" ]] && ok "a reason for each API that needs one" || no "the privacy manifest gives no reason for:$got"
    got=$(lipo -archs "$app/Wordhoard")
    [[ "$got" == arm64 && "$(lipo -archs "$widgets/WordhoardWidgets")" == arm64 ]] && ok "architecture $got" || no "architectures: $got"

    codesign --verify --strict "$app" 2>/dev/null && ok "signature" || no "the signature is broken"
    codesign -d --entitlements - --xml "$app" 2>/dev/null >"$work/entitlements.plist"
    got=$(plutil -convert json -o - "$work/entitlements.plist" | python3 -c '
import json, sys
team, app, environment, container, group = sys.argv[1:]
have = json.load(sys.stdin)
needed = {"application-identifier": f"{team}.{app}", "com.apple.developer.team-identifier": team,
          "com.apple.developer.icloud-container-environment": environment,
          "com.apple.developer.icloud-container-identifiers": [container],
          "com.apple.developer.icloud-services": ["CloudKit"],
          "com.apple.security.application-groups": [group]}
allowed = {**needed, "get-task-allow": False, "beta-reports-active": True, "keychain-access-groups": [f"{team}.{app}"]}
print("; ".join(f"{k} = {v}" for k, v in have.items() if k not in allowed or allowed[k] != v))
print("; ".join("no " + k for k in needed if k not in have))' "$team" "$id" "$environment" "$container" "$group" | sed '/^$/d')
    [[ -z "$got" ]] && ok "entitlements: the App ID, the team, TestFlight, the widgets, and CloudKit in $container ($environment). Nothing else" || no "entitlements: $got"
    plutil -p "$work/entitlements.plist" | sed 's/^/       /'
    codesign --verify --strict "$widgets" 2>/dev/null && ok "signature of the widgets" || no "the signature of the widgets is broken"
    # They reach that one folder. Not the journal, and not iCloud.
    got=$(codesign -d --entitlements - --xml "$widgets" 2>/dev/null | plutil -convert json -o - - | python3 -c '
import json, sys
team, app, group = sys.argv[1:]
have = json.load(sys.stdin)
needed = {"application-identifier": f"{team}.{app}", "com.apple.developer.team-identifier": team, "com.apple.security.application-groups": [group]}
allowed = {**needed, "get-task-allow": False, "beta-reports-active": True, "keychain-access-groups": [f"{team}.{app}"]}
print("; ".join([f"{k} = {v}" for k, v in have.items() if k not in allowed or allowed[k] != v] + ["no " + k for k in needed if k not in have]))' "$team" "$id.widgets" "$group")
    [[ -z "$got" ]] && ok "the widgets may read what they share with the app. Nothing else" || no "entitlements of the widgets: $got"

    # What Apple allows this app. No other container, and no push.
    security cms -D -i "$app/embedded.mobileprovision" >"$work/profile.plist" 2>/dev/null || true
    got=$(python3 -c '
import plistlib, sys
container, file = sys.argv[1:]
allowed = plistlib.load(open(file, "rb"))["Entitlements"]
print(", ".join(allowed.get("com.apple.developer.icloud-container-identifiers", [])), "push" if "aps-environment" in allowed else "")' "$container" "$work/profile.plist" 2>&1 | sed 's/ *$//')
    [[ "$got" == "$container" ]] && ok "the profile allows $got alone" || no "the profile allows: $got"

    # Not in the app: tests, sounds, source maps, folders of this Mac, and keys.
    got=$(cd "$app" && find . \( -iname '*test*' -o -name '*.map' -o -name '*.ts' -o -name '*.xctest' -o -name .DS_Store \
        -o -path '*/sounds*' -o -name '*backup.json' -o -name '*.swift' -o -name '*.sh' \) -print)
    [[ -z "$got" ]] && ok "no tests, sounds or sources" || no "these don't belong in it: $got"
    got=$(find "$app" -type f -exec grep -laE "/Users/|/private/(tmp|var/folders)|$(id -un)/" {} + || true)
    [[ -z "$got" ]] && ok "no folders of this Mac" || no "a path of this Mac is in: ${got//$work\/Payload\//}"
    got=$(find "$app" -type f ! -name CodeResources -exec grep -laE 'BEGIN [A-Z ]*PRIVATE KEY|ghp_[A-Za-z0-9]{20}|sk_live_' {} + || true)
    [[ -z "$got" ]] && ok "no keys" || no "something like a key is in: ${got//$work\/Payload\//}"
    [[ -f "$app/public/js/app.js" && -f "$app/public/index.html" ]] && ok "the page is in it" || no "the page is missing"
    [[ $bad == 0 ]] || fail "Don't upload this build."
}

case "${1:-}" in
    archive)
        unchanged
        # Files left by an older build would be copied into the app.
        rm -rf public/js "$archive" "$archive.commit" "$exported"
        mkdir -p "$out"
        # The binary and its symbols shouldn't name folders of this Mac.
        if ! xcodebuild archive -project ios/Wordhoard.xcodeproj -scheme Wordhoard -configuration Release \
            -destination generic/platform=iOS -archivePath "$archive" -derivedDataPath "$out/DerivedData" \
            -jobs 4 -allowProvisioningUpdates WORDHOARD_ICLOUD="$environment" WORDHOARD_ICLOUD_ZONE="$zone" \
            OTHER_SWIFT_FLAGS="\$(inherited) -file-prefix-map $PWD=/wordhoard" \
            >"$out/archive.log" 2>&1; then
            grep -E '(^|: )error:|ARCHIVE FAILED' "$out/archive.log" >&2 || true
            fail "The archive failed. See $out/archive.log"
        fi
        git rev-parse HEAD >"$archive.commit"
        echo "Archived $version ($build), iCloud $environment, zone $zone: $archive" ;;
    export)
        current
        send "$exported" >"$out/export.log" 2>&1 || { grep -i error "$out/export.log" >&2 || true; fail "The export failed. See $out/export.log"; }
        echo "Exported $ipa" ;;
    check) check ;;
    validate)
        current
        # Validation only takes "upload" here, but it sends nothing to TestFlight.
        send "$out/validate" method validation destination upload ;;
    upload)
        [[ "${2:-}" == "$version ($build)" ]] || fail "To send this build to TestFlight, run: ios/testflight.sh upload \"$version ($build)\""
        current
        check
        send "$out/upload" destination upload
        echo "Uploaded Wordhoard $version ($build). App Store Connect emails when it's ready, usually after 5 to 30 minutes." ;;
    *) sed -n '2,24s/^# \{0,1\}//p' "$0" >&2; exit 2 ;;
esac
