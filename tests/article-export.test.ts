import assert from 'node:assert/strict'
import test from 'node:test'
import './dom.mjs'
import { load, readPdf, readZip } from './pdf-text.ts'
import { readBook } from '../src/book-content.ts'
import { bookPdf } from '../src/book-pdf.ts'
import { entryDocx, prepareArticle } from '../src/docx.ts'
import { bookEpub } from '../src/epub.ts'
import { chapterTexts, manuscript, type Manuscript } from '../src/manuscript.ts'
import { headingTitle, markdown, readingPage } from '../src/markdown.ts'
import { readDay } from '../src/scenes.ts'

const text = 'It rained for a week.[^1]\n\n## Later\n\nIt stopped.\n\n---\n\n# Sun\n\nWe went *out*.\n\n[^1]: Six days.'
const article = (text: string, title = 'On Rain'): Manuscript => ({kind:'book', icon:'article-feather', title, chapters:[{title:'', text}]})
const parts: Manuscript = {...article(''), chapters:[{title:'', text:'One.'}, {title:'', text:'Two.'}]}

test('an article’s Markdown is its title and the text, and reads back the same', () => {
  const typed = 'Two  spaces.  \nA line,\nanother\\\n\n\n\n## Later ##\n\n***\n\n\tcode\n\n- [ ] a\n\n'
  for (const body of [text, typed, '# On Rain\n\nAgain.', '## On Rain', '', ' ', '\n\nLow.', '---\n\nAfter.', 'Last\n', '[wordhoard-chapter:text]: #1\n\nOdd.']) for (const title of ['On Rain', '# Hash', 'A <b> & *b*', '12. March']) {
    const file = manuscript(article(body, title)), read = readDay(file)
    assert.deepEqual([read.title, read.text], [title, body], JSON.stringify(file))
  }
  assert.ok(manuscript(article(text)).startsWith('# On Rain\n\nIt rained'))
  assert.doesNotMatch(manuscript(article(text)), /chapter|section/i)
})

test('the page to read and print is the title, then the text', () => {
  const page = readingPage('On Rain', chapterTexts(article(text))), html = page.html()
  assert.equal(page.heading, 'On Rain')
  assert.equal(html.match(/On Rain/g)?.length, 2) // The window's title and the heading.
  assert.doesNotMatch(html, /chapter|section/i)
  const body = new DOMParser().parseFromString(markdown(['# ' + headingTitle('On Rain'), ...chapterTexts(article(text))]), 'text/html').body
  assert.deepEqual([...body.querySelectorAll('h1,h2')].map(h => h.textContent), ['On Rain', 'Later', 'Sun'])
  // One from an older version keeps both of its parts.
  assert.match(readingPage('On Rain', chapterTexts(parts)).html(), /Section 1[^]*One\.[^]*Section 2[^]*Two\./)
  assert.match(manuscript(parts), /## Section 1\n\nOne\.[^]*## Section 2\n\nTwo\./)
})

test('its Word document has no manuscript around it', () => {
  const work = prepareArticle(article(text)), {files} = readZip(work.docx('A4')), page = files.get('word/document.xml')!
  assert.equal(work.title, 'On Rain')
  assert.ok(![...files.keys()].some(name => name.includes('header')))
  const lines = Array.from(page.matchAll(/<w:p>.*?<\/w:p>/gs), ([p]) => Array.from(p.matchAll(/<w:t [^>]*>([^<]*)/g), m => m[1]).join(''))
  assert.deepEqual(lines, ['On Rain', 'It rained for a week.1', 'Later', 'It stopped.', '* * *', 'Sun', 'We went out.', 'Notes', '[1] Six days.'])
  assert.equal(page.match(/Heading1/g)?.length, 1)
  // An entry still says its day.
  assert.match(readZip(entryDocx({title:'Rain', date:'Saturday', text:'Wet.'}, 'A4')).files.get('word/document.xml')!, /Saturday/)
})

test('its e-book is one text below the title', async () => {
  const book = readBook(article(text))
  assert.deepEqual([book.kind, book.title, book.source, book.chapters.length], ['story', 'On Rain', undefined, 1])
  const {files} = readZip(await bookEpub(book, {author:'Ada Nováková', id:'0b7a2f1e-0a52-4c0f-9a0e-2f6f0c5f7d11', article:true}))
  const pages = [...files].filter(([name]) => name.startsWith('OEBPS/text')), all = [...files.values()].join('\n')
  assert.match(pages[0]![1], /<h1 class="story-title">On Rain<\/h1>[^]*Ada Nováková[^]*It rained[^]*<h2[^>]*>Later<\/h2>/)
  assert.doesNotMatch(all, /Chapter|Section|doc-chapter/)
  // The text comes first, then its notes. Every file is listed, and every listed file is there.
  const opf = files.get('OEBPS/package.opf') ?? ''
  assert.deepEqual([...opf.matchAll(/idref="([^"]+)"/g)].map(m => m[1]), ['text001', 'notes'])
  assert.deepEqual([...opf.matchAll(/ href="([^"]+)"/g)].map(m => 'OEBPS/' + m[1]).sort(), [...files.keys()].filter(f => /^OEBPS\/(?!package)/.test(f)).sort())
  assert.doesNotMatch(all, /title\.xhtml/)
  assert.equal(readBook(parts).kind, 'book')
  // A title on the only chapter is no heading of the text. Every file has it.
  const titled: Manuscript = {...article('It rained.'), chapters:[{title:'The Storm', text:'It rained.'}]}
  assert.match(manuscript(titled), /## The Storm\n\nIt rained\./)
  assert.match(chapterTexts(titled).join(), /The Storm/)
  assert.equal(readBook(titled).chapters[0]?.title[0]?.text, 'The Storm')
})

test('its PDF starts with the title on the first page, with no contents', async () => {
  const pdf = async (work: Manuscript) => readPdf((await bookPdf(readBook(work), {plain:true, size:'a4', load})).file).pages.map(p => p.text)
  const [only, ...more] = await pdf(article(text))
  assert.equal(more.length, 0)
  assert.match(only!, /^\s*On Rain\s+It rained for a week\.[^]*Later[^]*It stopped\.[^]*Sun[^]*We went out\.[^]*Notes[^]*Six days\.\s+1\.$/)
  const long = await pdf(article('## First\n\n' + ('It rained and rained. '.repeat(60) + '\n\n').repeat(8) + '## Last\n\nIt stopped.'))
  assert.ok(long.length > 2)
  assert.match(long[0]!, /^\s*On Rain\s+First\s+It rained/)
  assert.doesNotMatch(long.join('\n'), /Chapter|Section|Contents/)
})
