<p align="center">
  <img src="docs/emblem.png" width="96" height="96" alt="">
</p>

<h1 align="center">Wordhoard</h1>

<p align="center"><em>Write every day. Finish the book.</em></p>

<p align="center">
  <a href="https://github.com/Destaq/wordhoard/releases/latest/download/Wordhoard.zip"><strong>Download for Mac</strong></a> ·
  <a href="https://wordhoard.simonilincev.com">Website</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/write-night.webp">
  <img src="docs/write.webp" alt="The Write view: today's date, a calendar of finished days, and a page of morning writing">
</picture>

Wordhoard is a quiet writing app for the Mac. You write your daily pages, keep your manuscript beside them, and the habit builds one morning at a time. It is free, it has no account, and nothing you write leaves your computer.

- **Daily pages.** A 750-word goal (or your own), a calendar of finished days, streaks, a sprint timer and prompts. Words you add to your manuscript count toward the day.
- **Manuscripts.** Novels as chapters, stories as scenes. Italics and bold show as you type and the asterisks stay hidden. Earlier versions are kept, and every past day is one click away.
- **Stats for the craft.** Sentence rhythm, dialogue share, who appears most, tone by chapter, adverbs, repeated phrases and tense, worked out locally.
- **Badges.** Fifty-nine painted plates, from a robin for three days in a row to a quetzal for a thousand, earned only by writing in the app.
- **Sounds.** Rain, fire, ocean, forest, night, café and brown noise, plus long piano, ambient and lo-fi tracks that crossfade.
- **Yours.** One SQLite file in your Library folder. Export plain text, Markdown, HTML or a full JSON backup at any time. Import a plain-text journal export (one file per month, entries separated by ENTRY lines), Markdown files or a Wordhoard backup.

<p>
  <img src="docs/book.webp" width="49%" alt="A chapter of a sample novel open in the manuscript editor">
  <img src="docs/craft.webp" width="49%" alt="Craft stats for a sample novel: word counts, dialogue share and tone by chapter">
</p>

## Run from source

You need macOS 14 or later, the Xcode command line tools, Node 24 and Python 3.9 or later.

```sh
npm ci
desktop/build.sh       # compiles the TypeScript, then builds desktop/build/Wordhoard.app
```

For browser use, double-click `Open Wordhoard.command` or run `npm start` and open the full private link it prints. The link includes a fresh key each time the server starts. Keep it private. The page removes the key from the address bar, verifies the journal, saves the key in the tab’s session storage and sends it with API requests to that server.

If you reopen the launcher, a tab waiting for recovery can take the fresh key from the new tab on the same browser origin. Wordhoard checks the journal’s ID before retrying a save. If you see **This is a different journal**, keep the original tab open. You can download your draft there or reopen the original journal and try again.

Run `npm run watch` to rebuild as you edit. The browser server and the Mac app share the journal in `~/Library/Application Support/Wordhoard`. To experiment with an empty journal on a separate port, run

```sh
WORDS_HOME="$(mktemp -d)" npm start -- --port 7590
```

`npm test` type-checks everything and runs the TypeScript and Python tests. `desktop/build.sh --test` runs the Swift tests, and once the app is built, `npm test` also checks that the Swift and Python stores answer every request the same way.

## How it fits together

| Path | What it is |
| --- | --- |
| `src/` | The web app in strict TypeScript: editor, journal, stats, badges, sounds |
| `public/` | The page, styles, fonts, badge art and sounds |
| `desktop/` | The Mac app: AppKit, WKWebView and a native SQLite store served on a private `wordhoard://` scheme |
| `server.py` | The same store for running in a browser |
| `tests/`, `scripts/` | Tests and the build script, also TypeScript |
| `site/` | wordhoard.simonilincev.com |

## License and credits

The code is [MIT](LICENSE). The badge art, icon and sounds are reserved. [CREDITS.md](CREDITS.md) explains what that means for forks, along with the fonts and libraries Wordhoard uses.
