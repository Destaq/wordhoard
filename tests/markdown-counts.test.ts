import test from 'node:test'
import assert from 'node:assert/strict'
import { blankEntry, countWords, dailyCount, projectSize, recordManuscriptEdit, words } from '../src/journal.ts'
import { renderMarkdown } from '../src/markdown.ts'
import { badgeStats } from '../src/badges.ts'
import { inspectProse } from '../src/insights.ts'
import { exportText } from '../src/transfer.ts'
import type { Project } from '../src/types.ts'

test('counts and prose analysis include code and exclude definitions', () => {
  for (const [source, expected] of [
    ['#### Red\n##### Blue\n###### Green', 'Red Blue Green'],
    ['[a **quiet** place](https://example.org/path?q=rain) [write](mailto:ink@example.org)', 'a quiet place write'],
    ['==revise== ~~soon~~ **very *bold***', 'revise soon very bold'],
    ['- [ ] unfinished\n- [x] finished\n- [X] checked', 'unfinished finished checked'],
    ['| sky | sea |\n| :--- | ---: |\n| cold | blue |', 'sky sea cold blue'],
    ['```typescript\nconst value = 42\n```', 'const value 42'],
    ['Word[^1].\n\n[^1]: A ==small== note.', 'Word'],
    ['> [^x]: An unreferenced note.\n\nNext.', 'Next'],
    ['1. *Řeka*\n2. don’t re-read', 'Řeka don’t re-read'],
    ['1945. We fled.\n\n1968. We returned.\n\n1989.', '1945 We fled 1968 We returned 1989'],
    ['003) First\n7) Last\n1968) Return\n\n> 123456. Later', 'First Last 1968 Return 123456 Later'],
  ] as const) {
    const tokens = expected.split(' ')
    assert.deepEqual(words(source), tokens, source)
    assert.equal(countWords(source), tokens.length, source)
    const report = inspectProse([source])
    assert.equal(report.total, tokens.length, source)
    for (const {text} of report.longest) assert.doesNotMatch(text, /https?:|mailto:|==|~~|\*|\[|\||```/)
  }
  assert.deepEqual(words('```md\n[^1]: Literal.\n```'), ['1', 'Literal'])
})

test('strip Markdown before sentence and dialogue analysis', () => {
  const source = '“[Don’t go](https://example.org/now).” she said.[^2]\n\n[^2]: ==Later== that day.'
  assert.deepEqual(inspectProse([source]), inspectProse(['“Don’t go.” she said.']))
})

test('hyphens formatted on either side of a compound stay attached in the reader and counts', () => {
  const source = '~~one‑~~off well*‐known* over**-ripe**'
  assert.deepEqual(words(source), ['one‑off', 'well‐known', 'over-ripe'])
  assert.equal(renderMarkdown(source), '<p><del>one‑</del>off well<em>‐known</em> over<strong>-ripe</strong></p>\n')
  assert.equal(inspectProse([source]).total, 3)
})

test('chapter counts, Craft and profile totals follow definitions in other chapters', () => {
  const first = {id:'1', title:'', text:'See [the map][city map].'}
  const last = {id:'2', title:'', text:''}
  const project: Project = {id:'p', title:'Book', kind:'book', archived:false, revision:1, updatedAt:1, chapters:[first,last]}
  assert.equal(projectSize(project), 5)
  last.text = '[city map]: https://example.org\n[^city]: A separate note.'
  assert.equal(projectSize(project), 3)
  assert.deepEqual(inspectProse([first.text,last.text]), inspectProse(['See the map.', '']))
  assert.equal(inspectProse([first.text,last.text], false).total, 5, 'journal days have separate definitions')
  assert.deepEqual(badgeStats([], [project], '2026-12-21').manuscripts, [{title:'Book', words:3}])
  last.text = ''
  assert.equal(projectSize(project), 5)
})

test('cached counts track links in prose after a table and scene divider', () => {
  const first = {id:'1', title:'', text:'A | B\n--- | ---\n⁂\nOne | Two | [Three][city map]'}
  const last = {id:'2', title:'', text:''}
  const project: Project = {id:'p', title:'Book', kind:'book', archived:false, revision:1, updatedAt:1, chapters:[first,last]}
  assert.equal(projectSize(project), 7)
  last.text = '[city map]: /map'
  assert.equal(projectSize(project), 5)
  last.text = ''
  assert.equal(projectSize(project), 7)
})

test('manuscript credit follows links defined in another chapter as definitions change', () => {
  const entry = blankEntry('2026-12-21')
  const first = {id:'1', title:'', text:''}
  const last = {id:'2', title:'', text:'[city map]: https://example.org'}
  const project: Project = {id:'p', title:'Book', kind:'book', archived:false, revision:1, updatedAt:1, chapters:[first,last]}
  const definition = last.text
  recordManuscriptEdit(entry, project, first, 'See [the map][city map].', 1, 'insertFromPaste')
  assert.deepEqual([entry.projectWords, dailyCount(entry), project.written, project.chapters[0]?.written], [3, 3, 3, 3])
  recordManuscriptEdit(entry, project, last, '', 2, 'deleteByCut')
  assert.deepEqual([projectSize(project), dailyCount(entry), project.chapters[0]?.credit?.words], [5, 5, 5])
  recordManuscriptEdit(entry, project, last, definition, 3, 'historyUndo')
  assert.deepEqual([projectSize(project), dailyCount(entry), project.chapters[0]?.credit?.words], [3, 3, 3])
})

test('quoted tasks and reference links contribute only their visible words to counts and Craft', () => {
  for (const [source, visible] of [
    ['> - [x] Draft', 'Draft'],
    ['See [another source][src]\n\n[src]: https://example.org/path', 'See another source'],
  ] as const) {
    assert.deepEqual(words(source), visible.split(' '))
    assert.equal(countWords(source), visible.split(' ').length)
    assert.deepEqual(inspectProse([source]), inspectProse([visible]))
  }
})

test('daily and exported counts agree while the journal export retains Markdown', () => {
  const entry = blankEntry('2026-12-21')
  entry.text = '- [x] [first draft](http://example.org)'
  assert.equal(dailyCount(entry), 2)
  const exported = exportText([entry])
  assert.match(exported, /=== WORDS: 2 ===/)
  assert.ok(exported.endsWith(entry.text))
})

test('autosave reuses formatted chapters and invalidates only readers of changed labels', async t => {
  const {Lexer}=await import('../src/vendor/marked.esm.ts')
  const reader={id:'reader',title:'',text:'> **[Here][City  Map]**'}
  const other={id:'other',title:'',text:'A [letter][ink].[^1]\n\n[^1]: Footnote.\n\n[ink]: /'}
  const defs={id:'defs',title:'',text:'[^1]: Local note'}
  const project: Project={id:'p',kind:'book',title:'Book',archived:false,revision:1,updatedAt:1,chapters:[reader,other,defs]}
  const day=blankEntry('2026-12-21')
  assert.equal(projectSize(project),5)
  await Promise.resolve()
  const parsed=new Set<string>(), lex=Lexer.prototype.lex
  Lexer.prototype.lex=function(text) { parsed.add(text); return lex.call(this,text) }
  t.after(()=>{Lexer.prototype.lex=lex})
  recordManuscriptEdit(day,project,defs,'[city map]: /one',1)
  assert.equal(dailyCount(day),0)
  assert.equal(projectSize(project),3)
  assert.ok(parsed.has(reader.text))
  assert.ok(!parsed.has(other.text))
  parsed.clear()
  recordManuscriptEdit(day,project,defs,'[city map]: /two\n[unrelated]: /',2)
  await Promise.resolve()
  assert.equal(projectSize(project),3)
  assert.ok(!parsed.has(reader.text))
  assert.ok(!parsed.has(other.text))
  recordManuscriptEdit(day,project,defs,'',3)
  assert.equal(dailyCount(day),0)
  assert.equal(projectSize(project),5)
  assert.ok(parsed.has(reader.text))
  parsed.clear()
  await Promise.resolve()
  assert.equal(projectSize(project),5)
  assert.deepEqual([...parsed],[])
})
