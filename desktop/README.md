# Wordhoard for Mac

Wordhoard runs on macOS 14 or later. The app includes its web interface and
uses the Mac's built-in SQLite and WebKit. A downloaded copy needs neither
Python nor developer tools.

## Writing and backups

The app and the browser version share
`~/Library/Application Support/Wordhoard/journal.sqlite3`. To use
another journal, set `WORDS_HOME` to a private folder outside `public/` when
launching the executable. The folder must have mode 700. The database and
backups have mode 600. The files are unencrypted.

On a fresh install, Wordhoard creates the folder and links the old name
`750 Words Local` to it before opening the journal. On upgrade, Wordhoard
renames the previous folder to `Wordhoard` and leaves a symbolic link at
the old location in one atomic operation. If the old
location already links to a private folder elsewhere, Wordhoard creates
a second link and leaves the files in place. Both names open the same
journal and backups. Deleting files through either name deletes them from both.

If the rename fails, Wordhoard uses the previous folder and tries again
next time. If two separate folders exist, startup stops and shows both
paths. Keep both folders until you have checked which contains your latest
writing. Setting `WORDS_HOME` skips migration. An empty value or a broken
link stops startup, so unset it to use the default folder.

If `journal.sqlite3` is missing but daily backups or SQLite temporary files
remain, startup stops and identifies the newest backup if available.
Keep the entire folder intact while recovering your journal.

Both versions can run together. A save checks the current revision inside a
write transaction. If another window has saved a newer version, Wordhoard
keeps your draft open for review. The first change to a nonempty journal each
day saves its previous contents under `backups/`. Wordhoard keeps 14 daily
copies. For each entry and manuscript, version history keeps the five most
recent versions, the copy from before today’s edits, one per ten-minute
interval today and the last version from each of the previous 30 days.
Closing the window or choosing Quit gives Wordhoard up to eight seconds
to finish dictation, save your writing and update reminders. If the save fails
or takes longer, choose Cancel to keep your writing open. Quit Anyway can
lose unsaved changes. Reload also waits for the save and keeps the current
page open if it fails. You can reload or quit if the editor never started or
WebKit’s page process stopped.

## On this Mac

Daily reminders and the Touch ID lock start off. Settings for them belong
to this Mac account. The app schedules 30 upcoming daily reminders using
progress from the Mac editor. If you wrote in a browser while the app was
closed, reopen the app to update its reminders. The optional 9:30 pm
streak reminder needs three completed days and no writing today.

When locking is enabled, switching away immediately hides the page. Coming
back within the selected time reveals it without asking for authentication.
At launch or after that time, use Touch ID or your Mac password. The lock
protects the app window. The files, browser version and backups are still
accessible to anyone signed in to your Mac account.

On supported Macs running macOS 26 or later, use the microphone button or
⌘⇧D to start and stop dictating. Apple may download speech files for your
language on first use. Wordhoard transcribes on this Mac. It stops listening
when the writing window loses focus, even with the lock off. The muted
preview shows where your words will go. You can select and copy text
while dictating. Stop dictation to type again. Wordhoard waits up to three
seconds for corrections, then uses the latest preview. If the document
has been replaced, check Settings → Unsaved drafts for the words it
couldn’t place. macOS Dictation is also available through Edit → Start
Dictation when enabled in System Settings.

## How the page loads

Wordhoard checks `wordhoard://app/` in an offscreen WebKit view with a
disposable journal on launch. If the installed WebKit supports the required
features, a Swift scheme handler serves the app directly without a port.
Some WebKit versions restrict secure-context APIs such as
`crypto.randomUUID()` on custom schemes.

If a required check fails, Wordhoard serves the same files and API through
an in-process Network.framework listener on `127.0.0.1:7517` only. On each
launch, the page moves a fresh private key from the URL fragment to the
tab’s session storage. The listener requires the key in an API request header and checks
Host, Origin and Sec-Fetch-Site. It won't reuse a listener owned by another
process. Quit any other copy of the Mac app before using this fallback.
The browser's Python server runs independently. WebKit preferences and
unsaved recovery drafts in localStorage are specific to each origin.

## Local builds and checks

Install Xcode 26 or later, Node.js 24 with npm, and Python 3.9 or later. Run these
commands from the repository root.

```sh
npm ci
desktop/build.sh --test
npm test
desktop/build/Wordhoard.app/Contents/MacOS/Wordhoard --self-test "$(mktemp -d)"
```

`desktop/build.sh` runs `npm run build`, bundles the compiled modules in
`public/js/` and the WebKit probe in `desktop/build/SelfTest.js`, then builds
for this Mac and signs locally. The optional `--test` runs the Swift tests.
Local builds set `WordhoardSource` in the built Info.plist so a reload picks
up web edits from the repository's `public/` when available. Otherwise the
app uses the bundled copy in Resources. Run `npm run watch` while editing
`src/` and reload after compilation. Rebuild the app after Swift or probe
changes. To install locally, quit Wordhoard and copy
`desktop/build/Wordhoard.app` to your Applications folder.

`npm test` checks the types, runs the TypeScript tests directly in Node,
then runs the Python tests. The native comparison checks the browser handler
against the app’s `--serve-stdio <folder>` mode. Both must be able to update
one database. The mode reads one JSON request per line with `method`, `path`
and an optional `body`, and returns `status` and `body`. It opens no socket.
The comparison skips automatically when the app hasn't been built.

