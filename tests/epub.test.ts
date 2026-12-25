import assert from 'node:assert/strict'
import test from 'node:test'
import './dom.mjs'
import { readZip } from './pdf-text.ts'
import { readBook, readJournal } from '../src/book-content.ts'
import type { Manuscript } from '../src/docx.ts'
import { bookEpub, scriptEpub } from '../src/epub.ts'
import { readScript } from '../src/script-pdf.ts'

const modified = new Date('2026-12-23T10:00:00.123Z'), id = '0b7a2f1e-0a52-4c0f-9a0e-2f6f0c5f7d11'
const book = (chapters: Manuscript['chapters'], title = 'The Glass Orchard'): Manuscript => ({kind:'book', title, chapters})
const attribute = (tag: string, name: string) => new RegExp(` ${name}="([^"]*)"`).exec(tag)?.[1]

// Check the rules in the EPUB 3 specification that a reader depends on.
function check(file: Uint8Array) {
  const {files, stored} = readZip(file), names = Array.from(files.keys())
  assert.equal(names[0], 'mimetype')
  assert.ok(stored.includes('mimetype'))
  assert.equal(files.get('mimetype'), 'application/epub+zip')
  assert.match(files.get('META-INF/container.xml')!, /full-path="OEBPS\/package\.opf"/)
  const opf = files.get('OEBPS/package.opf')!, items = new Map(Array.from(opf.matchAll(/<item .*?\/>/g), ([tag]) => [attribute(tag, 'id')!, tag]))
  const listed = Array.from(items.values(), tag => 'OEBPS/' + attribute(tag, 'href'))
  assert.deepEqual(listed.toSorted(), names.filter(n => n.startsWith('OEBPS/') && !n.endsWith('.opf')).toSorted(), 'the manifest lists every file')
  const spine = Array.from(opf.matchAll(/<itemref .*?\/>/g), ([tag]) => attribute(tag, 'idref')!)
  assert.ok(spine.length && spine.every(ref => items.has(ref)) && new Set(spine).size === spine.length)
  assert.equal(Array.from(items.values()).filter(tag => attribute(tag, 'properties') === 'nav').length, 1)
  for (const need of [/<dc:identifier id="id">urn:uuid:[0-9a-f-]{36}</, /<dc:title>[^<]+</, /<dc:language>[a-zA-Z-]+</, /dcterms:modified">\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ</]) assert.match(opf, need)
  const reading = new Set(spine.map(ref => attribute(items.get(ref)!, 'href')!))
  for (const [name, text] of files) if (/\.(xhtml|opf|ncx)$/.test(name)) {
    const open: string[] = []
    // Well-formed: every tag closes in order and nothing is left unescaped.
    for (const [, close, tag, self] of text.replace(/<\?.*?\?>|<!DOCTYPE[^>]*>/g, '').matchAll(/<(\/?)([\w:-]+)(?:\s+[\w:-]+="[^"<]*")*\s*(\/?)>/g)) {
      if (close) assert.equal(open.pop(), tag, name)
      else if (!self) open.push(tag!)
    }
    assert.deepEqual(open, [], name)
    assert.doesNotMatch(text.replace(/<\?.*?\?>|<!DOCTYPE[^>]*>|<\/?[\w:-]+(?:\s+[\w:-]+="[^"<]*")*\s*\/?>/g, ''), /[<>]|&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);)/i, name)
    if (!name.endsWith('.xhtml')) continue
    const ids = Array.from(text.matchAll(/ id="([^"]+)"/g), m => m[1])
    assert.equal(new Set(ids).size, ids.length, name)
    for (const [, href] of text.matchAll(/<a [^>]*href="([^"]+)"/g)) {
      if (/^(?:https?|mailto):/.test(href!)) continue
      const [target, hash] = href!.split('#'), to = target || name.slice(6)
      assert.ok(reading.has(to), `${name} links to ${href}`)
      if (hash) assert.ok(files.get('OEBPS/' + to)!.includes(` id="${hash}"`), href)
    }
  }
  return {files, opf, spine}
}

test('a book e-book has a title page, contents, notes and all its formatting', async () => {
  const text = 'He said "no" & left < early.[^1]\n\n# Heading\n\n1. **one**\n   - ~~two~~\n\n- [x] done\n\n> Quoted\n\n| A | B |\n|---|--:|\n| x | 7 |\n\n```\n<b>\n```\n\n***\n\n==Mark== and [link](https://example.org/?a=1&b=2).\n\n[^1]: The *note*.'
  const {files, opf, spine} = check(await bookEpub(readBook(book([{title:'One & Only', text}, {title:'', text:'Again.[^1]\n\n[^1]: Another.'}, {title:'Empty', text:''}])), {author:'Ada <Nováková>', id, modified}))
  assert.deepEqual(spine, ['title', 'nav', 'text001', 'text002', 'text003', 'notes'])
  assert.ok(opf.includes('urn:uuid:' + id) && opf.includes('2026-12-23T10:00:00Z') && opf.includes('Ada &lt;Nováková&gt;'))
  const first = files.get('OEBPS/text001.xhtml')!, nav = files.get('OEBPS/nav.xhtml')!
  for (const part of ['He said “no” &amp; left &lt; early.', '<strong>one</strong>', '<del>two</del>', '<blockquote>', '&lt;b&gt;', 'class="scene"', '<mark>Mark</mark>', 'a=1&amp;b=2', 'epub:type="noteref"']) assert.ok(first.includes(part), part)
  assert.ok(nav.includes('One &amp; Only') && nav.includes('>Chapter 2<') && nav.includes('>Notes<'))
  assert.equal(files.get('OEBPS/notes.xhtml')!.match(/<li /g)?.length, 2)
  // The reader's own font, size, colors and margins stay in charge.
  assert.doesNotMatch(files.get('OEBPS/style.css')!, /font-family|(?:^|[;{\s])color: (?!inherit)|font-size: \d+p[xt]|line-height: [\d.]+(?:px|pt)/)
})

test('stories, excerpts, empty books, journals and scripts are valid too', async () => {
  const story = check(await bookEpub(readBook({kind:'story', title:'One Line', chapters:[{title:'', text:'For sale.'}, {title:'', text:''}, {title:'', text:'Never warm.'}]})))
  assert.deepEqual(story.spine, ['title', 'text001'])
  assert.equal(story.files.get('OEBPS/text001.xhtml')!.match(/class="scene"/g)?.length, 1)
  check(await bookEpub(readBook(book([], ''))))
  check(await bookEpub(readBook(book([{title:'', text:''}]), 0)))
  check(await bookEpub(readBook(book([{title:'North', text:'Snow.'}, {title:'South', text:'Sand.'}]), 1)))
  check(await bookEpub(readJournal('Journal', [{month:'May 2026', heading:'Friday', text:'A.[^1]\n\n[^1]: b'}, {month:'June 2026', heading:'Monday', text:'C.[^1]\n\n[^1]: d'}])))
  const script = check(await scriptEpub(readScript({kind:'script', title:'Glass', chapters:[{title:'Act One', text:'INT. HOUSE - DAY\n\nTea & rain.\n\nMARTA\n(quietly)\nLate.'}, {title:'Act Two', text:''}]}), {author:'Ada'}))
  assert.match(script.files.get('OEBPS/text001.xhtml')!, /Tea &amp; rain\./)
})

test('a right-to-left book turns its pages the other way', async () => {
  const text = 'كان البستان تحت الزجاج منذ زمن طويل حتى إن أقدم الأشجار لم تعد تتذكر الريح.'
  const {opf, files} = check(await bookEpub(readBook(book([{title:'', text}], 'البستان'))))
  assert.match(opf, /page-progression-direction="rtl"/)
  assert.match(files.get('OEBPS/text001.xhtml')!, /<html[^>]* dir="rtl"/)
})

test('paragraphs, lists and quotes that run against the book say so', async () => {
  const text = 'One morning she rowed out to the island and left the letter there.\n\n“איפה היית?” *שאלה*.\n\n1. ملح\n2. لحم\n\n> رسالة\n\n- salt'
  const page = check(await bookEpub(readBook(book([{title:'', text}]), undefined, 'en-US'))).files.get('OEBPS/text001.xhtml')!
  assert.match(page, /<p class="first">One morning[^<]*<\/p>\n<p dir="rtl">“איפה/)
  assert.match(page, /<ol dir="rtl"><li dir="rtl">ملح/)
  assert.match(page, /<blockquote dir="rtl"><p dir="rtl">/)
  assert.match(page, /<ul><li>salt/)
  const hebrew = check(await bookEpub(readBook(book([{title:'', text:'הפרדס היה מתחת לזכוכית כל כך הרבה זמן.\n\nShe left.'}], 'פרדס')))).files.get('OEBPS/text001.xhtml')!
  assert.match(hebrew, /<p dir="ltr">She left\./)
  assert.match(hebrew, /<p class="first">הפרדס/)
})

test('the same manuscript keeps its ID when its text changes', async () => {
  const name = async (text: string, author = 'Ada') => /urn:uuid:[0-9a-f-]+/.exec(check(await bookEpub(readBook(book([{title:'', text}])), {author})).opf)![0]
  assert.equal(await name('One.'), await name('Two.'))
  assert.notEqual(await name('One.'), await name('One.', 'Ruth'))
})
