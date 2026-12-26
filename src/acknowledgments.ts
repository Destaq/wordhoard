import { host } from './host.ts'
import { popup } from './ui.ts'

// Everything in the app that somebody else made. tests/acknowledgments.test.ts
// fails when a font, a library or a license is missing here.
// raw: notes whose own line breaks matter.
interface Part { name: string, by: string, use: string, license: string, file: string, raw?: true }
const ofl = 'SIL Open Font License 1.1'
export const parts: Record<string, Part[]> = {
  Typefaces: [
    {name:'Source Serif 4', by:'Adobe', use:'The Serif typeface. Our version has fewer characters and is called Wordhoard Serif.', license:ofl, file:'fonts/source-serif-4-LICENSE.txt'},
    {name:'Lora', by:'Cyreal', use:'The Soft serif typeface. Our version has fewer characters and is called Wordhoard Soft Serif.', license:ofl, file:'fonts/lora-LICENSE.txt'},
    {name:'DM Sans', by:'Colophon Foundry', use:'The Sans serif typeface, also used for buttons and menus.', license:ofl, file:'fonts/dm-sans-LICENSE.txt'},
    {name:'EB Garamond', by:'Georg Duffner and Octavio Pardo', use:'Used for text in exported books.', license:ofl, file:'fonts/book/EBGaramond-LICENSE.txt'},
    {name:'Courier Prime', by:'Alan Dague-Greene', use:'Used for text in exported scripts.', license:ofl, file:'fonts/book/courier-prime-LICENSE.txt'},
  ],
  'Code and icons': [
    {name:'Lucide', by:'the Lucide contributors', use:'The icons on buttons.', license:'ISC and MIT licenses', file:'licenses/lucide-static-LICENSE.txt'},
    {name:'marked', by:'Christopher Jeffrey and MarkedJS', use:'Reads the Markdown you type.', license:'MIT License', file:'licenses/marked-LICENSE.txt'},
    {name:'DOMPurify', by:'Cure53', use:'Removes anything unsafe from text before it’s shown.', license:'Apache License 2.0 or Mozilla Public License 2.0', file:'licenses/dompurify-LICENSE.txt'},
    {name:'entities', by:'Felix Böhm', use:'Turns codes in imported text back into letters.', license:'BSD 2-Clause License', file:'licenses/entities-LICENSE.txt'},
  ],
  Words: [
    {name:'hyph-utf8', by:'the TeX hyphenation project', use:'Tells Wordhoard where to break words at the end of a line in exported books, in 15 languages.', license:'A different license for each language', file:'hyphen/LICENSE.txt', raw:true},
  ],
}

// These files are wrapped for a wide window. Join the lines again, so they fit
// a phone too, but leave lists and short lines alone.
export const reflow = (text: string) => text.replace(/\r/g, '').replace(/^ {9,}/gm, '').replace(/^[-=]{10,}$/gm, '')
  .replace(/(.{56,})\n[ \t]*(?=[^\s\-*=#])/g, '$1 ').replace(/\n{3,}/g, '\n\n').trim()

export function acknowledgments() {
  popup('Acknowledgments', `<p>Wordhoard uses work that other people made and let everyone use. Open a name to read its license.</p>
    ${Object.entries(parts).map(([title, list]) => `<h3>${title}</h3>${list.map(({name, by, use, license, file}) =>
      `<details class="license" data-file="${file}"><summary><span><strong>${name}</strong> by ${by}<small>${use}</small></span></summary>
        <p class="hint">${license}</p><div class="license-text"></div></details>`).join('')}`).join('')}
    <p>The lists of words behind the stats were written for Wordhoard.</p>
    <h3>Pictures${host.can.sounds ? ' and sound' : ''}</h3>
    <p>The badge pictures and the app icon were made with OpenAI’s image model.${host.can.sounds ? ' The background sounds and the music were made with ElevenLabs.' : ''}</p>`, true)
  const raw = new Set(Object.values(parts).flat().filter(part => part.raw).map(part => part.file))
  for (const box of document.querySelectorAll<HTMLDetailsElement>('#modal .license')) box.ontoggle = async () => {
    const text = box.querySelector('.license-text'), file = box.dataset.file ?? ''
    if (!box.open || !text || box.dataset.read) return
    try {
      // These come with the app, so they open without a connection.
      const reply = await fetch('/' + file)
      if (!reply.ok) throw Error()
      const found = await reply.text()
      text.textContent = raw.has(file) ? found : reflow(found)
      box.dataset.read = 'yes'
    } catch {
      text.textContent = 'Couldn’t open this license. Close it and try again.'
    }
  }
}
