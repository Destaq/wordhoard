import assert from 'node:assert/strict'
import test from 'node:test'
import './dom.mjs'
import { binary, load, readPdf } from './pdf-text.ts'
import { plain, readBook, readJournal } from '../src/book-content.ts'
import { bookPdf } from '../src/book-pdf.ts'
import type { Manuscript } from '../src/docx.ts'
import { hyphenator, namesFor, typeset } from '../src/language.ts'
import { paperbackFor, paperFor, type SizeName } from '../src/pdf-pages.ts'
import { readScript, scriptPdf } from '../src/script-pdf.ts'

const sentence = ['The orchard had been under glass for so long that the oldest trees no longer remembered wind.',
  'She wrote the number down, crossed it out, and wrote it again more slowly.', 'Nobody told her there was a time.',
  'He showed her the cistern, the boiler with its iron door, and the long bench of unremarkable seedlings that belonged to nobody in particular.']
const prose = (paragraphs: number) => Array.from({length:paragraphs}, (_, i) =>
  Array.from({length:1 + i * 5 % 7}, (_, n) => sentence[(i + n) % sentence.length]).join(' ')).join('\n\n')
const book = (chapters: Manuscript['chapters'], title = 'The Glass Orchard'): Manuscript => ({kind:'book', title, chapters})
const make = async (project: Manuscript, options: {size?: SizeName, author?: string, only?: number, locale?: string} = {}) =>
  readPdf((await bookPdf(readBook(project, options.only, options.locale ?? 'en-US'), {size:options.size ?? 'paperback', author:options.author, load})).file)

test('a book has a title page, contents, numbered chapters and running heads', async () => {
  const {pages, raw} = await make(book([{title:'Forty-One Panes', text:prose(60)}, {title:'The Boiler', text:prose(9)}]), {author:'Ada Nováková'})
  assert.deepEqual([pages[0]!.width, pages[0]!.height], [396, 612])
  assert.deepEqual(pages[0]!.lines.map(l => l.text), ['The Glass Orchard', 'Ada Nováková'])
  assert.equal(pages[1]!.text, '')
  const second = pages.findIndex((p, i) => i > 4 && p.lines[0]?.text === 'The Boiler' && p.lines[0].y < 500)
  assert.deepEqual(pages[2]!.lines.slice(0, 6).map(l => l.text), ['Contents', 'iii', 'Forty-One Panes', '1', 'The Boiler', String(second - 3)])
  // Chapters open without a running head and always show their page number.
  assert.equal(pages[4]!.lines[0]!.text, 'Forty-One Panes')
  assert.ok(pages[5]!.lines.some(l => l.text === 'The Glass Orchard' && l.y > 560), 'the left page names the book')
  assert.ok(pages[6]!.lines.some(l => l.text === 'Forty-One Panes' && l.y > 560), 'the right page names the chapter')
  assert.equal(pages[6]!.lines.at(-1)!.text, '3')
  assert.match(raw, /\/PageLabels<<\/Nums\[0<<\/S\/r>>4<<\/S\/D>>\]>>/)
  assert.match(raw, /\/Type\/Outlines/)
})

test('every font is embedded and the text can be copied', async () => {
  const text = 'Žluťoučký kůň **úpěl** *ďábelské* `ódy`. Office fjord Zażółć gęślą jaźń; Привіт, світе. Ελλάδα.'
  const {fonts, pages} = await make({kind:'story', title:'Straße', chapters:[{title:'', text}]})
  assert.equal(fonts.length, 4)
  for (const font of fonts) assert.ok(font.embedded && /^[A-Z]{6}\+/.test(font.name), font.name)
  assert.equal(pages.length, 1)
  const found = pages[0]!.lines.slice(1, -1).map(l => l.text.replaceAll('\xa0', ' ')).join(' ').replace(/[-\xad] ?(?=\p{Ll})/gu, '')
  assert.equal(found, 'Žluťoučký kůň úpěl ďábelské ódy. Office fjord Zażółć gęślą jaźń; Привіт, світе. Ελλάδα.')
})

test('no line of a paragraph stands alone and facing pages end together', async () => {
  const text = prose(900), {pages} = await make(book([{title:'One', text}]))
  // Paragraphs start on an indent, and the last line of one stops short.
  const body = pages.slice(2).map(p => p.lines.filter(l => l.y < 555 && l.y > 60).map(l => ({...l})))
  const full = body.slice(1, -1)
  assert.ok(full.length > 20)
  for (const [i, lines] of full.entries()) {
    const left = Math.min(...lines.map(l => l.x)), indented = (n: number) => lines[n]!.x > left + 8
    assert.ok(indented(0) || !indented(1), `page ${i + 2} starts with the last line of a paragraph`)
    const next = body[i + 2]!, edge = Math.min(...next.map(l => l.x))
    // A one-line paragraph may end a page, but the first line of a longer one may not.
    assert.ok(!indented(lines.length - 1) || next[0]!.x > edge + 8, `page ${i + 2} ends with the first line of a paragraph`)
  }
  // A few spreads can't match without leaving a line on its own.
  let spreads = 0, uneven = 0
  for (let i = 0; i + 1 < full.length; i += 2) {
    spreads++
    const gap = Math.abs(full[i]!.at(-1)!.y - full[i + 1]!.at(-1)!.y)
    assert.ok(gap < 29, `pages ${i + 2} and ${i + 3} are ${gap} points apart`)
    if (gap > 1) uneven++
  }
  assert.ok(uneven / spreads < .15, `${uneven} of ${spreads} spreads are uneven`)
})

