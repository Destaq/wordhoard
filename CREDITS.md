# Credits

Wordhoard bundles a few things made by other people. Thank you to all of them.

## License

Wordhoard's source code is released under the [MIT License](LICENSE).

The artwork and audio are not covered by it. The badge illustrations (`public/collection*.png`), the dragon emblem, app icon and favicons (`public/emblem.png`, `public/favicon*`, `public/apple-touch-icon.png`, `desktop/icon-1024.png`) and the sounds in `public/sounds/` are © 2026 Simon Ilincev, all rights reserved. You're welcome to build and run Wordhoard from this repository with them, but not to reuse them elsewhere or ship them in another app, including a fork you distribute: swap in your own art and sounds first.

The fonts and libraries below keep their own licenses.

## Libraries

| | License | |
|---|---|---|
| [marked](https://github.com/markedjs/marked) 18.4 | MIT | `public/licenses/marked-LICENSE.txt` |
| [DOMPurify](https://github.com/cure53/DOMPurify) 3.5, by Cure53 | Apache 2.0 or MPL 2.0 | `public/licenses/dompurify-LICENSE.txt` |
| [entities](https://github.com/fb55/entities) 7.0, by Felix Böhm | BSD 2-Clause | `public/licenses/entities-LICENSE.txt` |
| [Lucide](https://lucide.dev) icons | ISC | `public/licenses/lucide-static-LICENSE.txt` |

## Fonts

All three are under the [SIL Open Font License 1.1](https://openfontlicense.org), with their license texts next to the font files in `public/fonts/`.

- [Source Serif 4](https://github.com/adobe-fonts/source-serif), by Adobe
- [Lora](https://github.com/cyrealtype/Lora-Cyrillic), by Cyreal (Reserved Font Name "Lora")
- [DM Sans](https://github.com/googlefonts/dm-fonts), by Colophon Foundry

## Words

- The stop-word list in `src/flow/nlp-wordlists.ts` is the English list from [NLTK](https://www.nltk.org).
- The epigraphs in `src/flow/epigraphs.ts` are short quotations, each credited to its author where it appears.
- The other word lists used for statistics (`src/lexicon/`) were written for Wordhoard.

## Art and sound

- The badge illustrations, the app icon and the screenshots' sample writing were made for Wordhoard, the illustrations with OpenAI's image model.
- The rain, fireplace, ocean, forest, night and café recordings and the piano, ambient and lo-fi music were generated for Wordhoard with [ElevenLabs](https://elevenlabs.io) under a paid plan that includes a commercial license.

## Inspiration

Julia Cameron's morning pages inspired Wordhoard's daily writing practice.
