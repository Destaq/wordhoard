#!/bin/bash
# Xcode runs this script. It builds the web page and copies it into the app,
# with the page that tries out WebKit at each launch.
set -euo pipefail
cd "$(dirname "$0")/../.."

fail() {
    echo "error: $1" >&2 # Xcode shows lines that start with "error:".
    exit 1
}
destination="${TARGET_BUILD_DIR:?}/${UNLOCALIZED_RESOURCES_FOLDER_PATH:?}"

# Xcode doesn't read the shell profile that sets up nvm.
export PATH="$HOME/.nvm/versions/node/v24.1.0/bin:$PATH"
command -v npm >/dev/null || fail "npm wasn't found. Install Node.js 24."
[[ -x node_modules/.bin/tsc ]] || fail "The web page can't be built. Run npm ci in $PWD first."
rm -f public/js/app.js desktop/build/SelfTest.js
npm run build || fail "The web page didn't build. Run npm run build in $PWD to see why."
for page in public/js/app.js desktop/build/SelfTest.js; do
    [[ -f "$page" ]] || fail "$page is missing after npm run build, so the app would open an empty page."
done

mkdir -p "$destination"
rsync -a --delete --delete-excluded --exclude .DS_Store public/ "$destination/public/"
cp desktop/build/SelfTest.js "$destination/"
xattr -cr "$destination/public" "$destination/SelfTest.js" # Apple refuses files marked as downloaded.