test('the break before a titled scene goes to the next page with its heading', async () => {
  let breaks = 0
  for (let n = 1; n < 24; n++) {
    const text = '## Winter\n\n' + prose(n)
    const {pages} = await make({kind:'story', title:'Slow Sheep', chapters:[1, 2, 3, 4].map(() => ({title:'', text}))})
    for (const {lines} of pages) {
      const body = lines.filter(l => l.y > 60).map(l => l.text)
      for (const [i, line] of body.entries()) if (/^\*\s+\*\s+\*$/.test(line)) {
        breaks++
        assert.match(body[i + 1] ?? '', /winter/i, n + ' paragraphs')
        assert.ok(body.length > i + 3, n + ' paragraphs leave one line with the heading')
      }
    }
  }
  assert.equal(breaks, 69)
})

test('lines are justified, hyphenated and evenly spaced', async () => {
  const {pages, objects} = await make(book([{title:'One', text:prose(120)}]))
  const lines = pages.slice(1).flatMap(p => p.lines), broken = lines.filter(l => /[-\xad]$/.test(l.text))
  assert.ok(broken.length > 3 && broken.length < lines.length * .12, `${broken.length} of ${lines.length}`)
  const scales = objects.flatMap(o => o.bytes && !o.head.includes('/Subtype') ? Array.from(binary(o.bytes).matchAll(/([\d.]+) Tz/g), m => Number(m[1])) : [])
  assert.ok(scales.length > 100)
  // Letters never change width enough to notice.
  assert.ok(scales.every(s => s > 98 && s < 101.5), `${Math.min(...scales)} to ${Math.max(...scales)}`)
})

test('single texts, one-line stories, empty scenes and empty books all export', async () => {
  const one = await make({kind:'story', title:'One Line', chapters:[{title:'', text:'For sale: glasshouse, never warm.'}, {title:'', text:''}]})
  assert.deepEqual(one.pages.map(p => p.lines.map(l => l.text)), [['One Line', 'For sale: glasshouse, never warm.', '1']])
  assert.equal((await make(book([], ''))).pages.length, 2)
  assert.ok((await make(book([{title:'', text:''}, {title:'', text:'\n\n\n'}]))).pages.length > 1)
  const scenes = await make({kind:'story', title:'Two', chapters:[{title:'a', text:'One.'}, {title:'', text:''}, {title:'b', text:'Two.'}]})
  assert.equal(scenes.pages[0]!.lines.filter(l => /^\*\s*\*\s*\*$/.test(l.text)).length, 1)
  const excerpt = await make(book([{title:'North', text:'Snow.'}, {title:'South', text:'Sand.'}]), {only:1})
  assert.equal(excerpt.pages.length, 1)
  assert.match(excerpt.pages[0]!.text, /South[^]*Sand\./)
  assert.doesNotMatch(excerpt.pages[0]!.text, /Snow/)
})

test('formatting reaches the page', async () => {
  const text = 'Before.[^a]\n\n# Heading\n\n1. first\n2. second\n   - inner\n\n- [x] done\n\n> Quoted\n\n| A | B |\n|---|--:|\n| x | 7 |\n\n```\n  code  here\n```\n\n***\n\nSee [this](https://example.org/plan).\n\n[^a]: The *note*.'
  const {pages, raw} = await make(book([{title:'All', text}, {title:'Next', text:'More.'}])), all = pages.map(p => p.text).join('\n')
  for (const part of ['Heading', 'first', 'inner', 'done', 'Quoted', 'code  here', 'Notes', 'The note.']) assert.ok(all.includes(part), part)
  assert.match(raw, /\/URI\(https:\/\/example\.org\/plan\)/)
})

test('a word wider than the page is broken and long titles shrink', async () => {
  const long = 'Donaudampfschifffahrtsgesellschaft'
  const {pages} = await make(book([{title:'One', text:'x'.repeat(400) + ' https://address.org/' + 'a/'.repeat(120)}], 'Die ' + long))
  assert.ok(pages[0]!.lines.some(l => l.text.includes(long)), 'the title keeps its longest word whole')
  assert.equal(pages.slice(1).flatMap(p => p.lines).map(l => l.text).join('').match(/x/g)?.length, 400)
})

