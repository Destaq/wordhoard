// Writing that comes in from a file, and documents that go out.
import assert from 'node:assert/strict'
import test from 'node:test'
import './dom.mjs'
import { load, readPdf, readZip } from './pdf-text.ts'
import { click, get, openApp, tick } from './app-dom.ts'
import { readBook, readEntry, readJournal } from '../src/book-content.ts'
import { bookPdf } from '../src/book-pdf.ts'
import { entryDocx, prepareScript, prepareSubmission, type Manuscript } from '../src/docx.ts'
import { bookEpub, scriptEpub } from '../src/epub.ts'
import { blankEntry, dailyCount, fullDate, iso, shift } from '../src/journal.ts'
import { manuscript } from '../src/manuscript.ts'
import { useQuotes } from '../src/quotes.ts'
import { readScript, scriptPdf } from '../src/script-pdf.ts'
import { exportBackup, exportText, parseFile } from '../src/transfer.ts'
import type { Entry, ImportRequest } from '../src/types.ts'

const details = {legalName:'Ada Hill', byline:'', address:'', phone:'', email:'', website:'', membership:'', paper:'US Letter', font:'Times New Roman'} as const
const mixed = `"It's **'fine'**," she said. “Can’t \`it's\` wait?”[^it's] He is 6'2" tall. [Anna's](http://a.org/it's)\n\n[^it's]: "Ivo's"`
const part = (file: Uint8Array, name: string) => {
  const {files} = readZip(file), text = files.get(name)
  assert.ok(text, Array.from(files.keys()).join())
  return text.replace(/<w:tab\/>/g, ' ').replace(/<[^>]+>/g, '').replaceAll('&quot;', '"').replace(/&(?:apos|#39);/g, "'")
}
const word = (file: Uint8Array) => part(file, 'word/document.xml')

test('a Word document has one kind of quotes, and Markdown the exact text', t => {
  t.after(() => useQuotes(undefined))
  const book: Manuscript = {kind:'book', title:`Anna's`, chapters:[{title:`Ivo's`, text:mixed}, {title:'', text:'“Fine.”'}]}, saved = structuredClone(book)
  for (const [settings, body] of [
    [{on:true}, `“It’s ‘fine’,” she said. “Can’t it's wait?”`], [undefined, `“It’s ‘fine’,” she said. “Can’t it's wait?”`],
    [{on:false}, `"It's 'fine'," she said. "Can't it's wait?"`],
  ] as const) {
    useQuotes(settings)
    const work = prepareSubmission(book), text = word(work.docx(details)), curly = settings?.on !== false
    assert.ok(text.includes(body), text)
    assert.ok(text.includes(`He is 6'2" tall. ` + (curly ? 'Anna’s' : `Anna's`)), text)
    for (const words of curly ? ['Ivo’s', '“Fine.”', '“Ivo’s”'] : [`Ivo's`, '"Fine."', `"Ivo's"`]) assert.ok(text.includes(words), words)
    assert.equal(work.markdown, manuscript(book))
    assert.ok(work.markdown.includes(mixed.split('\n')[0]!.replaceAll(`[^it's]`, '')) || work.markdown.includes(`"It's **'fine'**," she said. “Can’t`))
    assert.ok(word(prepareSubmission(book, 0).docx(details)).includes(body))
    const day = word(entryDocx({title:`Zoe's`, date:'Tuesday', text:mixed}, 'A4'))
    assert.ok(day.includes(body), day)
    assert.ok(day.includes(curly ? 'Zoe’s' : `Zoe's`), day)
  }
  assert.deepEqual(book, saved)
})

test('a script has one kind of quotes on paper, and Fountain the exact text', async t => {
  t.after(() => useQuotes(undefined))
  useQuotes({on:true})
  const play: Manuscript = {kind:'script', title:`Ivo's`, chapters:[{title:'', text:`INT. BARN - DAY\n\nIt's "late". He’s 6'2".\n\nANNE (CONT'D)\nI can't.`}]}
  const work = prepareScript(play), text = word(work.docx(details))
  for (const words of [`It’s “late”. He’s 6'2".`, `ANNE (CONT'D)`, 'I can’t.', 'IVO’S']) assert.ok(text.includes(words), words + ' in ' + text)
  assert.ok(work.fountain().includes(`It's "late". He’s 6'2".`))
  const pdf = readPdf((await scriptPdf(readScript(play), {size:'letter', load})).file).pages.map(p => p.text).join('\n')
  assert.ok(pdf.includes('It’s “late”.'), pdf)
  assert.ok(pdf.includes('I can’t.'), pdf)
  const epub = Array.from(readZip(await scriptEpub(readScript(play))).files.values()).join('')
  assert.ok(epub.includes('It’s “late”.'))
})

test('a printed book and an ePub always have curly quotes, also in notes', async t => {
  t.after(() => useQuotes(undefined))
  for (const settings of [{on:true}, {on:false}, undefined]) {
    useQuotes(settings)
    const book = readBook({kind:'book', title:`Ivo's`, chapters:[{title:`Anna's`, text:mixed}]}, undefined, 'en-US')
    const days = readJournal('Journal', [{month:'December 2026', heading:`Tuesday · Ivo's`, text:mixed}], 'en-US')
    const day = readEntry('Tuesday', `Ivo's`, mixed, 'en-US')
    for (const read of [book, days, day]) {
      const pdf = readPdf((await bookPdf(read, {size:'a4', load})).file).pages.map(p => p.lines.map(l => l.text).join(' ')).join(' ').replace(/\s+/g, ' ')
      const epub = Array.from(readZip(await bookEpub(read)).files.values()).join('').replace(/<[^>]+>/g, '')
      for (const text of [pdf, epub]) for (const words of ['“It’s ‘fine’,” she said.', '“Can’t', '6′2″', 'Anna’s', '“Ivo’s”']) assert.ok(text.includes(words), words + ' in ' + text)
    }
  }
})

test('an address in quotes is the same link in a book', t => {
  t.after(() => useQuotes(undefined))
  useQuotes({on:true})
  const links = (text: string) => readEntry('Tuesday', '', text, 'en-US').chapters[0]!.blocks.flatMap(block => 'spans' in block ? block.spans : [])
  for (const [text, before, after] of [
    ['He wrote "see https://example.com/page" to me.', 'He wrote “see ', '” to me.'],
    ['"https://example.com/page," she said', '“', ',” she said'], [`See 'https://example.com/page'.`, 'See ‘', '’.'],
  ] as const) {
    const spans = links(text)
    assert.equal(spans.map(s => s.text).join(''), before + 'https://example.com/page' + after)
    assert.ok(spans.some(s => s.text === 'https://example.com/page'))
  }
  assert.equal(links(`Mail o'neil@example.com, she's in.`).map(s => s.text).join(''), `Mail o'neil@example.com, she’s in.`)
})

test('an import gets the quotes the writer types, and a backup comes back exactly', async t => {
  const today = iso(), dates = [1, 2, 3].map(n => shift(today, -n)), note = `"It's late," she said. 'Go.' \`it's\` 6'2"`, own = '“It’s late,” she said. ‘Go.’ `it\'s` 6\'2"'
  // One day came from the same file before, with its own quotes.
  const old = parseFile('journal.txt', exportText([{...blankEntry(dates[2]!), text:note}]), today)[0]!
  Reflect.deleteProperty(old, 'plainText')
  const {days} = await openApp(t, [{...blankEntry(today), revision:1}, {...old, revision:1}], [])
  t.after(() => useQuotes(undefined))
  useQuotes({on:true})
  const sent: Entry[][] = [], reply = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    if (!String(url).endsWith('/import')) return reply(url, init)
    const {entries} = JSON.parse(String(init?.body)) as ImportRequest, fresh = entries.filter(e => !days.has(e.date))
    sent.push(entries)
    for (const {plainText, ...entry} of fresh) days.set(entry.date, {...entry, revision:1})
    return Response.json({imported:fresh.length, skipped:entries.length - fresh.length, projectsImported:0, projectsSkipped:0})
  }
  t.after(() => { globalThis.fetch = reply })
  const bring = async (name: string, data: string) => {
    get<HTMLDialogElement>('#modal').close?.()
    document.querySelector('#modal')?.replaceChildren()
    await click('[data-go=settings]')
    await tick(6)
    await click('[data-action=import]')
    const file = get<HTMLInputElement>('#file')
    Object.defineProperty(file, 'files', {value:[new File([data], name)], configurable:true})
    file.dispatchEvent(new window.Event('change'))
    for (let i = 0; i < 200 && !document.querySelector('[data-action=do-import]'); i++) await tick(1)
    const skipped = get('#import-result').textContent, before = sent.length
    await click('[data-action=do-import]')
    for (let i = 0; i < 400 && !(sent.length > before && /matched/.test(document.body.textContent)); i++) await tick(1)
    const found = document.body.textContent
    return {skipped, result:found.slice(found.indexOf('Imported '))}
  }
  const file = exportText(dates.map(date => ({...blankEntry(date), text:note})))
  const first = await bring('journal.txt', file)
  assert.equal(days.get(dates[0]!)?.text, own)
  assert.deepEqual(days.get(dates[0]!)?.origins, [[0, own.length, 'imported']])
  assert.equal(dailyCount(days.get(dates[0]!)!), 0)
  // The day that was already here stays as it is, and is no conflict.
  assert.equal(days.get(dates[2]!)?.text, note)
  assert.match(first.skipped, new RegExp(fullDate(dates[2]!)))
  assert.doesNotMatch(first.result, /Conflicts/)
  // The same file again has nothing new, and nothing that is different.
  const again = await bring('journal.txt', file)
  assert.doesNotMatch(again.skipped, /different title or text/)
  assert.doesNotMatch(again.result, /Conflicts/)
  days.delete(dates[1]!)
  await bring('backup.json', exportBackup([{...blankEntry(dates[1]!), text:note, revision:1}]))
  assert.equal(days.get(dates[1]!)?.text, note)
})
