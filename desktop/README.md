# Wordhoard for Mac

Wordhoard runs on macOS 14 or later and uses the Mac’s built-in SQLite and
WebKit. The download includes the web interface. You can run it without
Python or developer tools.

## Moving around your writing

Your manuscript is one scrolling page. Use **Outline** to jump to a chapter
or scene and check the length of a scene. As you scroll, it highlights the
scene you’re reading. To start a scene, type `***` on its own
line and press Return. In a book, a heading such as `## The station` also starts
a scene. A short story has scenes and no chapters. A script has acts, and a line
such as `INT. KITCHEN - NIGHT` starts a scene.

To give a manuscript its own icon, click the icon beside its title in the
Library. You can search the icons by name, theme or mood. In a book, **Scene breaks**
changes how the breaks look on the page and in PDFs and e-books. What you typed
stays the same. In a short story, it sets the mark between scenes in PDFs and
e-books. If you start a scene with 🌙 or another ornament, that becomes the mark
until you choose one.

Start a manuscript from a Word, OpenDocument, RTF, HTML, Markdown or text
file under **New project**. Scripts can also start from a Fountain file.
**Export** in a manuscript’s options saves a book or story as PDF, ePub, Word or
Markdown, and a script as PDF, ePub, Word or Fountain. To change
the margins and line spacing in a book or story PDF, or in a journal typeset
as a book, open **Page layout**. To save a manuscript as a web page, choose **Read manuscript**, then
**Download HTML**.

To save the open journal entry as PDF, Word or Markdown, choose **Export this
entry…** in the writing options. **Export journal** in a month’s window or in
Settings saves many days as PDF, text, a typeset book or an ePub.

Choose **New chapter** at the end of the manuscript to add one. Wordhoard
uses its first heading as the name. Click the chapter’s title to rename it. The chapter list also has **Turn scenes into chapters** and **Join with
next chapter**.

| Shortcut | Action |
| --- | --- |
| ⌘P | Type a chapter, manuscript or journal date, then use ↑, ↓ and Return |
| ⌘O | Toggle the outline |
| ⌘[ or ⌘] | Jump to the previous or next scene |
| ⌘⇧[ or ⌘⇧] | Return to your place in the previous or next chapter |
| ⌘F | Find in the open chapter, act, scene or journal entry |
| ⌘⇧F | Search the whole manuscript, or every journal entry |
| ⌥⌘F | Replace here or preview changes across the manuscript |

Try `"night train" OR station -bus` in the Library. Narrow the search to
journal entries or manuscripts, or choose a year. Wordhoard uses the entry
date for journals and the last edit for manuscripts. Select a sentence to
jump to the match.

Use **Version history** to undo a split, a join or a manuscript replacement.
For a replacement in the open document, you can also return to the editor
and press ⌘Z.

## Writing and backups

The app and the browser version share
`~/Library/Application Support/Wordhoard/journal.sqlite3`. To use
another journal, set `WORDS_HOME` to a private folder outside `public/` when
launching the executable. The folder must have mode 700. The database and
backups have mode 600. The files are unencrypted.

`WORDS_HOME` cannot be empty or point to a broken link. Unset it to use the
default folder. The default folder can itself be a symbolic link to a
private folder elsewhere.

If `journal.sqlite3` is missing but daily backups or SQLite temporary files
remain, startup stops and identifies the newest backup if available.
Keep the entire folder intact while recovering your journal. If you can't
find it, move everything in the folder somewhere safe, reopen Wordhoard and
import the newest daily copy from the moved `backups/` in Settings. It holds
your writing from before that day's first change, without earlier versions.

You can use both versions at once. Each save checks the revision inside
a write transaction. If another window saved a newer version, Wordhoard
keeps your draft open for review.

Before the first change of the day to a nonempty journal, Wordhoard saves
a copy in `backups/`, such as `2027-01-05.json.gz`. The copy is compressed to
take up less space. You can import it as it is. To look inside, double-click it
in Finder or use `gunzip`. The copy made before sync is turned on is compressed
too, and Wordhoard never deletes it.

Wordhoard 1.2.1 and earlier made plain `.json` copies. They stay as they are,
and you can still import them. If you go back to one of those versions, unpack a
compressed copy before you import it. If `journal.sqlite3` is missing, those
versions don't notice the compressed copies and start an empty journal.

Wordhoard checks each copy on disk and keeps up to 14 daily backups. If you
unpack one in that folder, the two files count as one backup and are deleted
together. A damaged copy is set aside with a `.damaged-` suffix. If damaged
writing prevents a backup, Wordhoard warns you. When the disk is nearly full, it
removes the oldest one or two backups to make room, but always keeps the latest
seven. If that isn't enough, it skips the day's copy, warns you and still saves
your writing.

**Settings → Full backup** includes your writing, dated drafts, earlier
versions, earned badges and daily goal. The backup is unencrypted and may
contain text you’ve deleted.

