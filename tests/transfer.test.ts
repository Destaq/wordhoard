import test from 'node:test'
import assert from 'node:assert/strict'
import type { Entry, Project } from '../src/types.ts'
import { blankEntry, dailyCount, done, iso } from '../src/journal.ts'
import { exportBackup, exportText, parseDayDrafts, parseFile, parseImport, parseProjects, previewImport } from '../src/transfer.ts'

const today = '2026-12-20'
const example = [
  '===== ENTRY =====',
  '=== DATE: 2023-08-30 ===',
  '=== TITLE: Wednesday, August 30th, 2023 ===',
  '=== WORDS: 822 ===',
  '=== MINUTES: 2 ===',
  '=== BODY ===',
  'A short excerpt.',
].join('\n')

test('a monthly journal export handles BOM, CRLF and multiple days', () => {
  const second = example.replace('2023-08-30', '2023-08-31')
    .replace('MINUTES: 2', 'MINUTES: 1.5').replace('A short excerpt.', '  čeština\n\nБългарски! 🪶')
  const raw = '\uFEFF' + [example, second].join('\n\n').replaceAll('\n', '\r\n')
  const [first, last] = parseFile('journal-2023-08.txt', raw, today)
  assert.ok(first && last)
  assert.equal(first.date, '2023-08-30')
  assert.equal(first.text, 'A short excerpt.')
  assert.equal(first.activeMs, 120000)
  assert.equal(first.peakWords, 822)
  assert.equal(first.startedAt, null)
  assert.equal(last.date, '2023-08-31')
  assert.equal(last.text, '  čeština\n\nБългарски! 🪶')
  assert.equal(last.activeMs, 90000)
})

test('text export preserves paragraphs and spacing, using the current word count', () => {
  const entries = [
    { ...blankEntry('2024-02-29'), text: '\nMonday  evening.\n\n', peakWords: 750, activeMs: 120000 },
    { ...blankEntry('2024-03-01'), text: '  An idea\n\n   \n', peakWords: 2, activeMs: 60000 },
  ]
  const output = exportText(entries)
  assert.match(output, /^===== ENTRY =====\n=== DATE: 2024-02-29 ===\n=== TITLE: .*2024 ===\n=== WORDS: 2 ===\n=== MINUTES: 2 ===\n=== BODY ===\n/)
  const reread = parseFile('month.txt', output, today)
  const contents = ({date, text, activeMs}: Entry) => ({date, text, activeMs})
  assert.deepEqual(reread.map(contents), entries.map(contents))
})

test('raw Markdown and text use the filename or supplied local day', () => {
  const raw = '# Flow draft\n\n  This is mine.  \n'
  const [md] = parseFile('draft.md', raw, today)
  assert.ok(md)
  assert.equal(md.date, today)
  assert.equal(parseFile('undated.md', raw)[0]?.date, iso())
  assert.equal(md.text, raw)
  assert.equal(parseFile('Journal_2024-02-29.txt', 'Two words', today)[0]?.date, '2024-02-29')
  assert.equal(parseFile('draft.txt', 'one '.repeat(750), today)[0]?.peakWords, 0)
})

test('bulk writing imported today earns no goal or peak and previous dates retain their history', () => {
  const text = 'one '.repeat(750)
  const raw = JSON.stringify({entries:[{date:today,text}]})
  const monthly = example.replace('2023-08-30', today).replace('A short excerpt.', text)
  for (const [file, data] of [['draft.md',text], ['snapshot.json',raw], ['month.txt',monthly]] as const) {
    const [entry] = parseImport(file, data, today).entries
    assert.ok(entry)
    assert.equal(entry.entered, 0)
    assert.equal(entry.journalBulk, undefined)
    assert.equal(entry.peakWords, 0)
    assert.equal(dailyCount(entry), 0)
    assert.equal(done(entry), false)
  }
  assert.equal(dailyCount(parseFile('draft.txt', 'one '.repeat(99), today)[0]), 99)
  assert.equal(dailyCount(parseFile('draft.txt', 'one '.repeat(100), today)[0]), 0)
  assert.equal(dailyCount(parseFile('2026-12-19.txt', text, today)[0]), 750)
  const [short] = parseFile('month.txt', example.replace('2023-08-30', today), today)
  assert.equal(short?.peakWords, 3)
  assert.equal(done(short), false)
})

