import assert from 'node:assert/strict'
import test from 'node:test'
import './dom.mjs'
import { blankEntry } from '../src/journal.ts'
import { chapterName } from '../src/scenes.ts'
import type { Entry, Project } from '../src/types.ts'

function days(...entries: Entry[]) {
  return new Map(entries.map(e => [e.date,e]))
}
const day = (date: string, text = 'Two words'): Entry => ({...blankEntry(date), revision:1, text, goal:3})
document.body.innerHTML = '<dialog id="modal"></dialog>'

test('a journal with less than a year shows the same day of earlier months, then only anniversaries', async () => {
  const {onThisDay} = await import('../src/browse.ts')
  const today = '2026-01-31'
  const entries = days(day(today), day('2025-11-30'), day('2025-12-31'), day('2025-10-31'), day('2025-08-31',''))
  assert.deepEqual(onThisDay(entries,today).map(e => e.date), ['2025-12-31','2025-10-31'])
  entries.set('2025-01-01',day('2025-01-01'))
  assert.deepEqual(onThisDay(entries,today), [])
  entries.set('2024-01-31', day('2024-01-31'))
  assert.deepEqual(onThisDay(entries,today).map(e => e.date), ['2024-01-31'])
  assert.equal(onThisDay(days(day('2020-02-29'),day('2023-12-29')), '2024-02-29')[0]?.date, '2020-02-29')
})

test('journal months, totals and streaks include manuscript days and retained goals, skipping empty saves', async () => {
  const {journalMonths,progress,writingDays} = await import('../src/browse.ts')
  const today = '2026-03-02'
  const entries = days(day('2025-03-01'), day('2026-02-03',''), day('2026-02-28'),
    {...day('2026-03-01',''), projectWords:4}, {...day(today,''), peakWords:3})
  assert.deepEqual(writingDays(entries,today), {total:4,month:2,streak:2})
  const months = journalMonths(entries,today)
  assert.deepEqual([...months.keys()], ['2026-03','2026-02','2025-03'])
  assert.equal(months.get('2026-03')?.words,4)
  assert.equal(months.get('2026-03')?.written,2)
  assert.equal(months.get('2026-02')?.written,1)
  assert.equal(progress(new Map(),today,true), '<span>Day 1 starts with your first word.</span>')
  assert.match(progress(entries,today,true), /<strong>2-day streak<\/strong> · Day 4/)
  // A new day doesn't show yesterday's number.
  const morning = new Map(entries)
  morning.delete(today)
  assert.match(progress(morning,today,false), /^<span>(<strong>\d+-day streak<\/strong> · )?Day 4 starts with your first word\.<\/span>$/)
  entries.set(today, day(today))
  assert.match(progress(entries,today,true), /<strong>Day 4<\/strong> · 1-day streak/)
  assert.match(progress(entries,'2026-03-04',true), /<span>Day 5 starts with your first word\.<\/span>/)
})

test('a day with journal and manuscript writing names both in the list of days', async () => {
  const {entryRows} = await import('../src/browse.ts')
  const today = '2026-03-02', shown = (e: Entry) => {
    const box = document.createElement('div')
    box.innerHTML = entryRows([e], today)
    return box.querySelector('small')?.textContent?.replace(/\s+/g, ' ').trim()
  }
  assert.equal(shown({...day(today), projectWords:1240}), '1,240 words in manuscripts · Two words')
  assert.equal(shown({...day(today), title:'Rain', projectWords:1}), 'Monday, March 2nd, 2026 · 1 word in manuscripts · Two words')
  assert.equal(shown(day(today)), 'Two words')
  assert.equal(shown({...day(today,''), projectWords:4}), 'Manuscript writing')
  assert.equal(shown(day(today,'')), 'Revision day')
  assert.equal(shown(day(today, 'The boats lay still. '.repeat(20))), 'The boats lay still. '.repeat(7) + 'The…')
  assert.equal(shown(day(today, '潮'.repeat(200))), '潮'.repeat(155) + '…')
  assert.equal(shown(day(today, 'a'.repeat(155))), 'a'.repeat(155))
  assert.equal(shown(day(today, '雨。\n' + '潮'.repeat(200))), '雨。 ' + '潮'.repeat(152) + '…')
})

test('startup reuses historical counts and keeps live edits and newly imported days current', async () => {
  const {cacheHistory, writingDays} = await import('../src/browse.ts')
  const today = '2026-03-03', live = day(today, '')
  const old = day('2026-03-01'), cut = {...day('2026-03-02',''), peakWords:3}
  const entries = days(old, cut, live)
  cacheHistory([...entries.values()], today, new Map([[old.date, 2], [cut.date, 0]]))
  Object.defineProperty(old, 'text', {get() { assert.fail('Recounted a historical entry') }})
  assert.deepEqual(writingDays(entries, today), {total:2,month:2,streak:1})
  live.text = 'Three new words'
  entries.set(old.date, day(old.date, ''))
  assert.deepEqual(writingDays(entries, today), {total:2,month:2,streak:2})
})

