import assert from 'node:assert/strict'
import test from 'node:test'
import { findMatches, manuscriptChanges, replaceMatches, type FindOptions } from '../src/find-text.ts'
import { searchText } from '../src/search-text.ts'
import { blankEntry, dailyCount, replaceChapters } from '../src/journal.ts'
import type { Chapter, Project } from '../src/types.ts'

function all(source: string, query: string, replacement: string, options: FindOptions = {}) {
  const view = searchText(source)
  return replaceMatches(source, view.text, findMatches(view, query, options), replacement)
}

test('replace all uses non-overlapping literal matches and never searches its own output', () => {
  assert.equal(all('aaaaa', 'aa', 'aaa'), 'aaaaaaa')
  assert.equal(all('a.b aXb a.b', 'a.b', '$& $1'), '$& $1 aXb $& $1')
  assert.equal(all('d’Art d\'Art', "d'Art", 'D'), 'D D')
  assert.equal(all('<!-- old --> old', 'old', 'new'), '<!-- new --> new')
  assert.equal(all('no change', '', 'never'), 'no change')
  assert.equal(all('one two three', 'two ', ''), 'one three')
  assert.equal(all('🦦 Bob\r\nAda\n\nBob', 'Bob', 'Jo'), '🦦 Jo\r\nAda\n\nJo')
})

test('whole words and case distinguish a name from compounds, numbers and Unicode letters', () => {
  const source = 'Ada ADA Ada’s Ada123 Ada_II Adaž ŠAda Adax Ada\u0301 Ada.'
  assert.equal(all(source, 'Ada', 'Eve', {wholeWord:true}),
    'Eve Eve Eve’s Ada123 Ada_II Adaž ŠAda Adax Ada\u0301 Eve.')
  assert.equal(all(source, 'Ada', 'Eve', {wholeWord:true, caseSensitive:true}),
    'Eve ADA Eve’s Ada123 Ada_II Adaž ŠAda Adax Ada\u0301 Eve.')
  assert.equal(all('Růža růža', 'Růža', 'Iva', {caseSensitive:true}), 'Iva růža')
})

test('formatted prose can be renamed without replacing hidden notes, link destinations or Markdown', () => {
  const source = '# **Bob**\n\n*Bob* and [Bob](https://site/Bob) found Bob[^Bob].\n\n[^Bob]: Bob'
  assert.equal(all(source, 'Bob', 'Ada'),
    '# **Ada**\n\n*Ada* and [Ada](https://site/Bob) found Ada[^Bob].\n\n[^Bob]: Bob')
  assert.equal(all('B**ob** and **Bo**b', 'Bob', 'Ada'), 'Ada and **Ada**')
  assert.equal(all('Tom &amp; **Jerry**', '&', 'and'), 'Tom and **Jerry**')
  assert.equal(all('B[^a]ob\n\n[^a]: Bob', 'Bob', 'Ada'), 'Ada[^a]\n\n[^a]: Bob')
  assert.equal(all('**Bob** and Bob', 'Bob', ''), ' and ')
  assert.equal(all('<p>Bo<strong>b</strong></p>', 'Bob', 'Ada'), '<p>Ada<strong></strong></p>')
  assert.equal(all('[Bob] and [Bob][]\n\n[Bob]: https://site/Bob', 'Bob', 'Ada'),
    '[Ada][Bob] and [Ada][Bob]\n\n[Bob]: https://site/Bob')
  assert.throws(() => all('Bob was here', 'Bob', '#'), /Markdown/)
})

test('a match lies on its own words after a tag in a quote or list, and on a backslash that shows', () => {
  const words = (source: string, query: string) =>
    findMatches(searchText(source), query).map(({start, end}) => source.slice(start, end) + ' ' + start)
  assert.deepEqual(words('> <i>\n> dust\n> > dust\n\ndust', 'dust'), ['dust 8', 'dust 17', 'dust 23'])
  assert.deepEqual(words('1. <Li>\n   dust\n   and dust', 'dust'), ['dust 11', 'dust 23'])
  assert.deepEqual(words('one \\\\ two \\* three', '\\'), ['\\ 5'])
  assert.equal(all('one \\\\ two', '\\', 'or'), 'one or two')
})

test('find and replace keep table cells separate, including in the manuscript plan', () => {
  const table = '| First | Last | City |\n| --- | --- | --- |\n| Bob | Miller | London |'
  const project: Project = {id:'book', title:'Book', kind:'book', revision:1, updatedAt:2, archived:false, chapters:[
    {id:'1', title:'', text:table}, {id:'2', title:'', text:'Bob Miller left.'},
  ]}
  assert.deepEqual(findMatches(searchText(table), 'Bob Miller'), [])
  assert.deepEqual(findMatches(searchText(table), 'Bob '), [])
  assert.deepEqual(findMatches(searchText(table), ' Miller'), [])
  assert.equal(all(table, 'Bob Miller', 'Anne James'), table)
  assert.deepEqual(manuscriptChanges(project, 'Bob Miller', 'Anne James').map(c => c.text), ['Anne James left.'])
  assert.equal(all(table, 'Bob', 'Anne James'), table.replace('Bob', 'Anne James'))
  assert.equal(all(table.replace('Bob', 'Bob\\|Miller'), 'Bob|Miller', 'Anne'), table.replace('Bob', 'Anne'))
  assert.equal(all(table.replace('Miller', 'Bob Bob'), 'Bob Bob', 'Jo'), table.replace('Miller', 'Jo'))
})