Wordhoard accepts older backups too. Restoring a version 2 backup adds
missing entries and manuscripts with their earlier versions. It leaves
existing documents and their history alone and sets the daily goal only
if you haven’t chosen one.

For each entry and manuscript, version history keeps the five most
recent versions, the copy from before today’s edits, one per ten-minute
interval today and the last version from each of the last 30 days you wrote
in it.
It also keeps up to 50 versions from before a restore, a replacement across
the manuscript or a large deletion.
Closing the window or choosing Quit gives Wordhoard up to eight seconds
to finish dictation, save your writing and update reminders. If the save fails
or takes longer, choose Cancel to keep your writing open. Quit Anyway can
lose unsaved changes. Reload also waits for the save and keeps the current
page open if it fails. You can reload or quit if the editor never started or
WebKit’s page process stopped.

## On this Mac

Daily reminders and the Touch ID lock are off by default. Their settings
apply to your account on this Mac. The app uses your progress in the Mac
editor to schedule 30 daily reminders. If you wrote in a browser while the app was
closed, reopen the app to update its reminders. The optional 9:30 pm
streak reminder needs three completed days and no writing today.

With the lock on, Wordhoard hides the page as soon as you switch away.
If you return before the time you chose, the page reappears right away.
At launch or after that time, use Touch ID or your Mac password. The lock
protects the app window. The files, browser version and backups are still
accessible to anyone signed in to your Mac account.

Release copies check GitHub's latest release once a day and download it in
the background. When you quit, Wordhoard saves your writing, copies the
journal to `backups/before-<version>.sqlite3.gz` and swaps the app in one step.
The version in the name is the one it updates to. Wordhoard keeps the last three
of these copies. If you unpack one in that folder, the two files are deleted
together. Wordhoard installs only apps that Apple has notarized and that are
signed by the same developer. If a check fails, the app you have stays in place.
Local builds don't update themselves. Neither do copies on a disk image or in a
folder you can't write to.

