import assert from 'node:assert/strict'
import test from 'node:test'
import './dom.mjs'
import { binary, load, readPdf } from './pdf-text.ts'
import { plain, readBook, readEntry, readJournal } from '../src/book-content.ts'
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

const entry = async (title: string, text: string, size: SizeName = 'letter') =>
  readPdf((await bookPdf(readEntry('Saturday, December 26th, 2026', title, text, 'en-US'), {plain:true, size, load})).file)

test('an entry is on ordinary pages under its date and title', async () => {
  const {pages, raw} = await entry('Part 2: Low tide', 'The harbour was quiet.')
  assert.deepEqual(pages.map(p => p.lines.map(l => l.text)), [['Saturday, December 26th, 2026', 'Part 2: Low tide', 'The harbour was quiet.']])
  assert.deepEqual([pages[0]!.width, pages[0]!.height], [612, 792])
  assert.ok(pages[0]!.lines[0]!.y > 680, 'at the top of the page')
  assert.match(raw, /\/PageLayout\/OneColumn/)
  // Without a title of its own, the date is the title and isn't repeated.
  assert.deepEqual((await entry('', 'Fog.', 'a4')).pages.map(p => [p.width, ...p.lines.map(l => l.text)]), [[595.28, 'Saturday, December 26th, 2026', 'Fog.']])

  const long = (await entry('Low tide', prose(90))).pages, body = (page: typeof long[number]) => page.lines.filter(l => l.y > 80 && l.y < 700)
  assert.ok(long.length > 5)
  // Every page has the same margins, and later ones say which day they're from.
  const lefts = long.map(p => Math.min(...body(p).map(l => l.x)))
  assert.ok(lefts.every(x => Math.abs(x - lefts[0]!) < 1), lefts.join())
  for (const [i, page] of long.entries()) {
    assert.equal(page.lines.some(l => l.text === 'Saturday, December 26th, 2026 · Low tide'), i > 0)
    assert.equal(page.lines.at(-1)!.text, String(i + 1))
  }
})

test('nothing written is left out of an entry’s PDF', async () => {
  const words = Array.from({length:6000}, (_, i) => 'word' + i), rest = 'The *quay*.[^a]\nA second line.\n\n| Boat | Paint |\n|---|--:|\n| Heron | blue |\n| Auk |\n\n' +
    '- [x] rope\n  1. tar\n\n> Said nobody.\n\n```\n  knots = 4\n```\n\n![A sketch of the slip](https://example.org/a.png) <!-- typed --> <u>raw</u>\n\n' +
    'https://example.org/' + 'tide'.repeat(80) + 'end\n\nLast words.\n\n[^a]: At *dawn*.\n[^b]: Never mentioned.'
  const {pages} = await entry('Low tide', words.join(' ') + '\n\n' + rest)
  const all = pages.map(p => p.lines.map(l => l.text).join('\n')).join('\n').replaceAll('\xad', '').replace(/-\n/g, ''), joined = all.replace(/\s+/g, '')
  const seen = new Set(joined.match(/word\d+/g)), missing = words.filter(word => !joined.includes(word))
  assert.ok(seen.size > 5900)
  // A word at the foot of a page can go on after the number and running head.
  assert.ok(missing.length < pages.length, missing.join())
  for (const part of ['quay', 'A second line.', 'Boat', 'Paint', 'Heron', 'blue', 'Auk', 'rope', 'tar', 'Said nobody.', 'knots = 4', 'A sketch of the slip', 'typed', 'raw', 'Last words.', 'Notes', 'At dawn.', 'Never mentioned.'])
    assert.ok(all.includes(part), part)
  assert.ok(joined.includes('tide'.repeat(80) + 'end'))
  // What the typeface lacks is drawn, and counted if even that fails.
  const text = '日記 العربية עברית 한국어 🐑', drawn: string[] = [], day = readEntry('Saturday', '', text, 'en-US')
  const draw = (text: string) => { drawn.push(text); return {width:200, left:0, bottom:0, columns:8, rows:1, ink:new Uint8Array(1)} }
  assert.equal((await bookPdf(day, {plain:true, size:'a4', load, draw})).missing, 0)
  assert.ok(['日', '🐑'].every(letter => drawn.join('').includes(letter)), drawn.join())
  const without = await bookPdf(day, {plain:true, size:'a4', load})
  assert.ok(without.missing > 0)
  assert.match(readPdf(without.file).pages[0]!.text, /日記.*🐑/)
  // The notes of an entry have their heading in its language.
  for (const [text, notes] of [['הפרדס היה מתחת לזכוכית[^1].\n\n[^1]: זמן רב.', 'הערות'], ['كان البستان تحت الزجاج[^1].\n\n[^1]: منذ زمن.', 'ملاحظات']] as const) {
    drawn.length = 0
    const {file} = await bookPdf(readEntry('2026-12-26', '', text, 'en-US'), {plain:true, size:'a4', load, draw})
    assert.ok(drawn.includes(notes), drawn.join())
    assert.ok(!readPdf(file).pages[0]!.text.includes('Notes'))
  }
})