test('quotation marks, dashes and hyphens follow the language', async () => {
  const set = (text: string, language: string) => typeset([text], language)[0]
  assert.equal(set(`"I'm late," she said. 'Tis the '90s -- "wait..."`, 'en-US'), '“I’m late,” she said. ’Tis the ’90s — “wait…”')
  assert.equal(set('"Ahoj," řekl v lese.', 'cs'), '„Ahoj,“ řekl v\xa0lese.')
  assert.deepEqual(typeset(['He said "', 'no', '".'], 'en-US'), ['He said “', 'no', '”.'])
  assert.deepEqual(typeset([], 'en-US'), [])
  assert.deepEqual(typeset(['a\0b', 'c'], 'en-US'), ['ab', 'c'])
  const at = (word: string, breaks: number[]) => [0, ...breaks].map((from, i) => word.slice(from, breaks[i] ?? word.length)).join('-')
  assert.equal(at('unremarkable', (await hyphenator('en-US', load))('unremarkable')), 'un-re-mark-able')
  assert.equal(at('democratic', (await hyphenator('en-US', load))('democratic')), 'dem-o-cratic')
  assert.match(at('Straßenbahn', (await hyphenator('de', load))('Straßenbahn')), /^Stra-ßen-bahn$/)
  assert.deepEqual(namesFor('cs'), {contents:'Obsah', notes:'Poznámky'})
  assert.equal(readBook(book([{title:'', text:'Šla domů a řekla mu, že už to není možné, protože se stmívalo a on byl pořád pryč. '.repeat(5)}])).language, 'cs')
})

test('the page size starts from the region', () => {
  assert.deepEqual([paperbackFor('en-US'), paperFor('en-US'), paperbackFor('cs-CZ'), paperFor('en-GB')], ['paperback', 'letter', 'a5', 'a4'])
})

test('a journal has a chapter for each month and keeps each day’s notes', async () => {
  const journal = readJournal('Journal', [
    {month:'November 2026', heading:'Monday, November 30th, 2026', text:'Rain.[^1]\n\n[^1]: First.'},
    {month:'December 2026', heading:'Tuesday, December 1st, 2026', text:'Snow.[^1]\n\n[^1]: Second.'}], 'en-US')
  assert.deepEqual(journal.chapters.map(c => plain(c.title)), ['November 2026', 'December 2026'])
  assert.equal(journal.notes.length, 2)
  const all = readPdf((await bookPdf(journal, {size:'a5', load})).file).pages.map(p => p.text).join('\n')
  for (const part of ['Monday, November 30th, 2026', 'Snow.', 'First.', 'Second.']) assert.ok(all.includes(part), part)
})

test('a very long book is quick to set', async () => {
  const text = prose(260), started = performance.now()
  const result = await bookPdf(readBook(book(Array.from({length:20}, (_, i) => ({title:'Night ' + i, text})))), {size:'paperback', load})
  assert.ok(result.pages > 500, String(result.pages))
  assert.ok(performance.now() - started < 30_000)
})

test('scripts follow the standard page: 54 lines, continued speeches and numbers from page two', async () => {
  const speech = (n: number) => 'MARTA\n' + sentence.join(' ').repeat(n)
  const project: Manuscript = {kind:'script', title:'Glass', chapters:[{title:'Act One', text:'INT. GLASSHOUSE - NIGHT\n\n' +
    Array.from({length:12}, (_, i) => `${speech(1 + i % 3)}\n\nShe looks up.`).join('\n\n')}]}
  const {file, missing} = await scriptPdf(readScript(project), {size:'letter', author:'Ada', contact:['Ada', '12 Lake Street'], load}), {pages, fonts} = readPdf(file)
  assert.equal(missing, 0)
  assert.ok(fonts.every(f => f.embedded && /CourierPrime|Courier/i.test(f.name)), fonts.map(f => f.name).join())
  assert.match(pages[0]!.text, /GLASS[^]*Ada[^]*12 Lake Street/)
  assert.doesNotMatch(pages[1]!.text, /^1\.$/m)
  assert.match(pages[2]!.text, /^2\.$/m)
  const body = pages.slice(1)
  assert.ok(body.every(p => new Set(p.lines.map(l => Math.round(l.y))).size <= 56))
  const split = body.findIndex(p => p.text.includes('(MORE)'))
  assert.ok(split >= 0 && body[split + 1]!.text.includes("MARTA (CONT'D)"))
  const scene = body[0]!.lines.find(l => l.text.startsWith('INT.'))!, dialogue = body[0]!.lines.find(l => l.text.startsWith('The orchard'))!, name = body[0]!.lines.find(l => l.text === 'MARTA')!
  assert.deepEqual([scene.x, dialogue.x, name.x].map(x => Math.round(x / 7.2) / 10), [1.5, 2.5, 3.7])
})
