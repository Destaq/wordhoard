#!/bin/bash
# The parts of the sandbox test that need a person: Apple's own windows, Touch
# ID and the microphone. Makes an invented journal, builds the test app, opens
# it and prints what to click. Your own Wordhoard and its journal stay out of it.
set -euo pipefail
cd "$(dirname "$0")/.."

id=com.simonilincev.wordhoard.sandboxtest
app="$PWD/build/store/app.noindex/Wordhoard Sandbox Test.app"
old="$HOME/Library/Application Support/Invented Journal (sandbox test)"
container="$HOME/Library/Containers/$id"

if [[ "${1:-}" == --remove ]]; then
    if pgrep -xq WordhoardSandbox || pgrep -xq WordhoardSandboxTest; then echo "Quit Wordhoard Sandbox Test first." >&2; exit 1; fi
    rm -rf "$app" "$old"
    # macOS lets only Finder remove the container itself. Its contents go here.
    rm -rf "$container" 2>/dev/null || echo "An empty folder is left. Drag it to the Trash in Finder if you like: $container"
    echo "Removed the test app and its files. Exports you saved are still in Downloads."
    exit 0
fi
[[ $# -eq 0 ]] || { echo "Usage: desktop/Store/by-hand.sh [--remove]" >&2; exit 2; }
# macOS ties the container and the saved permission to the signature, so use the
# same developer certificate every time. An unsigned build is a new app each time.
identity=unsigned
for hash in $(security find-identity -v -p codesigning | sed -n 's/^ *[0-9]*) \([0-9A-F]*\) "Apple Development: .*/\1/p'); do
    certificate=$(security find-certificate -a -Z -p | sed -n "/^SHA-1 hash: $hash/,/END CERTIFICATE/p")
    if openssl x509 -noout -subject <<<"$certificate" | grep -q 'OU *= *74XZC9N7BV'; then identity=$hash; fi
done

if [[ ! -e "$old" ]]; then
    (cd .. && python3 -B - "$old") <<'PY'
from pathlib import Path
import sys
sys.path.insert(0, '.')
import server
journal = server.Journal(Path(sys.argv[1]))
for day, text in (('2026-12-20', 'The ferry was late, so we ate the sandwiches on the pier.'),
                  ('2026-12-21', 'Rain until four. Finished the letter to the lighthouse keeper.')):
    journal.save(day, {'text': text, 'revision': 0})
PY
fi
./build-store.sh --old-journal "$old" --sign "$identity"
open "$app"
cat <<'LIST'

Ten minutes, in the app called Wordhoard Sandbox Test. Your own Wordhoard can
stay open. Steps 1 to 7 are about finding the journal.

1. It says you already have a journal on this Mac. Press Return, then Cancel in
   Apple's window. The first screen comes back. Click Start a Separate Journal…,
   read it, and click Back.
2. Click Find the Folder…. Apple's window should already be in the folder
   Invented Journal (sandbox test). Go to Pictures instead and click Open. It
   says there's no journal in that folder. Click Back.
3. Click Find the Folder… again, change nothing in Apple's window, and click
   Open. It should show 2 journal pages, the last from 21 December 2026. Click
   Open This Journal. Both pages are there.
4. Write a sentence today. Press Command-Q and open the app again from the Dock
   or desktop/build/store/app.noindex. It asks nothing, and your sentence is there.
5. In Settings, under Your journal, click Show in Finder. Quit the app, drag
   that folder to the Desktop, and open the app. It asks nothing, and Settings
   shows the new place.
6. Quit, drag the folder from the Desktop to the Trash, and open the app. It
   says your journal is in the Trash. Drag the folder back to the Desktop and
   click Try Again.
7. In Settings, under Your journal, click Find the folder…. A panel comes down
   over the page. Press Escape. The page is as it was.
8. In the writing options (…), choose Read without editing. Click Print, and save
   as PDF to the Desktop.
9. In Settings, click Import and pick any text file. Don't finish the import.
10. In Settings, turn on the daily reminder and allow notifications.
11. In Settings, turn on the lock and lock at once. Go to another app and back.
    Unlock with Touch ID, then turn the lock off.
12. Press Command-Shift-D, allow the microphone, say a sentence, and stop.
13. Quit, drag the invented journal from the Desktop to the Trash, then run
    desktop/Store/by-hand.sh --remove.

If you have more time:
- An external disk: quit, move the folder onto one, find it from the app, quit,
  eject the disk, and open the app. It should say it can't find your journal.
  Connect the disk and click Try Again. Some disks can't keep a folder private.
  The app then says so and leaves the journal alone.
- A folder on a server: quit, copy the folder there, open that copy in Settings,
  quit, disconnect the server, and open the app. Within a few seconds it should
  say it can't find your journal, without asking for a password. Only Try Again
  may connect to the server.
- VoiceOver: turn it on with Command-F5 and start the app with the folder in the
  Trash. It should read the title, the text, the folder and the buttons.

Note anything that asked, failed, looked wrong or read badly.
LIST