Run `--self-test` in a logged-in Mac session with the app closed. Always use
a throwaway folder because the test writes entries there. It loads the
actual page and checks secure APIs, both module workers, localStorage,
saving and importing, dictation replacement and undo, heading and list
structure in sanitized print output, audio byte ranges, playback, seeking
to 300 seconds and Web Audio decoding.
Output is JSON Lines. If the custom scheme
fails, `customSchemeFailures` lists the reasons before the checks run again
on loopback. A failed check on the selected transport or a startup failure
gives a nonzero exit status.

### Manual checks for the Mac features

Use a test Mac account and a disposable journal. The journal location is
separate from the app's preferences and system permissions.

```sh
export WORDS_HOME="$(mktemp -d)"
desktop/build/Wordhoard.app/Contents/MacOS/Wordhoard
```

1. Verify that a fresh launch asks for no permissions. Turn on Daily
   reminder and check the 7 pm default. Deny permission, check the guidance,
   then allow notifications in System Settings. Pick a time a few minutes
   ahead. Check empty and partial progress, foreground and background
   delivery, and a click from another page, a locked window and a cold
   launch. Complete a small goal before the reminder and verify it stays
   silent. Check rollover at midnight and persistence after relaunch.
   Disable reminders, immediately quit and verify that the next scheduled
   reminder stays silent while the app is closed and after relaunch.
2. With three completed days through yesterday, enable the streak reminder.
   Check delivery at 9:30 pm on an empty day, suppression after one word,
   and no duplicate if the regular reminder is set for the same time.
3. On a supported Mac, try both the button and ⌘⇧D. Deny microphone access,
   then allow it in System Settings. Watch first-use speech download progress,
   cancel and restart, then dictate offline. Check the muted preview, revisions,
   spacing at a caret and over a selection, punctuation, undo, word credit in
   both a manuscript and a daily entry, and persistence after reopening.
   Select all just after Stop, switch chapters and change microphones.
   Check that late words stay in the original document at the preview.
   Try Stop followed immediately by ⌘Q, window close, Reload and logout.
   Reopen the same test journal and verify the final sentence appears once.
   Also try quitting with a save conflict in the test journal. The window
   should stay open and offer recovery.
   During setup and recording, try minimizing, hiding, switching apps or
   users, sleeping and locking the screen with the Wordhoard lock both off
   and on. Verify the microphone indicator goes out and recording doesn’t
   resume on return.
4. On macOS 14 or 15, check that the microphone and shortcut are absent.
   Try Edit → Start Dictation and the Dictation key, including replacing a
   multiline selection, adding a new paragraph and undoing the change.
5. Enable the lock and relaunch. Check automatic prompting, cancellation,
   Unlock, Touch ID and password fallback. Switch apps, hide, minimize,
   sleep and lock the screen with a fresh unsaved edit. Check both sides
   of the five-minute default and the Immediately option. Inspect Mission
   Control and Dock snapshots for exposed writing or titles. Unlock and
   verify the edit, caret and saved copy. Turn off locking and relaunch.
6. Check controls with VoiceOver, keyboard focus and the three paper themes,
   including a narrow layout at 375 CSS pixels using page zoom. Confirm
   that browser Settings and the browser toolbar have no Mac controls.
7. Enter `[Email](mailto:me@example.org)` and open Reading view. Check that
   “Email” appears as plain text. Only HTTP and HTTPS links are clickable.
8. Choose **Copy summary** when sharing a profile. If WebKit blocks the
   command, the summary stays selected so you can press ⌘C. Verify that
   pasting it into Wordhoard earns no words.

## Website releases

### One-time setup

1. With an Apple Developer Program account, open Xcode → Settings →
   Accounts → Manage Certificates. Create a **Developer ID Application**
   certificate. Find the full identity name with
   `security find-identity -v -p codesigning`.
2. Store the notary credentials in your Mac's Keychain by running
   `xcrun notarytool store-credentials "wordhoard-notary"`. Follow Apple's
   prompts in Terminal. Enter credentials only in the tool's secure prompt.
   The build uses the profile name alone.

### Build, sign and notarize

Replace the sample identity with the full name from your Keychain.

```sh
desktop/build.sh --universal --test \
  --sign "Developer ID Application: Your Name (TEAMID)" \
  --notarize "wordhoard-notary"
```

- `--universal` compiles arm64 and x86_64 for macOS 14 and combines them
  with `lipo`.
- `--sign` signs with the hardened runtime and a secure timestamp. These
  builds always use signed resources and omit the development checkout path.
  WKWebView runs JavaScript in Apple's separate WebContent process, which
  carries its own JIT entitlement. The host app uses the audio input
  entitlement for on-device dictation on macOS 26 and later.
- `--notarize` archives the signed app with `ditto -c -k --keepParent`,
  waits for `xcrun notarytool submit`,
  staples and validates the ticket with `xcrun stapler`, then archives the
  stapled app again. To submit a Developer ID build you've already tested,
  run `desktop/build.sh --notarize "wordhoard-notary"` on its own.

After a successful run, upload **desktop/build/Wordhoard.zip**. The archive
contains the complete app, including its music and fonts.
