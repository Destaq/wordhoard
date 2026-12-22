<p align="center">
  <img src="docs/emblem.png" width="96" height="96" alt="">
</p>

<h1 align="center">Wordhoard</h1>

<p align="center"><em>Write every day. Finish the book.</em></p>

<p align="center">
  <a href="https://github.com/Destaq/wordhoard/releases/latest/download/Wordhoard.dmg"><strong>Download for Mac</strong></a> ·
  <a href="https://wordhoard.simonilincev.com">Website</a> ·
  <a href="https://wordhoard.simonilincev.com/guide">Guide</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/write-night.webp">
  <img src="docs/write.webp" alt="A sample morning entry with a check on each day the writer met their goal">
</picture>

Wordhoard is a free Mac app for writing fiction and keeping a journal. New words in your manuscript count toward the same daily goal as your journal entries. You can write offline without an account.

The goal starts at 750 words. Change it in Settings and use the calendar to see your streak. If you’re stuck, try a writing prompt or set a sprint timer.

Each manuscript is one scrolling page. Click anywhere to write, or use the outline to jump to a chapter or scene. Wordhoard shows italics and bold as you type and hides the asterisks. You can read earlier versions of both manuscripts and journal entries.

Open **Stats → Craft** to compare chapters. See how long your sentences run, which names come up most and how much of the text is in quotes. The report also shows repeated phrases, adverbs and estimates of tone and tense. Wordhoard does the counting on your Mac.

<p>
  <img src="docs/book.webp" width="49%" alt="The opening chapter of The Glass Orchard in the manuscript editor">
  <img src="docs/craft.webp" width="49%" alt="Word counts, dialogue and tone by chapter in The Glass Orchard">
</p>

There are 68 illustrated badges. Meet your goal three days running for a robin or a thousand days running for a quetzal.

For background sound, choose rain, fire, ocean, forest, night, café or brown noise. The piano, ambient and lo-fi tracks fade into one another.

## Your files

Wordhoard saves your writing in a SQLite database in your Mac’s Library folder. Export journal entries as text or download Markdown, HTML or a Word manuscript. You can import Markdown files, a plain-text journal with `ENTRY` separators or a Wordhoard backup.

**Settings → Full backup** saves a JSON file with your entries, manuscripts, dated drafts, earlier versions, badges and daily goal. The backup is unencrypted. Earlier versions can contain text you’ve deleted.

## Optional Spotify controls

Spotify needs an internet connection. To control playback you also need Spotify Premium.

1. In Wordhoard, open **Settings → Spotify → Set up Spotify**. Copy the redirect URI.
2. In the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard), choose **Create app**. Name the app, select **Web API** and paste the redirect URI into the app settings.
3. Save the app. Copy its **Client ID** into Wordhoard and choose **Connect**. Finish signing in through your browser.
4. Open Spotify on the device you want to listen on. In Wordhoard, go to **Write → Ambient sounds**. Pick one of your playlists, search Spotify, or paste a link to a playlist, album or artist. Daily pages and each manuscript can have their own.

The Mac app needs port 43821 during sign-in. The browser version uses the port Wordhoard runs on (7500 by default).

In Settings you can play your music when you start typing and pause it when you leave Write or reach your goal.

Spotify plays the audio on your device. Wordhoard sends your playback requests and music searches to Spotify and keeps your writing local. The Mac app saves the refresh token in Keychain. The browser version saves it in the local, unencrypted SQLite database. Wordhoard leaves tokens out of exports and daily backups. Disconnect in Settings to remove the saved token.

## Run from source

The Mac app runs on macOS 14 or later. To build it, you need a full installation of Xcode 26 or later and Node.js 24 with npm. The browser server and Python tests need Python 3.9 or later.

```sh
npm ci
desktop/build.sh       # compiles the TypeScript, then builds desktop/build/Wordhoard.app
```

For browser use, double-click `Open Wordhoard.command` or run `npm start` and open the full private link it prints. The link includes a fresh key each time the server starts. Keep it private. The page removes the key from the address bar and verifies the journal. It keeps the key in the tab’s session storage and sends it with API requests to that server.

If a tab is waiting to reconnect, reopen the launcher. The old tab can get the new key from the new tab if both use the same browser origin. Wordhoard checks the journal’s ID before retrying a save. If you see **This is a different journal**, keep the original tab open. You can download your draft there or reopen the original journal and try again.

Run `npm run watch` to rebuild as you edit. The browser server and the Mac app share the journal in `~/Library/Application Support/Wordhoard`. To experiment with an empty journal on a separate port, run

```sh
WORDS_HOME="$(mktemp -d)" npm start -- --port 7590
```

`npm test` checks the TypeScript and runs the TypeScript and Python tests. `desktop/build.sh --test` builds the Mac app and runs the Swift tests. After that, `npm test` also compares the Swift and Python stores on a shared set of requests.

## How it fits together

| Path | What it is |
| --- | --- |
| `src/` | The editor, journal, stats, badges and sounds in strict TypeScript |
| `public/` | The page, styles, fonts, badge art and sounds |
| `desktop/` | The Mac app uses AppKit, WKWebView and a native SQLite store served over `wordhoard://` with a loopback HTTP fallback |
| `server.py` | The Python server and SQLite store for browser use |
| `tests/`, `scripts/` | TypeScript and Python tests, build scripts and screenshot tools |
| `site/` | wordhoard.simonilincev.com |

## License and credits

The code is [MIT](LICENSE). The badge art, icon and sounds are reserved. [CREDITS.md](CREDITS.md) explains what that means for forks, along with the fonts and libraries Wordhoard uses.