test('a full backup preserves ledger balances and previously earned credit from today', () => {
  const text = 'one '.repeat(500)
  for (const fields of [{journalBulk:100,projectDeficit:150,peakWords:400}, {startedAt:3,peakWords:500},
    {entered:0,projectGrowth:0,projectEntered:0}, {legacyCredit:490,entered:600,projectGrowth:-75,projectEntered:500,peakWords:500}]) {
    const entry = {...blankEntry(today), text, ...fields}
    const restored = parseImport('backup.json', exportBackup([entry]), today).entries
    assert.deepEqual(restored, [entry])
    assert.equal(dailyCount(restored[0]), dailyCount(entry))
  }
  const snapshot = JSON.stringify({entries:[{date:today, text, journalBulk:400, projectDeficit:50}]})
  assert.equal(parseFile('backup.json', snapshot, today)[0]?.peakWords, 50)
})

test('rechecking inferred goals reuses submission time and preserves recorded activity', () => {
  const text = 'one '.repeat(40)
  const saved: Entry = {...blankEntry(today), text, goal: 40, startedAt: 101, completedAt: 125,
    peakWords: 40, timeline: [[101, 12], [125, 40]]}
  const files = [
    ['draft.md', text],
    ['month.txt', example.replace('2023-08-30', today).replace('A short excerpt.', text)],
    ['old.json', JSON.stringify({entries: [{date: today, text}]})],
  ] as const
  const submitted = 600_000
  for (const [name, data] of files) {
    const preview = previewImport(name, data, today)
    assert.equal(preview.entries[0]?.startedAt, null)
    const [initial] = preview.submit({today, goal: 750}, submitted).entries
    const [retried] = preview.submit({today, goal: 40}, submitted).entries
    assert.equal(initial?.completedAt, null)
    assert.equal(retried?.startedAt, submitted)
    assert.equal(retried?.completedAt, submitted)
    assert.deepEqual(retried?.timeline, [[submitted, 40]])
    assert.deepEqual(initial?.timeline, [[submitted, 40]])
  }
  const backup = previewImport('backup.json', exportBackup([saved]), today)
  assert.deepEqual(backup.submit({today, goal: 750}, submitted).entries, [saved])
})

test('partial, ambiguous or impossible dates do not silently become today', () => {
  for (const date of ['0000-01-01', '2024-02', '2024-', '2023-02-29', '2025-11-31', '2026-1-2', '2024-13-01']) {
    assert.throws(() => parseFile(date + '.md', 'draft', today), /date/i)
    assert.throws(() => parseFile('month.txt', example.replace('2023-08-30', date), today), /date/i)
  }
  assert.throws(() => parseFile('2023-01-01_2024-01-01.txt', 'draft', today), /date/i)
  assert.throws(() => parseFile('draft.txt', 'draft', '2026-02-29'), /date/i)
  assert.throws(() => parseFile('draft.md', '   ', today), /empty/i)
})

test('journal export errors identify unexpected text and missing separators', () => {
  assert.throws(() => parseFile('month.txt', 'Draft\n' + example, today), /Unexpected text.*journal export/)
  const missing = example + '\n\n' + example.replace('===== ENTRY =====', '')
  assert.throws(() => parseFile('month.txt', missing, today), /journal export.*ENTRY separator/)
})

test('a broken second section fails the whole import', () => {
  for (const damaged of [
    example.replace('2023-08-30', 'wrong'),
    example.replace('=== BODY ===', ''),
    example.replace('MINUTES: 2', 'MINUTES: -1'),
    '===== ENTRY =====',
  ]) {
    assert.throws(() => parseFile('month.txt', example + '\n\n' + damaged, today))
  }
})

