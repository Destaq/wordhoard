import assert from 'node:assert/strict'
import test from 'node:test'
import './dom.mjs'
import { blankEntry } from '../src/journal.ts'
import type { Project } from '../src/types.ts'

document.body.innerHTML = '<main id="main"></main><dialog id="modal"></dialog><div id="toast"></div>'
const {context, journalPassages, manuscriptPassages, openSearch, searcher} = await import('../src/search-all.ts')
type Hit = import('../src/search-all.ts').Hit
type Group = import('../src/search-all.ts').Group

function manuscript(id: string, kind: Project['kind'], texts: string[]): Project {
  return {id, kind, title:'Ferry', revision:1, updatedAt:1, archived:false,
    chapters:texts.map((text, i) => ({id:'c' + i, title:'', text}))}
}
function search(project: Project, query: string, options = {}) {
  const hits: Hit[] = [], groups: Group[] = [], run = searcher(project.id, project)
  for (const passage of manuscriptPassages(project)) run.add(passage, query, options, hits, groups)
  return {hits, groups, run}
}
const node = <T extends HTMLElement>(selector: string) => {
  const found = document.querySelector<T>(selector)
  assert.ok(found, selector)
  return found
}
const wait = () => new Promise(resolve => setTimeout(resolve, 5))

test('matches are grouped by chapter and scene in reading order, with source offsets', () => {
  const book = manuscript('book', 'book', [
    '## Harbour\r\n\r\nThe *la*mp and a lamp.\r\n\r\n***\r\n\r\nNo light.\r\n\r\n***\r\n\r\nA Lamp again.',
    'Nothing here.', 'Lamplight.',
  ])
  const {hits, groups} = search(book, 'lamp')
  assert.deepEqual(groups.map(g => [g.title, g.detail, g.count, g.first]),
    [['Harbour', '', 2, 0], ['Harbour', 'A Lamp again.', 1, 2], ['Chapter 3', '', 1, 3]])
  const text = book.chapters[0]?.text.replaceAll('\r\n', '\n') ?? ''
  assert.deepEqual(hits.slice(0, 3).map(h => text.slice(h.start, h.end)), ['la*mp', 'lamp', 'Lamp'])
  assert.equal(search(book, 'lamp', {wholeWord:true}).hits.length, 3)
  assert.equal(search(book, 'Lamp', {caseSensitive:true, wholeWord:true}).hits.length, 1)
})

test('an edited scene is read again', () => {
  const book = manuscript('edited', 'story', ['One fox.', 'Two.'])
  assert.equal(search(book, 'fox').hits.length, 1)
  const second = book.chapters[1]
  assert.ok(second)
  second.text = 'Two foxes.'
  assert.equal(search(book, 'fox').hits.length, 2)
  // Another manuscript can reuse a chapter's ID.
  assert.equal(search(manuscript('other', 'story', ['Hen.', 'Hen.']), 'fox').hits.length, 0)
})

test('context stays on one line and cuts between words', () => {
  const text = 'A first line.\nShe went down to the harbour.\nLast.'
  const at = text.indexOf('down')
  assert.deepEqual(context(text, {from:at, to:at + 4, start:0, end:0}), {before:'She went ', match:'down', after:' to the harbour.'})
  const long = 'word '.repeat(40) + 'fox ' + 'word '.repeat(40)
  const {before, after} = context(long, {from:200, to:203, start:0, end:0})
  assert.match(before, /^…(word )+$/)
  assert.match(after, /^( word)+…$/)
})

test('the journal lists the newest day first and leaves out empty days', () => {
  const entries = new Map(['2026-01-02', '2026-03-04', '2026-02-03'].map(date =>
    [date, {...blankEntry(date), text:date === '2026-02-03' ? '' : 'Rain.', title:date === '2026-01-02' ? 'Storm' : ''}]))
  assert.deepEqual(journalPassages(entries).map(p => [p.id, !!p.detail]), [['2026-03-04', false], ['2026-01-02', true]])
})

test('a common word counts every match, draws rows as needed and reopens where it was', async () => {
  const book = manuscript('common', 'story', Array.from({length:20}, () => 'the <b>end</b> the '.repeat(20)))
  const opened: unknown[] = []
  const show = () => openSearch({entries:new Map(), project:() => book, open:(...at) => { opened.push(at) }})
  const press = (key: string) => node('#all-query').dispatchEvent(new KeyboardEvent('keydown', {key, bubbles:true, cancelable:true}))
  show()
  const field = node<HTMLInputElement>('#all-query')
  field.value = 'the'
  field.dispatchEvent(new InputEvent('input', {bubbles:true}))
  await wait()
  assert.equal(node('#all-count').textContent, '800 matches in 20 scenes')
  assert.equal(document.querySelectorAll('[data-hit]').length, 60)
  assert.equal(document.querySelector('#all-results b'), null)
  for (let i = 0; i < 9; i++) press('PageDown')
  assert.equal(node('#all-results [aria-selected=true]').id, 'hit-90')
  assert.equal(field.getAttribute('aria-activedescendant'), 'hit-90')
  press('Enter')
  const start = [...(book.chapters[2]?.text ?? '').matchAll(/the/g)][10]?.index ?? -1
  assert.deepEqual(opened, [['c2', start, start + 3]])
  show()
  await wait()
  assert.equal(node<HTMLInputElement>('#all-query').value, 'the')
  assert.equal(node('#all-results [aria-selected=true]').id, 'hit-90')
  // Text that changed under the results is searched again before opening.
  const third = book.chapters[2]
  assert.ok(third)
  third.text = 'Hello. ' + third.text
  press('Enter')
  await wait()
  assert.equal(opened.length, 1)
  assert.match(node('#toast').textContent ?? '', /The text changed/)
  press('Enter')
  assert.equal(opened.length, 2)
})
