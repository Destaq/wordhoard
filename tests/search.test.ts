import assert from 'node:assert/strict'
import test from 'node:test'
import { buildIndex, libraryIndex, parseQuery, searchIndex, type SearchDocument, type SearchPage } from '../src/search.ts'
import { searchText } from '../src/search-text.ts'
import { bodyText } from '../src/prose.ts'

const journal = (date: string, text: string, title = ''): SearchDocument => ({
  date, text, title, updatedAt:Date.parse(date),
})
const chapter = (id: string, text: string): SearchDocument => ({
  id:'book', chapter:id, text, archived:true, title:'Night · Chapter ' + id, updatedAt:new Date(2025, 5, 2).getTime(),
})

test('query groups, phrases, exclusions and filters survive whitespace and incomplete input', () => {
  assert.deepEqual(parseQuery(' in:Journal  "the sea" salt OR sun -lake -“no moon” year:2024 '), {
    scope:'journal', year:'2024',
    groups:[[{value:'the sea', exact:true}, {value:'salt', exact:false}], [{value:'sun', exact:false}]],
    excluded:[{value:'lake', exact:true}, {value:'no moon', exact:true}],
  })
  assert.deepEqual(parseQuery('OR OR "" "unfinished phrase').groups, [[{value:'unfinished phrase', exact:true}]])
  assert.deepEqual(parseQuery('<!-- -->').groups, [[{value:'<!--', exact:false}, {value:'-->', exact:false}]])
  assert.deepEqual(parseQuery('"OR" or').groups, [[{value:'OR', exact:true}, {value:'or', exact:false}]])
})

test('index ranks titles above repetition, then frequency and recency, returning bounded groups', () => {
  const index = buildIndex([
    journal('2023-01-01', 'A gull flew away.', 'Sea log'),
    journal('2025-07-04', 'The sea is blue.'),
    journal('2024-01-01', 'A sea. The sea!'),
    journal('2026-03-01', 'The sea is calm.'),
  ])
  const page = searchIndex(index, 'sea', 3)
  assert.equal(page.total, 4)
  assert.deepEqual(page.results.map(r => r.destination), [{date:'2023-01-01'}, {date:'2024-01-01'}, {date:'2026-03-01'}])
  assert.deepEqual(page.results[0]?.heading.marks, [{start:0, end:3}])
  assert.deepEqual(page.results[0]?.hits, [])
  assert.deepEqual(page.results[1]?.hits.map(h => h.text), ['A sea.', 'The sea!'])
  assert.equal(searchIndex(index, '2026-03').total, 1)
})

test('OR branches require every term, exclusions are whole words and filters apply across branches', () => {
  const index = buildIndex([
    journal('2024-01-01', 'Wind and rain.'),
    journal('2024-07-02', 'Wind and rainbow.'),
    journal('2025-01-01', 'Salt wind.'),
    chapter('1', 'Sun and a salt wind.'),
    chapter('2', 'Sun only.'),
  ])
  const count = (q: string) => searchIndex(index, q).total
  assert.equal(count('wind rain OR sun'), 4)
  assert.equal(count('wind "rain" OR sun'), 3)
  assert.equal(count('wind OR sun -rain'), 4)
  assert.equal(count('wind OR sun -rain year:2024'), 1)
  assert.equal(count('wind OR sun -rain in:manuscripts year:2025'), 2)
  assert.equal(count('in:journal'), 3)
  assert.equal(count('year:2024'), 2)
  assert.equal(count('-"salt wind"'), 3)
  assert.equal(count('“salt wind”'), 2)
  assert.equal(count('night "sun"'), 2)
  assert.equal(count('nope OR .*'), 0)
})

test('straight and curly quotes find each other in titles and text', () => {
  for (const text of ['The ‘cat’s’ owner.', `The 'cat's' owner.`]) for (const query of [`'cat's'`, '‘cat’s’', 'cat’s', "cat's"])
    assert.equal(searchIndex(buildIndex([journal('2025-01-01', text), journal('2025-01-02', '', text)]), query).total, 2, query)
})

test('snippets group by sentence, highlight every hit and locate the original Markdown', () => {
  const source = 'Earlier. “Mira, *Mira*!” she said. A [Mira](https://Mira.example) appeared.\n\n**Mira** left. Mira returned.'
  const index = buildIndex([chapter('1', source)])
  const groups = searchIndex(index, 'mira').results
  assert.equal(groups.length, 1)
  const hits = groups[0]?.hits ?? []
  assert.deepEqual(hits.map(h => h.text), ['“Mira, Mira!”', 'A Mira appeared.', 'Mira left.'])
  assert.deepEqual(hits[0]?.marks, [{start:1, end:5}, {start:7, end:11}])
  assert.deepEqual(hits.map(h => h.start), [source.indexOf('Mira'), source.indexOf('[Mira') + 1, source.indexOf('**Mira') + 2])
  for (const h of hits) assert.equal(source.slice(h.start, h.end), 'Mira')
  assert.equal(searchIndex(index, 'example').total, 0)
})

test('shared definitions and footnotes stay out of search, comments stay visible', () => {
  const source = 'See [star][target] now.[^memo]\n\n<!-- secret words -->\n\n[^memo]: Invisible aside.'
  const index = buildIndex([chapter('a', source), chapter('b', '[target]: https://hostname.example')])
  for (const hidden of ['target', 'hostname', 'memo', 'invisible']) assert.equal(searchIndex(index, hidden).total, 0, hidden)
  const phrase = searchIndex(index, '"see star now"').results[0]?.hits[0]
  assert.ok(phrase)
  assert.equal(phrase.text, 'See star now.')
  assert.equal(source.slice(phrase.start, phrase.end), 'See [star][target] now')
  const comment = searchIndex(index, '"<!-- secret words -->"').results[0]?.hits[0]
  assert.ok(comment)
  assert.equal(comment.text, '<!-- secret words -->')
  assert.equal(source.slice(comment.start, comment.end), comment.text)
})

