import assert from 'node:assert/strict'
import test from 'node:test'
import './dom.mjs'
import { roundTrip } from './export.ts'
import { splitPoint } from '../src/blocks.ts'
import { splitMarkdown } from '../src/editor.ts'
import { blankEntry, dailyCount, importProject, recordManuscriptEdit, splitChapter, vocabularyWords } from '../src/journal.ts'
import { chapterTexts, type Manuscript } from '../src/manuscript.ts'
import { markdown, readingPage } from '../src/markdown.ts'
import { splitScenes } from '../src/scenes.ts'
import type { Project } from '../src/types.ts'

const chapter = '[x]: https://unused.example\n    [Map](https://private.example)'
const book: Manuscript = {kind:'book', title:'Routes', chapters:[{title:'Trip', text:chapter}]}

function paragraphs(html: string) {
  const body = new DOMParser().parseFromString(html, 'text/html').body
  return Array.from(body.querySelectorAll('p, pre'), block => ({
    type:block.localName, text:block.textContent,
    links:Array.from(block.querySelectorAll('a'), a => a.getAttribute('href')),
  }))
}

test('chapter HTML keeps the original paragraph and its hidden link destination', () => {
  const original = paragraphs(markdown(chapter))
  assert.deepEqual(original, [{type:'p', text:'Map', links:['https://private.example']}])
  const page = readingPage('Trip', chapterTexts(book), 0)
  assert.deepEqual(paragraphs(page.html()), original)
})

test('splitting cannot expose a hidden URL as code or credit it as new writing', () => {
  const first = {id:'a', title:'', text:''}, next = {id:'b', title:'', text:''}
  const project: Project = {id:'p', kind:'book', title:'Routes', chapters:[first], archived:false, revision:1, updatedAt:1}
  const day = blankEntry('2026-12-21'), text = 'Before.\n\n' + chapter
  recordManuscriptEdit(day, project, first, text, 1, 'insertText')
  assert.deepEqual([dailyCount(day), project.written], [2, 2])
  const cursor = text.indexOf('Map') + 1
  const original = structuredClone({project, day, next})
  for (const parts of [splitMarkdown(text, cursor), undefined])
    assert.throws(() => splitChapter(first, next, splitPoint(text, cursor), project, day, parts),
      /Move the cursor to the start of another paragraph/)
  assert.deepEqual({project, day, next}, original)
})

for (const mode of ['cursor', 'scene break']) test('a split at a ' + mode + ' cannot lend a typed URL’s credit to an imported word', () => {
  const separator = mode === 'cursor' ? '' : '***\n\n'
  const first = {id:'a', title:'', text:'Map [y]\n\n' + separator + 'Next [x]\n\n[y]: https://example.org/north'}
  const next = {id:'b', title:'', text:''}
  const project: Project = {id:'p', kind:'book', title:'Routes', chapters:[first], archived:false, revision:1, updatedAt:1}
  const day = blankEntry('2026-12-21')
  importProject(day, project)
  const prefix = 'Before.\n\n[x]: https://example.org/Map\n\n', text = prefix + first.text
  recordManuscriptEdit(day, project, first, text, 1, 'insertText', prefix, 0, {start:0, end:0})
  const at = text.indexOf('Next')
  assert.deepEqual([dailyCount(day), project.written], [1, 1])
  const parts = mode === 'cursor' ? [first, next] : splitScenes(project, first, day)
  if (mode === 'cursor') splitChapter(first, next, at, project, day, splitMarkdown(text, at))
  assert.equal(markdown(parts.map(c => c.text)), markdown(text.replace(separator, '')))
  assert.deepEqual([dailyCount(day), project.written], [1, 1])
  assert.deepEqual(parts.flatMap(c => vocabularyWords(c)), ['Before'])
})

test('an excerpt keeps a literal greater-than sign inside a quotation', () => {
  const text = '> [x]: https://unused.example\n    > 5 years.'
  const page = readingPage('Trip', [text], 0)
  assert.deepEqual(paragraphs(page.body), [{type:'p', text:'> 5 years.', links:[]}])
  assert.doesNotMatch(roundTrip(text), /unused\.example/)
})

test('an excerpt refuses to move code outside a quotation when removing a private footnote', () => {
  const text = '> [^x]: Secret.\n    > 5 years.'
  assert.throws(() => readingPage('Trip', [text], 0), /Couldn’t export safely/)
})

test('reopened chapter Markdown keeps the original blocks and links around unused definitions', () => {
  for (const gap of ['\n', '\r\n', '\r']) {
    for (const text of [chapter, '> ' + chapter.replace('\n', '\n> '),
      '[x]: https://unused.example\n  "Title"\n\t[Map][route]\n    [Sea](https://sea.example)\n\n[route]: https://port.example',
      '[x]: https://unused.example\n    ## Literal [Map](https://private.example)\n\n    A code sample.',
      '[x]: https://unused.example\n    3. [Map](https://private.example) and [wordhoard-indent].',
      '* [^unused]: Secret.\n  [x]: https://unused.example\n      [Map](https://private.example)',
      '- [x]: https://unused.example\n\n      A code sample.',
      '- [x]: https://unused.example\n\n  \t[Map](https://private.example)',
      chapter + '\n\n- [^a]: Secret.\n\n  [Sea](https://sea.example)',
      '- [x]: https://unused.example\n  [^a]: Cited.\n\n  [Map](https://private.example)[^a]',
      '- [^a]: Cited.\n  [x]: https://unused.example\n      3. [Map](https://private.example)[^a]',
      '- [^a]: Cited.\n  [x]: https://unused.example\n\n  [Map](https://private.example)[^a]',
      chapter + '\n\n- [^a]: Secret.\n      [Example](https://literal.example)\n===',
      '[x]: https://unused.example\n\n    [Map](https://literal.example)',
    ]) {
      const original = text.replaceAll('\n', gap)
      const excerpt = roundTrip(original)
      assert.doesNotMatch(excerpt, /unused\.example|Secret/)
      assert.deepEqual(paragraphs(markdown(excerpt)), paragraphs(markdown(original)))
    }
  }
})
