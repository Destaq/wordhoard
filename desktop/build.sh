#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"

usage() {
    echo "Usage: desktop/build.sh [--test] [--universal] [--sign <identity>] [--notarize <keychain-profile>] [--icloud <provisioning-profile> | --trial <provisioning-profile> | --trial-production <provisioning-profile>]" >&2
    exit 2
}

test_build=false
universal=false
identity=
profile=
icloud=
trial=
while [[ $# -gt 0 ]]; do
    case "$1" in
        --test) test_build=true ;;
        --universal) universal=true ;;
        --sign|--notarize|--icloud|--trial|--trial-production)
            [[ $# -gt 1 && -n "$2" && "$2" != -* ]] || usage
            case "$1" in
                --sign) identity="$2" ;;
                --notarize) profile="$2" ;;
                --icloud) icloud="$2" trial= ;;
                --trial) icloud="$2" trial=Development ;;
                --trial-production) icloud="$2" trial=Production ;;
            esac
            shift ;;
        *) usage ;;
    esac
    shift
done

# iCloud is left out of every build that doesn't ask for it. macOS won't open an
# app that claims it without a profile from Apple, so check that first.
entitlements=Wordhoard.entitlements
if [[ -n "$icloud" ]]; then
    entitlements=Wordhoard-iCloud.entitlements
    if [[ -z "$identity" ]]; then
        echo "--icloud, --trial and --trial-production need --sign." >&2
        usage
    fi
    if [[ -n "$trial" ]]; then
        entitlements=Wordhoard-Trial.entitlements
        [[ $trial == Production ]] && entitlements=Wordhoard-Trial-Production.entitlements
        if [[ -n "$profile" ]]; then
            echo "A trial app stays on this Mac, so it can't be notarized." >&2
            usage
        fi
    fi
    python3 -I check-profile.py "$icloud" "$entitlements"
fi

export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"
export PATH="$DEVELOPER_DIR/Toolchains/XcodeDefault.xctoolchain/usr/bin:$DEVELOPER_DIR/usr/bin:$PATH"
export SDKROOT="$DEVELOPER_DIR/Platforms/MacOSX.platform/Developer/SDKs/MacOSX.sdk"
export TMPDIR="$PWD/build/tmp"
mkdir -p "$TMPDIR" build/ModuleCache

# Spotlight skips .noindex folders, so it never offers a build that would open
# the real journal. The link keeps the shorter path working.
app=build/app.noindex/Wordhoard.app
link=build/Wordhoard.app
# For sync with invented writing. DataFolder.swift gives each environment a
# journal of its own, with the same name as the app.
if [[ -n "$trial" ]]; then
    name="Wordhoard Trial"
    [[ $trial == Development ]] && name="Wordhoard Trial Dev"
    app="build/trial-app.noindex/$name.app" link="build/$name.app"
fi
contents="$app/Contents"
resources="$contents/Resources"
executable="$contents/MacOS/Wordhoard"
notarize() {
    # Exclude local ad-hoc builds before anything is submitted to Apple.
    codesign --verify --strict -R='anchor apple generic' "$app"
    archive="$TMPDIR/Wordhoard.zip"
    rm -f "$archive"
    ditto -c -k --keepParent "$app" "$archive"
    xcrun notarytool submit "$archive" --keychain-profile "$profile" --wait
    xcrun stapler staple "$app"
    xcrun stapler validate "$app"
    rm "$archive"

    # Staple the image as well, so both it and the installed app open offline.
    image="$TMPDIR/Wordhoard.dmg"
    disk_image "$image"
    codesign --force --timestamp --sign "$(codesign -dvv "$app" 2>&1 | sed -n 's/^Authority=//p' | head -1)" "$image"
    xcrun notarytool submit "$image" --keychain-profile "$profile" --wait
    xcrun stapler staple "$image"
    xcrun stapler validate "$image"
    mv "$image" build/Wordhoard.dmg
    # The app's updater fetches the second file, so GitHub counts updates
    # apart from new downloads.
    cp build/Wordhoard.dmg build/Wordhoard-update.dmg
    cmp build/Wordhoard.dmg build/Wordhoard-update.dmg
    echo "Ready to upload Wordhoard.dmg and Wordhoard-update.dmg from $PWD/build"
}

# dmg/DS_Store holds the window size, icon positions and background. It
# refers to the volume by name, so keep "Wordhoard".
disk_image() {
    local folder="$TMPDIR/dmg.noindex"
    rm -rf "$folder" "$1"
    mkdir -p "$folder"
    ditto "$app" "$folder/Wordhoard.app"
    ln -s /Applications "$folder/Applications"
    cp dmg/background.tiff "$folder/.background.tiff"
    cp dmg/DS_Store "$folder/.DS_Store"
    hdiutil create -quiet -volname Wordhoard -srcfolder "$folder" -fs HFS+ -format UDZO "$1"
    rm -rf "$folder"
}

