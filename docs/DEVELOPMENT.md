# Working on Wordhoard

## Use a separate journal

The Mac app, your own builds of it and the browser server all open the same journal, in `~/Library/Application Support/Wordhoard`. Before you try anything out, set `WORDS_HOME` to another folder.

For the Mac app, quit any copy that’s running, then

```sh
WORDS_HOME="$(mktemp -d)" desktop/build/Wordhoard.app/Contents/MacOS/Wordhoard
```

For the browser, with an empty journal on a separate port,

```sh
WORDS_HOME="$(mktemp -d)" npm start -- --port 7590
```

If you make the folder yourself, it has to be private (mode 700) and outside `public/`.

## What you need

- macOS 14 or later
- A full installation of Xcode 26 or later
- Node.js 24 with npm
- Python 3.9 or later, for the browser server and the Python tests

## Build

```sh
npm ci
desktop/build.sh       # compiles the TypeScript, then builds desktop/build/Wordhoard.app
```

Run `npm run watch` to rebuild as you edit `src/`, then reload the page. After a change to the Swift code, run `desktop/build.sh` again.

## Run it in a browser

On your own Mac you can also use the editor in a browser, through a small Python server. Double-click `Open Wordhoard.command`, or run `npm start` and open the full private link it prints.

The link includes a fresh key each time the server starts. Keep it private. The page removes the key from the address bar and verifies the journal. It keeps the key in the tab’s session storage and sends it with API requests to that server.

If a tab is waiting to reconnect, reopen the launcher. The old tab can get the new key from the new tab if both use the same browser origin. Wordhoard checks the journal’s ID before retrying a save. If you see **This is a different journal**, keep the original tab open. You can download your draft there or reopen the original journal and try again.

## Test

```sh
npm test                  # checks the types, then runs the TypeScript and Python tests
desktop/build.sh --test   # builds the Mac app and runs the Swift tests
```

Once you’ve built the Mac app, `npm test` also compares the Swift and Python stores on a shared set of requests.

## How it fits together

| Path | What it is |
| --- | --- |
| `src/` | The editor, journal, stats, badges and sounds in strict TypeScript |
| `public/` | The page, styles, fonts, badge art and sounds |
| `desktop/` | The Mac app uses AppKit, WKWebView and a native SQLite store served over `wordhoard://` with a loopback HTTP fallback |
| `server.py` | The Python server and SQLite store for browser use |
| `tests/`, `scripts/` | TypeScript and Python tests, build scripts and screenshot tools |
| `site/` | wordhoard.simonilincev.com |

## More

- [desktop/README.md](../desktop/README.md) covers how the page loads, backups, updates, checks to do by hand, and signing a release.
- [scripts/showcase/README.md](../scripts/showcase/README.md) makes the pictures in the README again.
- [CREDITS.md](../CREDITS.md) lists the fonts and libraries, and what you have to replace before you distribute a fork.
