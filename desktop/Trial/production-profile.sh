#!/bin/bash
# Get a Developer ID profile that allows iCloud's Production environment.
#   desktop/Trial/production-profile.sh           for desktop/build.sh --trial-production
#   desktop/Trial/production-profile.sh --real    for desktop/build.sh --icloud
# Xcode makes it at Apple, or uses the one that is there. The first belongs to the
# App ID com.simonilincev.wordhoard. The second belongs to local.wordhoard.desktop,
# the app people download, and the first run registers that App ID, with iCloud and
# the container. Nothing is saved in iCloud, sent to the notary service or shown
# on the screen.
set -euo pipefail
cd "$(dirname "$0")/.."
export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"
id=com.simonilincev.wordhoard name=trial-production entitlements=Wordhoard-Trial-Production.entitlements folder=production-profile
case "${1:-}" in
    '') ;;
    --real) id=local.wordhoard.desktop name=wordhoard entitlements=Wordhoard-iCloud.entitlements folder=wordhoard-profile ;;
    *) echo "Usage: desktop/Trial/production-profile.sh [--real]" >&2; exit 2 ;;
esac
# Spotlight leaves folders with this ending alone.
out="$PWD/build/$folder.noindex"
archive="$out/Account.xcarchive"
rm -rf "$archive" "$out/export"
mkdir -p "$out"

run() { "$@" >"$out/xcodebuild.log" 2>&1 || { grep -i 'error' "$out/xcodebuild.log" >&2; echo "See $out/xcodebuild.log" >&2; exit 1; }; }
run xcodebuild archive -project Trial/Trial.xcodeproj -scheme WordhoardAccount -configuration Release \
    -destination 'generic/platform=macOS' -archivePath "$archive" -derivedDataPath "$out/DerivedData" \
    -jobs 4 -allowProvisioningUpdates PRODUCT_BUNDLE_IDENTIFIER="$id" COMPILER_INDEX_STORE_ENABLE=NO
run xcodebuild -exportArchive -archivePath "$archive" -exportOptionsPlist Trial/ExportOptions.plist \
    -exportPath "$out/export" -allowProvisioningUpdates

app="$out/export/WordhoardAccount.app"
codesign --verify --strict "$app"
cp "$app/Contents/embedded.provisionprofile" "$out/$name.provisionprofile"
python3 -I check-profile.py "$out/$name.provisionprofile" "$entitlements"
# What Apple granted, to read before it is used.
security cms -D -i "$out/$name.provisionprofile" | plutil -extract Entitlements xml1 -o - -
echo "$out/$name.provisionprofile"
