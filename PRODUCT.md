# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Fiction writers, novelists and short-story writers, who want to write every day and keep their manuscripts in one private place. Journaling and morning pages are a side benefit, not the lead.

## Product Purpose

Wordhoard is a quiet place to write every day: a daily page with a word goal, a manuscript editor for books and stories, and statistics about the writing itself. It exists so a writer can keep a daily habit and work on real manuscripts without an account, a subscription or anyone else's server. Success is a writer who opens it every day and keeps going.

## Positioning

Everything stays on the writer's own Mac: no account, no cloud, no subscription, no AI, no tracking. The daily practice and the manuscripts live in the same app, and the statistics read the prose itself (cast, dialogue, tone by chapter, sentence rhythm, readability, style flags), not just word counts. It is free, and the code will be open source.

## Operating Context

- A native Mac app (macOS 14 or later), downloaded from wordhoard.simonilincev.com. The app is a Swift/AppKit shell around the web app in a WKWebView.
- It also runs in a browser from a small local server (`server.py`) on the writer's own machine.
- Both versions store the journal in `~/Library/Application Support/Wordhoard` by default.
- Writers can import a plain-text journal export (one file per month, entries separated by ENTRY lines), Markdown files or a Wordhoard backup. They can also paste from Google Docs or Word (italics and bold are kept).
- Daily rituals it supports: a word goal (750 by default), streaks, writing sprints, prompts, ambient sound and music while writing, focus mode, and badges for milestones.

## Capabilities and Constraints

- Daily pages with a calendar, streaks and a word goal; books with chapters and short stories with scenes; search and browsing across all past writing.
- Live formatting while writing: italics and bold show as formatting and never as asterisks; headings, quotes and scene breaks render in place.
- Stats: an overview of all writing, daily habit charts, and a Craft report per manuscript or chapter.
- 59 badges, each illustrated, with progress and earned dates; a shareable profile exported as a PNG card or a standalone HTML page (no server).
- Recorded ambience (rain, fireplace, ocean, forest, night, café), brown noise, and six-minute piano, ambient and lo-fi pieces.
- Themes: White, Parchment and Night.
- Constraints: no social features, no hosted backend and no running costs (free tiers only), no AI features, no analytics. The writer's text never leaves their Mac.
- Distribution: a zip of the signed and notarized Mac app attached to the repository's GitHub releases; the website is static and served by Cloudflare.
- Open decisions: the license (the repository is private for now and will be published soon), and whether the name stays "Wordhoard" given an unrelated iOS vocabulary app with the same name.

## Brand Commitments

- Wordhoard takes its name from the Old English *wordhord*, a store of words. Avoid the previous brand in the product, repository and website except where required for compatibility.
- Assets: the app icon (a small sleeping dragon curled around a stack of books, `desktop/icon-1024.png`) and the badge illustrations in a naturalist storybook-plate style (`public/collection*.png`).
- The app's own look: calm ink on paper, a deep green accent, Source Serif 4, Lora and DM Sans.

## Evidence on Hand

- The app itself, screenshots taken from sample writing (a sample book, *The Glass Orchard*, and a sample story, *Slow Sheep*), the badge art and the icon.
- No testimonials, user numbers, press, ratings or download counts exist. Never invent them.
- Never show anyone's real journal or manuscripts in screenshots or copy.

## Product Principles

1. The writing is private by default and by design: it stays on the writer's machine.
2. The page comes first. Everything else (stats, badges, sound) waits quietly until asked for.
3. Reward the habit gently: progress and milestones, never guilt.
4. Respect long work: a 100,000-word novel must feel as fast as a 750-word morning.
5. Cost nothing to run, so it can stay free.

## Accessibility & Inclusion

Real buttons and labels throughout, keyboard use, and every view working in all three themes and from 375 px wide.