test('JSON backups and server snapshots restore all fields and arbitrary text', () => {
  const entries: Entry[] = [{
    ...blankEntry('2023-10-10'), text: '\t🖊️\r\n===== ENTRY =====\n  ', revision: 3,
    updatedAt: 1728705512222, startedAt: 1728705200001, completedAt: 1728705512111,
    activeMs: 301234, timeTo750Ms: 299842, breaks: 2, peakWords: 901,
    goal: 850, projectWords: 325, timeline: [[1728705200001, 21], [1728705512111, 900]],
  }, { ...blankEntry(today), goal: 750, projectWords: 0, timeline: [] }]
  assert.deepEqual(parseFile('local.JSON', exportBackup(entries), today), entries)
  assert.deepEqual(parseFile('snapshot.json', JSON.stringify({ entries }), today), entries)
  assert.deepEqual(parseFile('empty.json', exportBackup([]), today), [])
})

test('malformed backups fail clearly without falling back to plain text', () => {
  for (const source of [
    '{', '{}', '{"entries":{}}', '{"entries":[null]}',
    '{"version":20,"entries":[]}', '{"entries":[{"date":"2026-05-10","text":false}]}',
    '{"entries":[{"date":"2026-05-10","text":"ok","activeMs":-12}]}',
    '{"entries":[{"date":"2026-02-29","text":"ok"}]}',
  ]) {
    assert.throws(() => parseFile('backup.json', source, today))
  }
})

test('older snapshots and text imports default to the original daily goal', () => {
  const snapshot = JSON.stringify({ entries: [{ date: today, text: 'Old draft' }] })
  for (const [file, text] of [['old.json', snapshot], ['draft.md', 'Old draft'], ['monthly.txt', example]] as const) {
    const [entry] = parseFile(file, text, today)
    assert.ok(entry)
    assert.equal(entry.goal, 750)
    assert.equal(entry.projectWords, 0)
    assert.equal(entry.timeline.length, entry.date === today ? 1 : 0)
    assert.deepEqual(parseProjects(file, text), [])
  }
  assert.deepEqual(JSON.parse(exportBackup([])), { version: 1, entries: [], projects: [], dayDrafts: [] })
})

test('only new writing dated today inherits the configured goal, and backups keep explicit goals', () => {
  const existing = new Map([[today, {...blankEntry(today), goal: 50, revision: 2}]])
  const text = 'word '.repeat(60)
  for (const [name, data] of [['journal.md', text], ['old.json', JSON.stringify({entries:[{date:today,text}]})]] as const) {
    const [entry] = parseImport(name, data, today, 100, existing).entries
    assert.ok(entry)
    assert.equal(entry.goal, 50)
    assert.equal(entry.entered, 60)
    assert.equal(done(entry), true)
    assert.equal(entry.breaksAtGoal, 0)
    assert.ok(entry.completedAt)
    assert.deepEqual(entry.timeline, [[entry.completedAt, 60]])
    assert.equal(parseImport(name, data, today, 100).entries[0]?.goal, 100)
  }
  const saved = {...blankEntry(today), text, goal: 500, entered: 60, peakWords: 60}
  const restored = parseImport('backup.json', exportBackup([saved]), today, 100, existing)
  assert.deepEqual(restored.entries, [saved])
  assert.equal(parseImport('2026-12-19.md', text, today, 100, existing).entries[0]?.goal, 750)
})

test('invalid daily goals, counts and session samples are rejected', () => {
  for (const fields of [
    { goal: null }, { goal: 0 }, { goal: 100001 }, { goal: 0.5 }, { projectWords: -1 },
    { journalBulk: 0.1 }, { journalBulk: 1e7 + 1 }, { projectDeficit: -1 }, { projectDeficit: null },
    { legacyCredit: -1 }, { legacyCredit: 1e7 + 1 }, { entered: -1 }, { entered: 0.5 }, { projectEntered: -1 }, { projectGrowth: -1e7 - 1 }, { projectGrowth: null },
    { projectWords: 1e7 + 1 }, { timeline: null }, { timeline: [null] }, { timeline: [1, 2] },
    { timeline: [[1, 2, 3]] }, { timeline: [[3, -1]] }, { timeline: [[-1, 3]] },
    { timeline: [[0, 0.5]] }, { timeline: [['1', 42]] }, { timeline: Array.from({length: 5001}, () => [0, 0]) },
  ]) {
    const source = JSON.stringify({ entries: [{ ...blankEntry(today), ...fields }] })
    assert.throws(() => parseFile('backup.json', source), /invalid/i)
  }
})

