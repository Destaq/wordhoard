#!/bin/bash
# Xcode runs this script. "app" builds the web page and copies it into the app.
# "tests" copies the self-test and the example backups into the test bundle only.
# "widgets" makes the drawings and the ideas that the widgets show.
set -euo pipefail
cd "$(dirname "$0")/.."

fail() {
    echo "error: $1" >&2 # Xcode shows lines that start with "error:".
    exit 1
}
destination="${TARGET_BUILD_DIR:?}/${UNLOCALIZED_RESOURCES_FOLDER_PATH:?}"

if [[ "${1:-}" == tests ]]; then
    [[ -f desktop/build/SelfTest.js ]] || fail "desktop/build/SelfTest.js is missing. Build the Wordhoard app first."
    mkdir -p "$destination"
    shopt -s nullglob
    cp desktop/build/SelfTest.js ios/Tests/*.json "$destination/"
    exit 0
fi

# Xcode doesn't read the shell profile that sets up nvm.
export PATH="$HOME/.nvm/versions/node/v24.1.0/bin:$PATH"
if [[ "${1:-}" == widgets ]]; then
    command -v node >/dev/null || fail "node wasn't found. Install Node.js 24."
    made="${TARGET_TEMP_DIR:?}/made"
    node --disable-warning=ExperimentalWarning ios/widget-assets.mjs "$PWD" "$made" || fail "The pictures for the widgets couldn't be made."
    mkdir -p "$destination"
    rsync -a --delete "$made/art" "$made/ideas.json" "$destination/"
    exit 0
fi
command -v npm >/dev/null || fail "npm wasn't found. Install Node.js 24."
[[ -x node_modules/.bin/tsc ]] || fail "The web page can't be built. Run npm ci in $PWD first."
npm run build || fail "The web page didn't build. Run npm run build in $PWD to see why."

page=public/js/app.js
[[ -f "$page" ]] || fail "$page is missing after npm run build, so the app would open an empty page."
newer=$(find src -type f -newer "$page" | head -1)
[[ -z "$newer" ]] || fail "$page is older than $newer. Build again."

# The sounds are 54 MB and the first version plays none.
mkdir -p "$destination"
rsync -a --delete --delete-excluded --exclude .DS_Store --exclude /sounds public/ "$destination/public/"