To go back to one of these copies (if you use sync, first
[write to support](https://wordhoard.simonilincev.com/support)):

1. Quit Wordhoard.
2. Copy the file from `backups/` to your desktop. If its name ends in `.gz`,
   double-click it to unpack it. Copies made by Wordhoard 1.2.1 and earlier, or
   with very little free space, aren't compressed.
3. Move `journal.sqlite3` and any `-journal`, `-wal` and `-shm` files next to it
   somewhere safe, and keep them together. A file left behind can damage the
   copy.
4. Rename the unpacked file to `journal.sqlite3`, move it to where the old one
   was and open Wordhoard.

On supported Macs running macOS 26 or later, use the microphone button or
⌘⇧D to start and stop dictating. Apple may download speech files for your
language on first use. Wordhoard transcribes on this Mac. It stops listening
when the writing window loses focus, even with the lock off. The preview
shows where your words will go. You can select and copy text while
dictating. Stop dictation to type again. Wordhoard waits up to three
seconds for corrections, then uses the latest preview. If the document
has been replaced, check Settings → Unsaved drafts for the words it
couldn’t place. macOS Dictation is also available through Edit → Start
Dictation when enabled in System Settings.

Settings → Underline misspelled words is off by default. WebKit's own
checker only looks at words as you type them, so the app asks macOS about
the text on and near the screen and draws the marks itself. The language and
the learned words are the ones in System Settings, and the text stays on
this Mac. On macOS 14.0 and 14.1, which can't draw these marks, WebKit's
checker is used, and it only marks words you type or move the caret through.

Typed quotes are curly when “Use smart quotes and dashes” is on in System
Settings → Keyboard → Text Input, and straight when it's off. Substitutions →
Smart Quotes in the right-click menu overrules it for Wordhoard. WebKit only
changes quotes in some places, so the app switches that off for itself and
the page does it for every quote. Undo right after a quote gives the straight
one back, except in titles.

Pasted, dictated and imported text gets the same kind. Text that already has
the other kind changes a paragraph at a time: when you edit a paragraph, its
quotes and apostrophes are put right in the same step. Undo brings the old
ones back, and those stay until you restart the app. Word files and script
PDFs have one kind throughout. Books, ePubs and journal PDFs always have curly
ones. Markdown, Fountain, plain text, HTML and backups are the text as it is.
Code, links, note names, measurements such as 6'2" and other languages' marks,
as in „so“ and «so», are never changed.

An iPhone or iPad doesn't tell apps how its keyboard is set, and with Spell
check off, as it is at first, WebKit gives every quote straight. So Wordhoard
curls them itself then. With Spell check on it goes by the last quote typed, and
leaves everything alone if that was a straight one.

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
changes. The app itself is in `desktop/build/app.noindex/`, which Spotlight
skips, and `desktop/build/Wordhoard.app` is a link to it. To install locally,
quit Wordhoard and copy `desktop/build/app.noindex/Wordhoard.app` to your
Applications folder.

`npm test` checks the types, runs the TypeScript tests directly in Node,
then runs the Python tests. The store tests compare the browser handler
with the app’s `--serve-stdio <folder>` mode. Both must be able to update
one database. The mode reads one JSON request per line with `method`, `path`
and an optional `body`, and returns `status` and `body`. It opens no socket.
The tests skip the comparison if you haven’t built the app.

Run `--self-test` in a logged-in Mac session with the app closed. Always use
a throwaway folder because the test writes entries there. It loads the
actual page and checks secure APIs, all four module workers, localStorage,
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
   silent. Check that the date changes at midnight and settings survive a restart.
   Disable reminders, immediately quit and verify that the next scheduled
   reminder stays silent while the app is closed and after relaunch.
2. With three completed days through yesterday, enable the streak reminder.
   Expect a reminder at 9:30 pm on an empty day. Write one word and check
   that it stays silent. If both reminders are set for 9:30 pm, expect only one.
3. On a supported Mac, try both the button and ⌘⇧D. Deny microphone access,
   then allow it in System Settings. Watch first-use speech download progress,
   cancel and restart, then dictate offline. Check the dictation preview, revisions,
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
7. Enter `[Email](mailto:me@example.org)` and choose **Read without editing**. Check that
   “Email” appears as plain text. Only HTTP and HTTPS links are clickable.
8. Choose **Copy summary** when sharing a profile. If WebKit blocks the
   command, the summary stays selected so you can press ⌘C. Verify that
   pasting it into Wordhoard earns no words.
9. Turn on Underline misspelled words with misspelled text already on the
   page. Check that the words are marked without a click, also after a
   chapter change, a long scroll, undo, a dialog, Reload and unlocking.
   Right-click a marked word and try a correction, Ignore Spelling and Learn
   Spelling.
10. Type `"It's"` in the writing area and in an entry title, with
    Substitutions → Smart Quotes on and off in the right-click menu. Undo
    once after the last quote. Then type a letter in a paragraph that has the
    other kind. Its quotes change, those in the next paragraph don't, and one
    Undo takes back both the letter and the quotes.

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
  staples and validates the ticket with `xcrun stapler`, then packs the
  stapled app into a disk image and does the same for the image. To submit a Developer ID build you've already tested,
  run `desktop/build.sh --notarize "wordhoard-notary"` on its own.
- `--icloud <provisioning-profile>` builds iCloud sync into the app. Every
  other build leaves it out: no entitlement, no sync in Settings, no calls to
  iCloud. It needs `--sign` and a Developer ID profile that allows the
  container `iCloud.com.simonilincev.wordhoard`. The script checks the profile
  first, because macOS won't open an app that claims more than its profile
  allows. In the Xcode project the same switch is `WORDHOARD_ICLOUD`, which is
  `off`. `Development` or `Production` turns it on. The Mac app for the App
  Store has sync too, see `Store/README.md`.
- `--trial-production <provisioning-profile>` builds "Wordhoard Trial" instead,
  to try sync with invented writing. It uses iCloud’s Production environment,
  like an iPhone app from TestFlight, and needs `--sign` with a Developer ID
  certificate and a Developer ID profile. `desktop/Trial/production-profile.sh`
  gets the profile from Apple.
- `--trial <provisioning-profile>` builds "Wordhoard Trial Dev", the same for
  the Development environment and an iPhone app from Xcode. It needs `--sign`
  and a Mac development profile.

The image contains the complete app, including its music and fonts. The
build also copies it to `Wordhoard-update.dmg` and checks that both files are
the same.

Each trial app keeps its own journal, in a folder with its name in
`~/Library/Application Support`. It opens only journals that it made itself.
They carry a mark that no other journal has, and Development and Production have
different ones. The trial apps have no updates and stay on this Mac: they can't
be notarized.

`desktop/Trial/trial.sh` tries sync without a window, with several invented
devices on one Mac. It uses the Development environment. With
`--proof <provisioning-profile>` it builds another program for Production, which
takes only zones whose names begin with `Trial-proof-` and removes them at the
end. It needs the same profile as `--trial-production`.

### Publish and count downloads

Once the release commit is on GitHub, upload both files together. Replace the
version number, and put the release notes in `notes.md`.

```sh
gh release create v1.3 --target main --title "Wordhoard 1.3" --notes-file notes.md \
  desktop/build/Wordhoard.dmg desktop/build/Wordhoard-update.dmg
npm run downloads
```

The website links to **Wordhoard.dmg**. The app's updater fetches
**Wordhoard-update.dmg**, or Wordhoard.dmg if that file is missing or different.
GitHub counts each file, so new downloads and updates have separate totals.
Older copies of the app always fetch Wordhoard.dmg, so the first release with
both files still counts their updates as new downloads.

`npm run downloads` prints both counts for each release and warns if the two
files differ on GitHub. If you've signed in with `gh auth login`, it adds
stars and visits to the GitHub page. Once a day it adds a line to
`../promo/downloads.csv`, because GitHub doesn't keep the history. It reads
only GitHub's own numbers. The app and the website don't report anything.