const manuscript: Project = {
  id: '5fc9d713-90ab-4359-9113-bcda453bd58a', title: 'The orchard', kind: 'book',
  revision: 42, updatedAt: 1728705512222, archived: false,
  chapters: [
    { id: 'eea54a96-9979-4ad4-a5e4-8ed33d397fa8', title: 'The trees', text: 'Dawn.\r\n\r\n  🌳' },
    { id: 'b6f74076-cc30-45ae-8d35-6c524547faef', title: 'Dusk', text: '\n\tPříběh\n' },
  ],
}

test('backups and snapshots preserve project order, chapter text and archived stories', () => {
  const projects: Project[] = [
    manuscript,
    { ...manuscript, id: '196f7454-6716-4f16-94bd-a97da13d3e84', kind: 'story', title: '', archived: true, chapters: [] },
  ]
  const entries: Entry[] = [{ ...blankEntry(today), goal: 400, projectWords: 490, timeline: [[1000, 490]] }]
  for (const source of [exportBackup(entries, projects), JSON.stringify({ entries, projects })]) {
    const [entry] = parseFile('backup.json', source)
    assert.ok(entry)
    assert.equal(entry.goal, 400)
    assert.equal(entry.projectWords, 490)
    assert.deepEqual(entry.timeline, [[1000, 490]])
    assert.deepEqual(parseProjects('backup.JSON', '\uFEFF' + source), projects)
  }
  assert.deepEqual(parseFile('only-projects.json', exportBackup([], projects)), [])
})

test('invalid projects and ambiguous IDs fail before any work is imported', () => {
  const [chapter] = manuscript.chapters
  for (const fields of [
    { id: 'not-an-id' }, { title: '🐦'.repeat(1025) }, { title: null }, { kind: 'journal' },
    { archived: 0 }, { revision: -1 }, { updatedAt: '2026-03-16' }, { chapters: {} },
    { chapters: [null] }, { chapters: [chapter, chapter] }, { chapters: [{ ...chapter, id: '' }] },
    { chapters: [{ ...chapter, text: null }] }, { chapters: [{ ...chapter, title: undefined }] },
  ]) {
    assert.throws(() => parseProjects('bad.json', JSON.stringify({ entries: [], projects: [{ ...manuscript, ...fields }] })))
  }
  assert.throws(() => parseProjects('bad.json', exportBackup([], [manuscript, manuscript])), /duplicate/i)
  assert.throws(() => parseProjects('bad.json', '{"entries":[],"projects":null}'))
  assert.throws(() => parseProjects('bad.json', '{'))
})

const [firstChapter] = manuscript.chapters
assert.ok(firstChapter)
const historicalChapter = {
  date: '2024-02-29', projectId: manuscript.id, chapterId: firstChapter.id,
  projectTitle: 'Before the orchard', title: 'The old oak', text: '  První kapitola.\r\n\n🌱',
  updatedAt: 1709211600000,
}

test('whole backups and snapshots preserve daily drafts independently of the current manuscript', () => {
  const dayDrafts = [
    historicalChapter,
    { ...historicalChapter, date: '2024-03-01', title: '', text: '', updatedAt: 0 },
    { ...historicalChapter, projectId: 'cb89aea4-6180-4bfc-a59c-725b3bbc4f09', projectTitle: '' },
  ]
  const entries = [{ ...blankEntry(today), title: 'A new beginning' }]
  const projects = [{ ...manuscript, credit: { date: today, words: 87 } }]
  const backup = exportBackup(entries, projects, dayDrafts)
  assert.deepEqual(parseDayDrafts('whole.JSON', '\uFEFF' + backup), dayDrafts)
  assert.deepEqual(parseProjects('whole.json', backup), projects)
  assert.deepEqual(parseFile('whole.json', backup), entries)
  const snapshot = JSON.stringify({ entries: [], projects: [], dayDrafts })
  assert.deepEqual(parseDayDrafts('snapshot.json', snapshot), dayDrafts)
})

