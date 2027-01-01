# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Wordhoard is for people who write novels or short stories and want to write every day. They can keep a journal or write morning pages alongside their fiction.

## Product Purpose

A writer who spends the morning on a chapter has already done the day’s writing. Wordhoard counts those words toward the same goal as a journal entry. The writer can pick up the manuscript again tomorrow or start with a blank daily page.

## Positioning

Wordhoard is free. Writers can work offline without an account or a subscription. Their writing stays on their Mac.

A writer revising a book can compare chapters in Stats. For example, they can check which chapter has the most dialogue, where a character disappears or how often a phrase turns up. Wordhoard calculates these figures locally.

## Operating Context

- The Mac app requires macOS 14 or later. It uses Swift and AppKit to display the web app in a WKWebView. The download is at wordhoard.simonilincev.com.
- Writers can also run the web app in a browser with the local Python server (`server.py`).
- Both versions use `~/Library/Application Support/Wordhoard` by default. The database and backups are unencrypted. Full backups include earlier versions and the daily goal.
- Wordhoard imports Word, OpenDocument, RTF, Markdown and Fountain files, Google Docs downloaded as Word or web pages, its own backups and monthly plain-text journals with `ENTRY` separators. It keeps headings, lists, bold, italics and highlights when pasting from Google Docs or Word.

## Capabilities and Constraints

- The daily goal starts at 750 words. Writers can change it, check their streak on the calendar or set a sprint timer. Prompts and focus mode are optional. Reading mode shows the same page with nothing to change by accident.
- Each manuscript is one scrolling page. The outline lists chapters and scenes and marks the one on screen. Library search covers journal entries and manuscripts. ⌘ Shift F searches every scene of the open manuscript, or the whole journal from a journal day.
- The editor shows bold and italics as you type and hides the asterisks. Headings, quotes and scene breaks appear in place.
- Stats covers the whole library, daily habits and a book’s growth. The Craft report shows sentence rhythm, readability, tone and style flags for a manuscript or chapter.
- Writers can check progress and earned dates for 68 illustrated badges. They can save a profile as a PNG or a standalone HTML page.
- Background sounds include rain, a fireplace, ocean, forest, night, café and brown noise. The music includes six-minute piano, ambient and lo-fi tracks.
- The paper themes are White, Parchment and Night.
- Keep the app free of tracking, social features and automated writing tools. Keep the app local, with no hosted backend. Use free hosting for the static site.
- Distribute the signed and notarized Mac app as a disk image on GitHub Releases. Cloudflare serves the website.
- The code is under the MIT license. The badge art, icon and sounds are reserved.

## Brand Commitments

The name comes from the Old English *wordhord*, a store of words.

The icon shows a sleeping dragon curled around a stack of books (`desktop/icon-1024.png`). The badges look like illustrations in a field guide (`public/collection*.webp`). The app uses a deep green accent on paper. Its typefaces are Wordhoard Serif, Wordhoard Soft Serif and DM Sans. The first two are Source Serif 4 and Lora with fewer characters, renamed because their licenses ask for it.

## Evidence on Hand

Use the app, badge illustrations and icon. For screenshots, use invented journal entries and the sample manuscripts *The Glass Orchard*, *Getting the Mail* and *Lost Property*. Keep real writing out of screenshots and copy.

There are no testimonials, user figures, press quotes, ratings or download counts to cite.

## Product Principles

1. Keep the writer’s work on their own machine.
2. Give the page most of the screen. Let writers open stats, badges and sound controls when they want them.
3. Mark progress without scolding anyone for a missed day.
4. A 100,000-word novel should feel as fast as a 750-word entry.
5. Keep running costs at zero so the app can stay free.

## Accessibility & Inclusion

Use real buttons and labels. Check keyboard access in all three themes and make sure each view works at widths of 375 px and up.