test('Unicode offsets, entities, punctuation and split formatting match the editor in both directions', () => {
  const original = 'İ 🌙 **Fran&#231;ois** doesn’t see a *ra*inbow.\r\n\r\nK, ΟΣ, Straße.'
  const source = original.replaceAll('\r\n', '\n')
  const index = buildIndex([chapter('one', original)])
  const view = searchText(original)
  assert.equal(view.text, bodyText(source))
  for (const [query, visible, raw] of [
    ['françois', 'François', 'Fran&#231;ois'],
    ['"FRANÇOIS doesn\'t"', 'François doesn’t', 'Fran&#231;ois** doesn’t'],
    ['rainbow', 'rainbow', 'ra*inbow'],
    ['🌙', '🌙', '🌙'],
    ['"k"', 'K', 'K'],
    ['"οσ"', 'ΟΣ', 'ΟΣ'],
    ['"STRAẞE"', 'Straße', 'Straße'],
  ] as const) {
    const hit = searchIndex(index, query).results[0]?.hits[0]
    assert.ok(hit, query)
    assert.equal(source.slice(hit.start, hit.end), raw)
    assert.equal(view.text.slice(view.visibleOffset(hit.start), view.visibleOffset(hit.end)), visible)
  }
})

test('a nested or repeated match always selects visible source, even when its marker contains the query', () => {
  for (const [source, word, starts] of [
    ['1. 1\n2. 2', '1', [3]],
    ['> **Sea**\n> Sea\n\n- [x] Sea', 'Sea', [4, 12, 23]],
    ['| A\\|Sea | Sea |\n| --- | --- |', 'Sea', [5, 11]],
    ['> Sea\n| Sea | Sea |\n|---|---|\n| Sea | Sea |', 'Sea', [2, 8, 14, 32, 38]],
    ['Code `` first\nSea `` ends.', 'Sea', [14]],
    ['[Sea](https://Sea) Sea', 'Sea', [1, 19]],
    ['<p>Sea</p>\n\nSea', 'Sea', [3, 12]],
  ] as const) {
    const view = searchText(source)
    const offsets = [...view.text.matchAll(new RegExp(word, 'g'))].map(m => {
      const {start, end} = view.sourceRange(m.index, m.index + word.length)
      assert.equal(source.slice(start, end), word, source)
      assert.equal(view.visibleOffset(start), m.index)
      assert.equal(view.visibleOffset(end), m.index + word.length)
      return start
    })
    assert.deepEqual(offsets, starts, source)
  }
})

test('Library hits map expanded list indentation to the original tab on the same line', () => {
  for (const source of [
    '- First\n\tBob arrived.',
    '- First\n\tBob arrived.\n\nBob arrived.',
    '- First\n\t- Bob arrived.\n\t\tBob arrived.',
    '> - First\n> \t**Bob** arrived.\n\n**Bob** arrived.',
    '- First\n\n\tBob arrived.\n\nBob arrived.',
  ]) {
    const view = searchText(source)
    const hits = searchIndex(buildIndex([chapter('1', source)]), 'Bob').results[0]?.hits ?? []
    assert.deepEqual(hits.map(h => h.start), [...source.matchAll(/Bob/g)].map(m => m.index), source)
    for (const {start, end} of hits) {
      assert.equal(source.slice(start, end), 'Bob')
      assert.equal(view.text.slice(view.visibleOffset(start), view.visibleOffset(end)), 'Bob')
    }
  }
})

test('the worker builds once, coalesces loading queries, ignores stale replies and stops on navigation', t => {
  const sent: unknown[] = [], seen: number[] = []
  let worker: FakeWorker | undefined
  class FakeWorker {
    onmessage?: (event: {data: unknown}) => void
    stopped = false
    constructor() { worker = this }
    postMessage(data: unknown) { sent.push(data) }
    terminate() { this.stopped = true }
  }
  const original = Object.getOwnPropertyDescriptor(globalThis, 'Worker')
  Object.defineProperty(globalThis, 'Worker', {value:FakeWorker, configurable:true})
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'Worker', original)
    else Reflect.deleteProperty(globalThis, 'Worker')
  })
  const docs = [chapter('1', 'Sea.')]
  const index = libraryIndex(docs, page => seen.push(page.total))
  assert.ok(worker)
  index.search('s', 30)
  index.search('se', 30)
  assert.deepEqual(sent, [docs])
  worker.onmessage?.({data:null})
  assert.deepEqual(sent[1], {id:2, query:'se', limit:30})
  index.search('sea', 30)
  assert.equal(sent.length, 2)
  worker.onmessage?.({data:{id:2, page:{total:2, results:[]}}})
  assert.deepEqual(sent[2], {id:3, query:'sea', limit:30})
  worker.onmessage?.({data:{id:3, page:{total:1, results:[]}}})
  assert.deepEqual(seen, [1])
  index.dispose()
  assert.ok(worker.stopped)
  worker.onmessage?.({data:{id:3, page:{total:4, results:[]}}})
  assert.deepEqual(seen, [1])
})

test('when workers are unavailable the local index still handles more than one search', () => {
  const pages: SearchPage[] = []
  const index = libraryIndex([chapter('1', 'Sea.')], page => pages.push(page))
  index.search('sea', 30)
  index.search('wind', 30)
  index.dispose()
  index.search('sea', 30)
  assert.deepEqual(pages.map(p => p.total), [1, 0])
})