test('old backups and standalone writing have no daily drafts', () => {
  assert.deepEqual(parseDayDrafts('empty.json', exportBackup([])), [])
  assert.deepEqual(parseDayDrafts('old.json', '{"entries":[]}'), [])
  assert.deepEqual(parseDayDrafts('journal.md', 'One day'), [])
  assert.deepEqual(parseDayDrafts('monthly.txt', example), [])
  assert.throws(() => parseDayDrafts('old.json', '{"version":99,"entries":[]}'), /Wordhoard/)
})

test('daily drafts are checked as a batch before import', () => {
  const malformed = [
    { date: '2023-02-29' }, { projectId: null }, { chapterId: 'not-an-id' },
    { chapterId: [historicalChapter.chapterId] }, { projectId: historicalChapter.projectId.toUpperCase() },
    { title: null }, { projectTitle: '🐦'.repeat(1025) }, { title: 'é'.repeat(2049) },
    { text: undefined }, { text: '\ud800' }, { updatedAt: 253402300800000 }, { updatedAt: false },
    { updatedAt: -1 }, { updatedAt: 0.1 },
  ]
  for (const change of malformed) {
    const drafts = [historicalChapter, { ...historicalChapter, ...change }]
    assert.throws(() => parseDayDrafts('bad.json', JSON.stringify({ entries: [], dayDrafts: drafts })), /invalid/i)
  }
  for (const invalid of [{}, null, [null]]) {
    assert.throws(() => parseDayDrafts('bad.json', JSON.stringify({ entries: [], dayDrafts: invalid })), /invalid/i)
  }
  const repeated = [historicalChapter, historicalChapter]
  assert.deepEqual(parseDayDrafts('same.json', exportBackup([], [], repeated)), repeated)
})

test('chapter copies enforce the 16 MiB UTF-8 limit per draft', () => {
  const text = 'é'.repeat(8 * 1024 ** 2)
  const draft = { ...historicalChapter, title: '🐦'.repeat(1024), text, updatedAt: 253402300799999 }
  assert.equal(parseDayDrafts('large.json', exportBackup([], [], [draft]))[0]?.text.length, text.length)
  const over = { ...draft, text: text + 'a' }
  assert.throws(() => parseDayDrafts('large.json', exportBackup([], [], [over])), /invalid/i)
})

test('credit for removed words survives backups exactly when provided', () => {
  const credit = { date: today, words: 12 }
  for (const fields of [{}, { removed: 0 }, { removed: 10_000_000 }]) {
    const projects = [{ ...manuscript, credit: { ...credit, ...fields } }]
    assert.deepEqual(parseProjects('backup.json', exportBackup([], projects)), projects)
  }
  for (const removed of [-1, 1.5, '2', null, false, 10_000_001]) {
    const projects = [{ ...manuscript, credit: { ...credit, removed } }]
    assert.throws(() => parseProjects('bad.json', JSON.stringify({ entries: [], projects })), /removed/i)
  }
  assert.throws(() => parseProjects('bad.json', JSON.stringify({ entries: [], projects: [{ ...manuscript, credit: null }] })), /credit/i)
})

test('backups keep paste credit and net words written per manuscript and chapter', () => {
  const projects = [{
    ...manuscript, written: 12, credit: { date: today, words: 2, removed: 0, pasted: 400 },
    chapters: manuscript.chapters.map((chapter, i) => ({ ...chapter, written: i ? 15 : -3 })),
  }]
  assert.deepEqual(parseProjects('backup.json', exportBackup([], projects)), projects)
})