test('the PDF keeps every address as it was typed, and prints the title like the text', async () => {
  const typed = [`http://a.org/new--plan/it's?q="z"&n=1...2`, `https://b.org/a'b--c`, 'www.c.org/one--two', 'mara--vane@d.org']
  const text = `"See ${typed[0]} now," she said -- ${typed[2]}, ${typed[3]} and <${typed[1]}>. [Ivo's "plan"](http://e.org/a--b) isn't "it".`
  const {pages, raw} = await entry(`Ivo's "new" boat`, text), all = pages.map(p => p.lines.map(l => l.text).join('')).join('')
  for (const address of typed) assert.ok(all.includes(address), address + ' in ' + all)
  for (const part of ['“See ', 'now,” she said — ', 'Ivo’s “plan” isn’t “it”.', 'Ivo’s “new” boat']) assert.ok(all.includes(part), part + ' in ' + all)
  assert.match(raw, /\/URI\(http:\/\/e\.org\/a--b\)/)
  assert.deepEqual(typeset(['"See http://a.org/it\'s"--she said "no"...'], 'en-US'), ['“See http://a.org/it\'s”—she said “no”…'])
  // Looking for them stays quick in a long text without spaces.
  const started = performance.now()
  typeset(["a.b-c'd".repeat(30_000)], 'en-US')
  assert.ok(performance.now() - started < 5000)
  // Nor does a line end inside one with a hyphen that isn't in it.
  const long = 'http://harbourauthority.org/extraordinary/tidetables/december'
  for (let n = 1; n < 12; n++) {
    const lines = (await entry('', 'The tide ' + 'went '.repeat(n) + long + ' and it stayed out until the boats came back in the evening.')).pages[0]!.lines
    assert.ok(lines.map(l => l.text).join('').includes(long), lines.map(l => l.text).join('\n'))
  }
  const month = readJournal('Journal', [{month:'December 2026', heading:`Tuesday · Ivo's "new" boat`, text:'Fog.'}], 'en-US').chapters[0]!.blocks[0]!
  assert.equal(month.kind === 'heading' && plain(month.spans), 'Tuesday · Ivo’s “new” boat')
})

test('a journal on ordinary pages has no cover, and starts each month at the top', async () => {
  const days = [['November 2026', 'Monday, November 30th, 2026 · Rain'], ['December 2026', 'Tuesday, December 1st, 2026']] as const
  const read = (some: typeof days[number][]) => readJournal('Journal', some.map(([month, heading], i) => ({month, heading, text:`Day ${i}.[^1]\n\n[^1]: Note ${i}.`})), 'en-US')
  const two = readPdf((await bookPdf(read([...days]), {plain:true, size:'letter', load})).file).pages.map(p => p.lines.map(l => l.text))
  assert.deepEqual(two, [['November 2026', days[0][1], 'Day 0.1', '1'], ['December 2026', days[1][1], 'Day 1.2', '2'], ['Notes', 'Note 0.', '1.', 'Note 1.', '2.', '3']])
  const one = readPdf((await bookPdf(read([days[1]]), {plain:true, size:'letter', load})).file).pages.map(p => p.lines.map(l => l.text))
  assert.deepEqual(one, [['December 2026', days[1][1], 'Day 0.1', 'Notes', 'Note 0.', '1.']])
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

test('an act heading goes to the next page with the first scene below it', async () => {
  for (const gap of [44, 45, 46, 47, 48, 49, 50, 51]) {
    const text = Array.from({length:gap}, () => 'Rain.').join('\n') + '\n\nACT TWO\n\nSCENE 1\n\nNight falls.'
    const {pages} = readPdf((await scriptPdf(readScript({kind:'script', title:'Glass', chapters:[{title:'', text}]}), {size:'letter', load})).file)
    const at = (words: string) => pages.findIndex(p => p.lines.some(l => l.text === words))
    assert.deepEqual([at('ACT TWO'), at('SCENE 1')], [at('Night falls.'), at('Night falls.')], String(gap))
  }
})

test('a plan with nothing but scene headings fills its pages', async () => {
  const pages = async (heading: (n: number) => string) => {
    const text = Array.from({length:60}, (_, i) => heading(i + 1)).join('\n\n')
    return (await scriptPdf(readScript({kind:'script', title:'Glass', chapters:[{title:'', text}]}), {size:'letter', load})).pages
  }
  const film = await pages(n => `INT. ROOM ${n} - DAY`)
  assert.deepEqual([await pages(n => 'SCENE ' + n), await pages(n => 'ACT ' + n), await pages(n => n % 2 ? 'ACT ' + n : 'SCENE 1')], [film, film, film])
})