test('the switcher follows manuscript headings, manual names and dates, including an empty date', async () => {
  const {destinations} = await import('../src/switcher.ts')
  const c = {id:'a', title:'', text:'## [Řeka][map]'}
  const defs = {id:'b', title:'', text:'[map]: https://example.org'}
  const book: Project = {id:'book', kind:'story', title:'River', revision:1, updatedAt:10,
    chapters:[c, defs], archived:true}
  assert.equal(chapterName(book, c), 'Řeka')
  assert.equal(chapterName(book, defs), 'Scene 2')
  const first = destinations(days(day('2025-12-01')), new Map([[book.id, book]]), '2026-01-12')
  assert.equal(first('reka riv')[0]?.chapter, 'a')
  assert.equal(first('2025-12-31')[0]?.day, '2025-12-31')
  assert.equal(first('2025-02-29').length, 0)
  assert.equal(first('2026-05-01').length, 0)
  assert.equal(first('today')[0]?.day, '2026-01-12')
  c.text = '### Changed'
  assert.equal(chapterName(book,c), 'Changed')
  c.title = 'The Valley'
  assert.equal(chapterName(book,c), 'The Valley')
  // Titles have the quotes the writer types, and so does the query.
  for (const title of ['Anna’s “letters”', `Anna's "letters"`]) {
    const search = destinations(days({...day('2025-12-01'), title}), new Map(), '2026-01-12')
    for (const query of ["anna's", 'anna’s', '"letters', '“letters”']) assert.equal(search(query)[0]?.day, '2025-12-01', title + ' ' + query)
  }
})

test('reader highlighting uses visible offsets through markup, dates, entities and earlier notes', async () => {
  const {readerRange} = await import('../src/highlight.ts')
  const {searchText} = await import('../src/search-text.ts')
  const {markdown} = await import('../src/markdown.ts')
  const source = 'One[^a] **word**.\n\nOne *word* &amp; two.\n\n[^a]: word'
  const {text} = searchText(source)
  const article = document.createElement('article')
  article.innerHTML = '<p class="hint">Date</p>' + markdown(source)
  const start = text.indexOf('word &')
  assert.equal(readerRange(article,text,start,start+6)?.toString(), 'word &')
})

test('manuscripts sort by last edit either way, or by title as the writer reads it', async () => {
  const {bookOrder,sortBooks} = await import('../src/browse.ts')
  const books = (...titles: string[]) => titles.map((title, i): Project => ({id:String(i), kind:'book', title, revision:1, updatedAt:100 - i, archived:false, chapters:[]}))
  const sorted = (titles: string[], language = 'en-US') => sortBooks(books(...titles), 'title', [], [language]).map(p => p.title)
  const list = books('Now', 'Then', 'Once')
  assert.deepEqual(sortBooks(list, 'recent').map(p => p.title), ['Now', 'Then', 'Once'])
  assert.deepEqual(sortBooks(list, 'oldest').map(p => p.title), ['Once', 'Then', 'Now'])
  assert.deepEqual(list.map(p => p.title), ['Now', 'Then', 'Once'], 'the list itself stays as it was')
  assert.deepEqual(sorted(['zinc', 'Part 10', 'Émile', 'part 2', 'Zebra', 'Eton', 'Apple', 'emigrants']),
    ['Apple', 'emigrants', 'Émile', 'Eton', 'part 2', 'Part 10', 'Zebra', 'zinc'])
  // The article stays, as in Finder and Books. No title comes last.
  assert.deepEqual(sorted(['', 'The Quiet Flock', 'Quarry', '  ', 'A Salt Road', 'Under']), ['A Salt Road', 'Quarry', 'The Quiet Flock', 'Under', '', '  '])
  assert.deepEqual(sorted(['Chalupa', 'Hora', 'Cena', 'Čáp', 'Dům'], 'cs'), ['Cena', 'Čáp', 'Dům', 'Hora', 'Chalupa'])
  assert.deepEqual(sorted(['Öl', 'Zoo', 'Ofen'], 'de'), ['Ofen', 'Öl', 'Zoo'])
  assert.deepEqual(sorted(['Öl', 'Zoo', 'Ofen'], 'sv'), ['Ofen', 'Zoo', 'Öl'])
  // Of two with the same title, the one edited last comes first.
  assert.deepEqual(sortBooks(books('Draft', 'Draft').reverse(), 'title').map(p => p.id), ['0', '1'])
  // Those on screen keep their places, and any others follow.
  for (const order of ['recent', 'oldest', 'title'] as const)
    assert.deepEqual(sortBooks(books('D', 'B', 'C', 'A'), order, ['2', 'gone', '0']).map(p => p.title),
      order === 'recent' ? ['C', 'D', 'B', 'A'] : ['C', 'D', 'A', 'B'], order)
  assert.equal(bookOrder('title'), 'title')
  for (const kept of [undefined, null, 'constructor', 'a newer order', 3, {}]) assert.equal(bookOrder(kept), 'recent')
})