test('deleting the first cell cannot shift a row with no leading pipe', () => {
  const table = 'First | Last | City\n--- | --- | ---\nBob | Miller | London'
  assert.throws(() => all(table, 'Bob', ''), /table/i)
})

test('a replacement spanning a link cannot discard its destination or move text into the label', () => {
  const text = 'Ann [*Lee*](https://source) walked.'
  const project: Project = {id:'book', title:'Book', kind:'book', revision:1, updatedAt:2, archived:false, chapters:[
    {id:'1', title:'', text:'Ann Lee ran.'}, {id:'2', title:'', text},
  ]}
  assert.throws(() => manuscriptChanges(project, 'Ann Lee', 'Amy Lee'), /link/i)
  assert.throws(() => all(text, 'Lee walked', 'Lee ran'), /link/i)
  assert.throws(() => all(text, 'Lee', ''), /link/i)
  assert.equal(all(text, 'Lee', 'Day'), 'Ann [*Day*](https://source) walked.')
  assert.equal(all('[Ann *Lee*](https://source)', 'Ann Lee', 'Ada'), '[Ada](https://source)')
})

test('replacing repeated list text uses the source tab before each occurrence', () => {
  const text = '- First\n\tBob arrived.\n\nBob arrived.'
  const view = searchText(text)
  const matches = findMatches(view, 'Bob')
  assert.deepEqual(matches.map(m => m.start), [text.indexOf('Bob'), text.lastIndexOf('Bob')])
  assert.equal(replaceMatches(text, view.text, matches.slice(0, 1), 'Eve'), text.replace('Bob', 'Eve'))
  assert.equal(all(text, 'Bob', 'Eve'), text.replaceAll('Bob', 'Eve'))
})

test('the manuscript plan holds all proposed changes, including labels with definitions in other chapters', () => {
  const project: Project = {id:'book', title:'Book', kind:'book', revision:1, updatedAt:2, archived:false, chapters:[
    {id:'1', title:'Bob', text:'[Bob] left. Bob returned.'},
    {id:'2', title:'', text:'[Bob]: https://site/Bob\n\n[^t]: Bob'},
    {id:'3', title:'', text:'Bob[^t] and Bobby saw **Bob**.'},
  ]}
  const original = structuredClone(project)
  const plan = manuscriptChanges(project, 'Bob', 'Ana', {wholeWord:true})
  assert.deepEqual(project, original)
  assert.deepEqual(plan.map(c => [c.chapter.id, c.text, c.matches.length]), [
    ['1', '[Ana][Bob] left. Ana returned.', 2],
    ['3', 'Ana[^t] and Bobby saw **Ana**.', 2],
  ])
  assert.deepEqual(manuscriptChanges(project, 'Bob', 'Bob'), [])
})

test('the manuscript plan keeps both surviving occurrences across mixed line endings', () => {
  const entry = blankEntry('2026-11-01')
  const credit = {date:entry.date, words:2}
  const prefix = '🌧\r\n', row = 'rain rain', a = prefix.length, b = a + row.length + 1
  const chapter:Chapter = {id:'a', title:'', text:prefix + row + '\n' + row, written:2, frozen:0, credit,
    origins:[[0,a,'legacy'],[a,a+5,'typed',entry.date],[a+5,b+5,'imported'],[b+5,b+9,'typed',entry.date]]}
  const project: Project = {id:'book', title:'Book', kind:'book', revision:1, updatedAt:2, archived:false,
    written:2, frozen:0, credit, chapters:[chapter]}
  const changes = manuscriptChanges(project, 'rain ', '')
  const plan = new Map(changes.map(c => [c.chapter.id, {matches:c.matches, replacement:''}]))
  replaceChapters(entry, project, new Map(changes.map(c => [c.chapter.id, c.text])), 3, plan)
  assert.equal(chapter.text, prefix + 'rain\nrain')
  assert.deepEqual(chapter.origins, [[0,a,'legacy'],[a,a+5,'imported'],[a+5,a+9,'typed',entry.date]])
  assert.equal(dailyCount(entry), 1)
})

test('a manuscript rename changes the size of each chapter without awarding a single new word', () => {
  const entry = blankEntry('2026-11-01')
  const project: Project = {id:'book', title:'Book', kind:'book', revision:1, updatedAt:2, archived:false, written:3, chapters:[
    {id:'a', title:'', text:'Ann. Ann.', written:2},
    {id:'b', title:'', text:'**Ann**', written:1},
  ]}
  for (const [from, to, growth] of [['Ann', 'Ann May', 1], ['Ann May', '', -1]] as const) {
    const changes = manuscriptChanges(project, from, to)
    const edited = replaceChapters(entry, project, new Map(changes.map(c => [c.chapter.id, c.text])))
    assert.deepEqual(edited, ['a', 'b'])
    assert.deepEqual(project.chapters.map(c => c.text.match(/\w+/g)?.length??0), [2+2*growth,1+growth])
    assert.deepEqual(project.chapters.map(c => c.credit?.words), [0, 0])
    assert.deepEqual(project.chapters.map(c => c.written), [2, 1])
    assert.equal(project.written, 3)
    assert.equal(entry.projectWords, 0)
    assert.equal(entry.peakWords, 0)
    assert.equal(dailyCount(entry), 0)
  }
})