# Allow a separate submission after testing an existing Developer ID build.
if [[ -n "$profile" && -z "$identity" ]]; then
    if $universal || $test_build; then
        echo "To rebuild and notarize together, include --sign." >&2
        usage
    fi
    notarize
    exit 0
fi

if ! (cd .. && npm run build); then
    echo "Wordhoard's TypeScript build failed. Check Node.js 24, npm and the installed dependencies." >&2
    exit 1
fi

rm -rf "$app" "$link"
mkdir -p "$contents/MacOS" "$resources"
ln -s "${app#build/}" "$link"
cp Info.plist "$contents/"
# Development builds can pick up web edits on reload. Distributed builds
# always use signed resources and don't disclose the build machine's path.
if [[ -z "$identity" ]]; then
    plutil -insert WordhoardSource -string "$(cd .. && pwd)" "$contents/Info.plist"
fi
if [[ -n "$icloud" ]]; then
    environment=Production zone=Writing
    if [[ -n "$trial" ]]; then
        environment=$trial zone=Trial
        plutil -replace CFBundleIdentifier -string com.simonilincev.wordhoard "$contents/Info.plist"
        plutil -replace CFBundleName -string "$name" "$contents/Info.plist"
    fi
    plutil -insert WordhoardICloud -string "$environment" "$contents/Info.plist"
    plutil -insert WordhoardICloudZone -string "$zone" "$contents/Info.plist"
    cp "$icloud" "$contents/embedded.provisionprofile"
fi
cp README.md build/SelfTest.js "$resources/"
cp -R ../public "$resources/"

if [[ -f icon-1024.png ]]; then
    icons=build/Wordhoard.iconset
    mkdir -p "$icons"
    for size in 16 32 128 256 512; do
        file="$icons/icon_${size}x${size}"
        sips -z "$size" "$size" icon-1024.png --out "$file.png" >/dev/null
        sips -z "$((size*2))" "$((size*2))" icon-1024.png --out "$file@2x.png" >/dev/null
    done
    icon="$resources/Wordhoard.icns"
    if ! iconutil -c icns -o "$icon" "$icons" 2>build/iconutil.log; then
        # Some sandboxes prevent iconutil from encoding even its own iconsets.
        echo "Packaging icon PNGs directly (see build/iconutil.log)"
        swift -module-cache-path "$PWD/build/ModuleCache" PackIcon.swift "$icons" "$icon"
    fi
    plutil -insert CFBundleIconFile -string Wordhoard.icns "$contents/Info.plist"
fi

flags=(-swift-version 6 -warnings-as-errors -module-cache-path "$PWD/build/ModuleCache")
compile_app() {
    swiftc "${flags[@]}" -target "$1-apple-macosx14.0" -O -framework AppKit -framework WebKit Sources/*.swift -o "$2"
}
if $universal; then
    compile_app arm64 build/Wordhoard-arm64
    compile_app x86_64 build/Wordhoard-x86_64
    lipo -create build/Wordhoard-arm64 build/Wordhoard-x86_64 -output "$executable"
else
    compile_app "$(uname -m)" "$executable"
fi

if [[ -n "$identity" ]]; then
    codesign --force --sign "$identity" --options runtime --entitlements "$entitlements" --timestamp "$app"
else
    codesign --force --sign - "$app"
fi
codesign --verify --strict "$app"
if [[ -n "$icloud" ]]; then
    # macOS ends an app at once if the profile doesn't fit its signature.
    # Nothing appears on the screen, and the journal is an empty folder.
    empty=$(mktemp -d "$TMPDIR/journal.XXXXXX")
    if [[ "$(echo '{"method":"GET","path":"/api/health"}' | "$executable" --serve-stdio "$empty")" != '{"status":200,'* ]]; then
        echo "macOS doesn't let this app run. Was it signed with a certificate that the profile names?" >&2
        exit 1
    fi
    rm -rf "$empty"
fi
echo "Built $PWD/$app"

if $test_build; then
    test_sources=()
    for source in Sources/*.swift; do
        case "$source" in
            Sources/main.swift|Sources/Menus.swift|Sources/WebView.swift|Sources/SelfTest.swift) continue ;;
        esac
        test_sources+=("$source")
    done
    swiftc "${flags[@]}" -target "$(uname -m)-apple-macosx14.0" "${test_sources[@]}" Tests/*.swift -o build/tests
    build/tests
fi

if [[ -n "$profile" ]]; then
    notarize
fi