test('backups retain signed manuscript and chapter growth separately from words entered', () => {
  const projects = [{
    ...manuscript, credit: { date: today, words: 0, entered: 501, growth: -75 },
    chapters: [{ ...firstChapter, credit: { date: today, words: 501, entered: 501, growth: 900 } }],
  }]
  assert.deepEqual(parseImport('backup.json', exportBackup([], projects), today).projects, projects)
})

test('removed chapters retain only counters, with IDs distinct from each other and live chapters', () => {
  const removed = {id:'14ecb4be-c5d1-45b0-9013-d9556ab94921', written:300,
    credit:{date:today, words:0, growth:-150, entered:200}}
  const restore = (removedChapters: unknown) => parseProjects('backup.json',
    JSON.stringify({entries:[], projects:[{...manuscript, removedChapters}]}))
  const [project] = restore([{...removed, title:'Old title', text:'Old prose'}])
  assert.deepEqual(project?.removedChapters, [removed])
  assert.ok(project)
  assert.deepEqual(parseProjects('backup.json', exportBackup([], [project])), [project])
  for (const counters of [null, {}, [null], [removed, removed], [{...removed, id:firstChapter.id}],
    [{...removed, id:'invalid'}], [{...removed, written:-1}], [{...removed, written:1.5}],
    [{...removed, credit:undefined}], [{...removed, credit:{...removed.credit, entered:-1}}]]) {
    assert.throws(() => restore(counters), /invalid/i)
  }
})

test('backup word counts must be integers in the same ranges the server accepts', () => {
  for (const fields of [
    { written: -1 }, { written: '5' }, { written: 10_000_001 },
    { chapters: [{ ...firstChapter, written: -10_000_001 }] },
    { chapters: [{ ...firstChapter, written: 0.5 }] },
    { credit: { date: today, words: 1, pasted: -1 } },
    { credit: { date: today, words: 1, pasted: null } },
    { credit: { date: today, words: 1, entered: -1 } },
    { credit: { date: today, words: 1, growth: -10_000_001 } },
  ]) {
    const source = JSON.stringify({ entries: [], projects: [{ ...manuscript, ...fields }] })
    assert.throws(() => parseProjects('bad.json', source), /word count/i)
  }
})

test('a full backup keeps credit for cuts, individual chapters and breaks at the goal',()=>{
  const entries=[{...blankEntry(today),breaks:2,breaksAtGoal:0}]
  const projects=[{...manuscript,written:150,credit:{date:today,words:30,cut:12,pasted:320},
    chapters:[{...firstChapter,written:150,credit:{date:today,words:30,pasted:320}}]}]
  const backup=exportBackup(entries,projects)
  assert.deepEqual(parseFile('test.json',backup),entries)
  assert.deepEqual(parseProjects('test.json',backup),projects)
})

test('an oversized sixth monthly entry fails before the first batch', () => {
  const days = Array.from({length: 6}, (_, i) =>
    example.replace('2023-08-30', '2023-08-0' + (i + 1))
      .replace('A short excerpt.', 'a'.repeat((i === 5 ? 2049 : 1536) * 1024)))
  assert.throws(() => parseImport('month.txt', days.join('\n\n'), today), /2 MiB/)
  assert.throws(() => parseImport('month.txt', example.replace('Wednesday', 'é'.repeat(2049)), today), /title/)
  assert.throws(() => parseImport('draft.md', 'é'.repeat(1024 ** 2 + 1), today), /2 MiB/)
})

test('older backup credit fields are still validated and preserved', () => {
  const projects = [{...manuscript, credit: {date: today, words: 1, clipboard: 'abcdef0123456789:0021'},
    chapters: [{...firstChapter, credit: {date: today, words: 1, marks: '2'}}]}]
  assert.deepEqual(parseProjects('book.json', exportBackup([], projects)), projects)
  for (const fields of [{marks:'21x'}, {clipboard:'no fingerprint'}, {marks:12}, {clipboard:null}]) {
    const credit = {date:today, words:0, ...fields}
    const source = JSON.stringify({entries:[], projects:[{...manuscript,credit}]})
    assert.throws(() => parseProjects('bad.json', source), /credit/)
  }
})
