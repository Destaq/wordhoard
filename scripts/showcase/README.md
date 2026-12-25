# Pictures for the README

One command makes all of them:

```sh
npm ci
scripts/showcase/make.sh
```

You need Node 24, Python 3.9 or later, Google Chrome, and `cwebp`, `img2webp` and `pdftoppm` (`brew install webp poppler`). It takes a few minutes. The pictures go to `docs/readme/`, except `docs/social-preview.png`, which has to be uploaded by hand under Settings → Social preview on GitHub.

Your own journal isn't touched. Each round starts the server on port 7582 with a new, empty journal in a temporary folder and fills it with the invented writing in `seed.py`. If the port is taken, set `PORT`. To use another Chromium, set `CHROME` to its program file.

| File | What it does |
|---|---|
| `make.sh` | Builds the app, then runs the rest in order |
| `seed.py` | Writes about 190 journal days with gaps between them, a novel that grew over the same eight months and two short stories. Today is 34 words short of 750, and the novel 34 words short of 100,000 |
| `capture.mjs` | Opens the app, types a few sentences into the novel and photographs it. It also exports the novel as a PDF. The 34 words it types make today’s 750 and the novel’s 100,000, so every picture and the animation tell the same story |
| `compose.mjs` | Puts the photographs in a window frame and saves the pictures |
| `browser.mjs` | Starts Chrome and talks to it |

The photographs are of the real app, running in Chrome. `compose.mjs` draws the title bar and the three buttons around them to match the window on the Mac. The pages of Stats start at their tabs, or further down, and stop where a section ends. The two tables are scrolled to the chapters you see, and the names to the chapters without Tom. The picture of the long page leaves out some empty paper on the right. The twelve badges are lined up next to each other here, and on the Badges page they're in different sections. They, Stats and the long page have a second picture for phones, taken in a narrower window. The app itself leaves out the strips of sentence lengths there. The front window of the first picture is 30 pixels shorter than the Mac allows. Nothing else is changed.

Only the parts of the novel you can read in the pictures are really written. The rest is the same sentences shuffled, so that Stats has a whole book to count. Don't let a picture show it.

To change a frame or a caption without photographing everything again, pass the folder that `make.sh` printed, then `only`, then the pictures you want:

```sh
scripts/showcase/make.sh /path/to/folder only hero badges
```

The names are `download`, `hero`, `goal`, `book`, `overview`, `daily`, `growth`, `craft`, `cast`, `badges`, `pages`, `paper` and `social`.

Things to look at before you commit:

- The dates in the pictures are today's. Early in a month the calendar is nearly empty, so the second half of a month looks better.
- The calendar in the first picture should have a pale day and some plain ones as well as checks, and today should have a check.
- Both windows in the first picture should say 750 words, and so should the end of the animation. If you change what `capture.mjs` types or today's journal page, change the 530 in `seed.py` to match.
- The README and its descriptions of the pictures repeat numbers from Stats and from the badges, and say that the day on the Daily page is a Saturday with eleven hours off. All of these change with the date, so compare them.
- `goal.webp` and `goal-night.webp` should each stay around 300 KB.
- The castle in the animation is dated today on the picture of the badges too. Leave out other badges for one manuscript, such as Cartographer: the app doesn’t know when an imported book earned them, so they’d all say today.
- “The Hill Road” and “Winter Pruning” have to face each other in the PDF. `compose.mjs` stops if they don't. Changing the length of an earlier chapter can move them. If it does, try another `random.seed` for the chapters. `seed.py` stops if the novel can’t be brought to 100,000 words, and says what to change.
- “Lena”, “The Cold Frame” and “Barney” never use Tom's name. That is what the picture of the table shows.
