# The Mac app in the App Store

It is the same journal code and the same page as the downloaded app, in Apple's sandbox, with the bundle ID of the iPhone app (`com.simonilincev.wordhoard`). In Applications it is called Wordhoard Journal, because the download is already Wordhoard.app.

It has no updater, no local web port and none of the modes for tests. It syncs with iCloud exactly as the download and the iPhone app do: the same container, zone and code, off until the writer turns it on. Its first version is 1.1, because the website says that a Mac needs 1.1.0 or later to sync. Since 1.2 all the apps share their version number. The build numbers differ. It needs macOS 26, the only version it has been tried on. The code still compiles for macOS 14.

## An existing journal

A writer who has used the download has a journal in `~/Library/Application Support/Wordhoard`. The sandbox lets the app see that the folder is there, but not read it. So before anything else:

1. The app says that there is a journal, and offers to open it where it is. Apple's folder window starts in the right place, and one click on Open is the permission.
2. The app opens the journal read-only, shows how many pages it has and from when, and asks once more. Until then nothing in the folder changes.
3. It keeps a bookmark and the journal's own ID. At each launch the ID has to match.

If the folder is gone, empty, in the Trash, holds a different journal or can't be read, the app says which, and offers to look again, find the folder or quit. It starts an empty journal only after the writer has asked for one, and says that the old one stays.

The first time a new version opens a journal, it puts a copy in `backups/before-<version>.sqlite3.gz`, because the App Store updates apps without asking.

| File | What it does |
|---|---|
| `OldJournal.swift` | Where the old journal is looked for. The test app refuses the real place |
| `JournalFolder.swift` | Bookmarks, and what the app remembers |
| `JournalCheck.swift` | Reads a folder without changing it |
| `JournalFinder.swift` | All the decisions. It talks to `JournalDialogs`, so tests can answer for the writer |
| `JournalScreen.swift` | All the words |
| `JournalWindow.swift` | The real window, and Apple's folder panel |
| `DownloadedApp.swift` | Whether a downloaded app is open that syncs the same journal |
| `StoreLaunch.swift` | Starts sync for the journal that is open, and stops it for the one before |

## Two apps on one journal

Both may be open. Each save carries the number of the version it was made from, and one that comes too late is refused and shown for review. `tests/two_apps.py` lets two versions write on one page and in one chapter at the same time and kills them in the middle. `tests/sandbox_trial.py` does it with the sandboxed app.

Versions before 1.0.8 don't know a manuscript's icon, scene break and cast, and drop those three when they save it. The text stays.

### Sync

Sync is switched on per journal, so the switch in either app is the switch of both. Two things have to be right when both apps can sync one journal.

**One Mac is one device.** A journal has a name for the device it is on, which it checks against the Keychain, so that a copy on another Mac gets a name of its own. Two apps with a Keychain each would keep renaming it. So the store app keeps the name where the download keeps it, in the Keychain group `74XZC9N7BV.local.wordhoard.desktop`. That is the download's own App ID, so the download needs no change. The store app is signed for that group. If it can't get at it, it says that sync has to wait and sends nothing.

**One app syncs at a time.** While a download that can sync is open, and the open journal is the one in its folder, the store app waits. Settings says so, and saving goes on as always. The store app looks at the running apps and reads the download's `Info.plist`: 1.0.9 has no iCloud in it, so nobody waits for it. The sandbox lets the store app read other apps only in /Applications. A download that runs from somewhere else may sync, so the store app waits for it, also if it is 1.0.9, and takes over when it quits. It looks again a second after macOS has told it of a change, before each pass and before sync is turned on. When the download quits or is killed, macOS tells the store app, and it goes on with whatever is waiting in the journal. The download knows nothing about this and syncs as if it were alone.

The handover isn't exact. When the download opens, the store app may have a request under way. It sends no other, but that one still arrives. `tests/sync-two-apps.test.ts` therefore leaves the waiting out and lets both sync at the same moment, in every order and with either one killed at every step. Nothing is lost or there twice.

What to know:

- The download doesn't notice that the store app has saved something. It sends it with its next look, which is within a minute while it is in front, or when it comes to the front. In the background it doesn't look at all. If it is quit without looking, the store app sends it.
- So the store app counts what waits, in the journal, within 20 seconds of the last word or when it goes to the background. Settings says how much waits, in both apps.
- Sync turned off in the download: the store app finds out with its next look. The other way round, Settings in the download 1.1.0 goes on saying what it said if it is open at that moment, until it is opened again. Nothing is sent either way.
- The download can also be started with another folder (`WORDS_HOME`). From outside that can't be seen, so the store app waits then too.
- A download that somebody built and signed without the right to iCloud, but with iCloud in its `Info.plist`, doesn't sync. The store app waits for it all the same. `desktop/build.sh` doesn't make such an app.
- With a journal of its own, or a copy elsewhere, the store app never waits.

## Tests

None of these shows a window. `<folder>` is an invented journal that doesn't exist yet, with "(sandbox test)" in its name.

    desktop/test-store.sh
    python3 -m unittest tests.test_store_project
    node --test tests/sync-beside.test.ts tests/sync-two-apps.test.ts      needs desktop/build.sh --test first
    python3 tests/two_apps.py <Wordhoard.app> <older Wordhoard.app>
    desktop/build-store.sh --old-journal "<folder>" --sign <Apple Development identity> --trial
    python3 tests/sandbox_trial.py <the app it built> <a downloaded Wordhoard.app> "<folder>" --journal
    python3 tests/sandbox_trial.py <the app it built> <a downloaded Wordhoard.app> "<folder>" --sync

With `--trial`, a folder in the test app's container stands in for iCloud, and a small app without a window for the download. Test builds can't reach iCloud at all.

    desktop/Trial/trial.sh --proof <production profile> --sandbox --build

This is the real iCloud: the sync code, signed with the entitlements above and in the sandbox, in Production, in zones called Trial-proof-… that it removes at the end. On 26 December all eight scenarios passed, also saves cut off in the middle and an upload of 160,000 words. The same day a small sandboxed program with these entitlements saw the running download and read its `Info.plist`, and a program signed as the download read the names that it had put in the Keychain, and the other way round. The app for the store itself has never been started here, because it would look for the real journal.

The pictures for the store come from the same trial build: `scripts/store/mac.py` fills its own journal with invented writing and has the app draw its page into files, also without a window that anyone can see. `scripts/store/compose.mjs` puts the captions above them.

`desktop/Store/by-hand.sh` is for what needs a person: Apple's real folder window, Touch ID, the microphone.

**Never open the app that `appstore.sh` makes on a Mac with a journal that matters.** It looks in the real place.

## Building it for the App Store

    desktop/Store/appstore.sh build              unsigned, and checked. Asks Apple nothing
    desktop/Store/appstore.sh archive
    desktop/Store/appstore.sh export
    desktop/Store/appstore.sh check
    desktop/Store/appstore.sh validate
    desktop/Store/appstore.sh upload "1.2 (2)"

What an upload needs, in order:

1. **macOS in App Store Connect.** Add the platform to the record of `com.simonilincev.wordhoard`. The App ID then serves both apps. Until the Mac app is released, keep the iPad app switched off for Macs with Apple silicon. Afterwards Apple offers only the Mac app there. Once both are approved, neither platform can be taken out of the record again.
2. **Certificates.** `archive` needs Apple Development, which this Mac has. `export` needs Apple Distribution and a Mac Installer Distribution certificate. Xcode makes both in Apple's cloud when it exports with an account that may (Account Holder or Admin).
3. **Profile.** A Mac App Store profile for the ID, with iCloud and `iCloud.com.simonilincev.wordhoard`. Xcode makes it too. The App ID already has iCloud, for the iPhone app. `check` compares the profile and the signature with `Wordhoard-Store.entitlements`.
4. **Archive, export, check, validate.** The signature, the profile and the .pkg are looked at for the first time here.
5. **macOS 27.** The app has only ever run on macOS 26.6. Apple reviews on the current system, so start it there before review.
6. **TestFlight on a Mac without a journal that matters:** a first start with nothing there, one with the download's journal, both apps in Applications, and an update from one build to the next. After it, open the journal in the download again. Turn sync on in one app, open the other, and look at Settings in both.
7. **By hand:** `by-hand.sh`, VoiceOver through the first screens, dictation with a microphone, the lock with Touch ID, and a journal on another disk.
8. **Privacy and support pages.** About and the listing link to `/privacy` and `/support` on the website, which have to be published first.
9. **Review.** A sample folder with an invented journal helps the reviewer see the folder step. `scripts/store/sample.sh` makes one.
