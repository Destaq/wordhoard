import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { gzipSync } from 'node:zlib'
import type { Entry, Project } from '../src/types.ts'
import { blankEntry, dailyCount, done, iso } from '../src/journal.ts'
import { exportBackup, exportRecovery, exportText, importBatches, parseDayDrafts, parseFile, parseImport, parseProjects, previewImport, readCompressed } from '../src/transfer.ts'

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
  assert.equal(first.peakWords, 0)
  assert.equal(dailyCount(first), 0)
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
  assert.match(output, /^Wordhoard journal text v2\n===== ENTRY =====\n=== DATE: 2024-02-29 ===\n=== TITLE: .*2024 ===\n=== WORDS: 2 ===\n=== MINUTES: 2 ===\n=== BODY ===\n/)
  const reread = parseFile('month.txt', output, today)
  const contents = ({date, text, activeMs}: Entry) => ({date, text, activeMs})
  assert.deepEqual(reread.map(contents), entries.map(contents))
  assert.deepEqual(reread.map(entry => dailyCount(entry)), [0, 0])
})

test('yesterday’s uncredited text cannot become a goal through the WORDS header', () => {
  const day = {...blankEntry('2026-12-19'), text:'rain '.repeat(750), entered:0}
  const [entry] = parseFile('monthly.txt', exportText([day]), today)
  assert.ok(entry)
  assert.equal(dailyCount(entry), 0)
  assert.equal(done(entry), false)
})

test('journal text quotes reserved lines and its own escapes without changing old exports', () => {
  const literal = 'First scene.\n===== ENTRY =====\n=== DATE: 2024-02-29 ===\n=== BODY ===\nLast scene.'
  const other = '\\===== ENTRY =====\n  === enTRy ===\t\n\\\n=== BODY ===\n=== DATE: prose ===\n\n'
  const entries = [
    {...blankEntry('2024-02-28'), text:literal},
    {...blankEntry('2024-03-01'), text:other, title:'  The end\n===== ENTRY ===== \u2028More'},
  ]
  const restored = parseFile('month.txt', exportText(entries), today)
  const prose = ({date,text,title}: Entry) => ({date,text,title})
  assert.deepEqual(restored.map(prose), entries.map(prose))
  const old = example.replace('A short excerpt.', '\\===== ENTRY =====')
  assert.equal(parseFile('month.txt', old, today)[0]?.text, '\\===== ENTRY =====')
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

test('untracked imports of any length earn no goal or peak and recorded history is preserved', () => {
  const text = 'one '.repeat(750)
  const raw = JSON.stringify({entries:[{date:today,text}]})
  const monthly = example.replace('2023-08-30', today).replace('A short excerpt.', text)
  for (const [file, data] of [['draft.md',text], ['snapshot.json',raw], ['month.txt',monthly]] as const) {
    const [entry] = parseImport(file, data, today).entries
    assert.ok(entry)
    assert.deepEqual(entry.origins, [[0,entry.text.length,'imported']])
    assert.equal(entry.journalBulk, undefined)
    assert.equal(entry.peakWords, 0)
    assert.equal(dailyCount(entry), 0)
    assert.equal(done(entry), false)
  }
  assert.equal(dailyCount(parseFile('draft.txt', 'one '.repeat(99), today)[0]), 0)
  assert.equal(dailyCount(parseFile('draft.txt', 'one '.repeat(100), today)[0]), 0)
  assert.equal(dailyCount(parseFile('2026-12-19.txt', text, today)[0]), 0)
  const untracked = JSON.stringify({entries:[{date:'2026-12-19',text}]})
  assert.equal(dailyCount(parseFile('draft.json', untracked, today)[0]), 0)
  const [short] = parseFile('month.txt', example.replace('2023-08-30', today), today)
  assert.equal(short?.peakWords, 0)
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

test('rechecking inferred goals creates no activity and preserves recorded activity', () => {
  const text = 'one '.repeat(40)
  const saved: Entry = {...blankEntry(today), text, goal: 40, startedAt: 101, completedAt: 125,
    peakWords: 40, timeline: [[101, 12], [125, 40]]}
  const files = [
    ['draft.md', text],
    ['month.txt', example.replace('2023-08-30', today).replace('A short excerpt.', text)],
    ['old.json', JSON.stringify({entries: [{date: today, text}]})],
  ] as const
  for (const [name, data] of files) {
    const preview = previewImport(name, data, today)
    assert.equal(preview.entries[0]?.startedAt, null)
    const [initial] = preview.submit({today, goal: 750}).entries
    const [retried] = preview.submit({today, goal: 40}).entries
    assert.equal(initial?.completedAt, null)
    assert.equal(retried?.startedAt, null)
    assert.equal(retried?.completedAt, null)
    assert.deepEqual(retried?.timeline, [])
    assert.deepEqual(initial?.timeline, [])
  }
  const backup = previewImport('backup.json', exportBackup([saved]), today)
  assert.deepEqual(backup.submit({today, goal: 750}).entries, [saved])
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

test('an automatic backup is unpacked, and a damaged one is never read in part', async () => {
  const day = {...blankEntry('2023-10-10'), text:'Řeka 🖊️\r\n'.repeat(40_000), revision:3, updatedAt:1728705512222}
  const source = JSON.stringify({snapshotSequence:7, version:2, entries:[day], projects:[]}) + '\n', packed = gzipSync(source)
  // Finder adds to the name of a second copy, sometimes before the ending.
  for (const name of ['2026-12-20.json.gz', '2026-12-20.JSON.GZ', '2026-12-20 (1).gz', '2026-12-20.json 2.gz']) {
    const read = await readCompressed(new File([packed], name))
    assert.equal(read.data, source)
    assert.deepEqual(previewImport(read.name, read.data, today).entries, [day])
  }
  assert.equal((await readCompressed(new File([packed], '2026-12-20.json.gz'))).name, '2026-12-20.json')

  const change = (at: number) => { const copy = packed.slice(); copy[at]! ^= 1; return copy }
  const damaged = {
    empty: new Uint8Array(), half: packed.slice(0, packed.length / 2), 'no checksum': packed.slice(0, -8), 'last byte': packed.slice(0, -1),
    checksum: change(packed.length - 6), length: change(packed.length - 1), inside: change(packed.length / 2 | 0), plain: new TextEncoder().encode(source),
  }
  for (const [what, bytes] of Object.entries(damaged)) {
    const said = await readCompressed(new File([bytes], '2026-12-20.json.gz')).catch((error: unknown) => error instanceof Error && error.message)
    assert.equal(said, '“2026-12-20.json.gz” is damaged or incomplete. Choose another backup.', what)
  }
})

test('a good compressed file that is no daily backup is not called damaged', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'wordhoard-')), journal = join(folder, 'journal.sqlite3')
  const refused = (content: string | Uint8Array, name: string) => readCompressed(new File([gzipSync(content)], name)).catch((error: unknown) => error instanceof Error && error.message)
  try {
    const db = new DatabaseSync(journal)
    db.exec("CREATE TABLE entries (day TEXT PRIMARY KEY, body TEXT NOT NULL); INSERT INTO entries VALUES ('2023-10-10', 'Řeka')")
    db.close()
    // Named like the copy made before an update.
    assert.equal(await refused(readFileSync(journal), 'before-1.2.3.sqlite3.gz'),
      '“before-1.2.3.sqlite3.gz” is a copy of the whole journal, which Import can’t read. Choose a daily backup, with a date as its name, or see wordhoard.simonilincev.com/support for how to go back to this copy.')
  } finally { rmSync(folder, {recursive:true, force:true}) }
  const others = {
    'notes.md.gz': '# Řeka', 'empty.gz': '', 'list.json.gz': '[]',
    'picture.png.gz': new Uint8Array([0x89, 0x50, 0x4e, 0x47]), 'cut.json.gz': new Uint8Array([0x7b, 0xc3]),
  }
  for (const [name, content] of Object.entries(others)) {
    assert.equal(await refused(content, name), `“${name}” isn’t a Wordhoard backup. Choose another file.`)
  }
  assert.equal((await readCompressed(new File([gzipSync('\uFEFF {}')], 'a.json.gz'))).name, 'a.json')
})

test('a small file that unpacks to far too much stops at the limit', async () => {
  const file = new File([gzipSync('{' + ' '.repeat(40 * 1024 ** 2 - 1))], 'huge.json.gz')
  assert.ok(file.size < 100_000)
  await assert.rejects(readCompressed(file, 8 * 1024 ** 2), /^Error: “huge\.json\.gz” holds more than 8 MB of text, which is too much to import\.$/)
  assert.equal((await readCompressed(file)).data.length, 40 * 1024 ** 2)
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
    assert.equal(entry.timeline.length, 0)
    assert.deepEqual(parseProjects(file, text), [])
  }
  assert.deepEqual(JSON.parse(exportBackup([])), {version:2, entries:[], projects:[], dayDrafts:[], revisions:[], projectRevisions:[]})
})

test('only new writing dated today inherits the configured goal, and backups keep explicit goals', () => {
  const existing = new Map([[today, {...blankEntry(today), goal: 50, revision: 2}]])
  const text = 'word '.repeat(60)
  for (const [name, data] of [['journal.md', text], ['old.json', JSON.stringify({entries:[{date:today,text}]})]] as const) {
    const [entry] = parseImport(name, data, today, 100, existing).entries
    assert.ok(entry)
    assert.equal(entry.goal, 50)
    assert.deepEqual(entry.origins, [[0,entry.text.length,'imported']])
    assert.equal(done(entry), false)
    assert.equal(entry.breaksAtGoal, undefined)
    assert.equal(entry.completedAt, null)
    assert.deepEqual(entry.timeline, [])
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
    { nonWriting: -1 }, { nonWriting: false }, { badgePeak: 10_000_001 }, { badgePeak: null },
    { projectNonWriting: 10_000_001 }, { projectNonWriting: 0.1 }, { badgeTimeline: null },
    { badgeTimeline: [[1, -1]] }, { badgeTimeline: [[1, 2, 3]] }, { badgeTimeline: Array(5001).fill([1, 2]) },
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

test('an empty manuscript in an older backup gets a stable blank chapter', () => {
  const empty = {...manuscript, chapters:[]}
  const raw = JSON.stringify({version:1, entries:[blankEntry(today)], projects:[empty]})
  const {entries, projects} = parseImport('empty.json',raw,today)
  assert.equal(entries.length,1)
  assert.deepEqual(projects[0]?.chapters,[{id:empty.id,title:'',text:''}])
  const removedChapters = [{id:empty.id,written:0,credit:{words:0,date:today}}]
  const restored = parseProjects('old.json',JSON.stringify({entries:[],projects:[{...empty,removedChapters}]}))
  assert.equal(restored[0]?.chapters[0]?.id,'5fcad713-90ab-4359-9113-bcda453bd58a')
})

test('backup preview refuses revision numbers with no room for future edits', () => {
  const revision = Number.MAX_SAFE_INTEGER - 1
  const entry = {...blankEntry(today), text:'Draft', revision}
  const book = {...manuscript, revision}
  for (const data of [{entries:[entry]}, {entries:[], projects:[book]}]) {
    assert.throws(() => previewImport('backup.json', JSON.stringify({version:2, ...data}), today), /revision/i)
  }
})

test('backup history and the daily goal travel through preview and import batches', () => {
  const entry = {...blankEntry(today),revision:3,text:'New prose'}
  const revisions = [1,2].map(revision => ({...entry, revision, text:'Draft '+revision}))
  const projectRevisions = [1,2].map(revision => ({...manuscript, revision, title:'Book '+revision}))
  const backup = {version:2, entries:[entry], projects:[manuscript], dayDrafts:[], revisions, projectRevisions, goal:1234}
  const read = (data: object) => parseImport('backup.json', JSON.stringify(data), today)
  assert.deepEqual(importBatches(read(backup)),[backup])
  const settings = {version:2, entries:[], projects:[], dayDrafts:[], revisions:[], projectRevisions:[], goal:1234}
  assert.deepEqual(importBatches(read(settings)),[settings])
  assert.deepEqual(read({version:2, entries:[], goal:1234}),settings)
  assert.deepEqual(read({...backup,projectRevisions:undefined}),{...backup,projectRevisions:[]})
  assert.deepEqual(read({...backup,revisions:undefined}),{...backup,revisions:[]})
  const unstamped = {...manuscript,revision:undefined,updatedAt:undefined}
  assert.deepEqual(read({entries:[],projects:[unstamped]}).projects,[{...manuscript,revision:0,updatedAt:0}])
  for (const invalid of [{goal:-1}, {revisions:[entry]}, {projectRevisions:[manuscript]}, {revisions:[...revisions,...revisions]},
    {revisions:[{...entry,revision:1,updatedAt:undefined}]}, {projectRevisions:null},
    {projectRevisions:[{...manuscript,revision:1,updatedAt:undefined}]},
    {version:1}, {entries:[entry,entry]},
    {revisions:[{...entry,revision:1,date:'2020-01-01'}]}, {projectRevisions:[null]}]) {
    assert.throws(() => read({...backup,...invalid}))
  }
})

test('large version histories stay in order across batches and send the goal only with publication', () => {
  const text = 'x'.repeat(3 * 1024 ** 2)
  const chapter = {id:crypto.randomUUID(), text, title:'Draft'}
  const projectRevisions = [1,2,3].map(revision => ({...manuscript,revision,chapters:[chapter]}))
  const batches = importBatches({version:2, entries:[], projects:[manuscript], projectRevisions, goal:1234})
  assert.equal(batches.length,2)
  assert.deepEqual(batches.map(batch=>[batch.version,batch.goal]),[[2,undefined],[2,1234]])
  assert.deepEqual(batches.flatMap(batch=>batch.projectRevisions?.map(doc=>doc.revision)),[1,2,3])
})

test('version zero from a legacy journal stays archived with its original prose and counters', () => {
  const old = {...blankEntry(today), text:'The first page.', updatedAt:123}
  const backup = {version:2, entries:[{...old,revision:1,text:'Rewritten'}], projects:[manuscript],
    revisions:[old], projectRevisions:[]}
  const read = (raw:object) => parseImport('legacy.json',JSON.stringify(raw),today)
  assert.deepEqual(read(backup).revisions,[old])
  assert.throws(()=>read({...backup,revisions:[{...old,revision:undefined}]}))
  assert.throws(()=>read({...backup,projectRevisions:[{...manuscript,revision:0}]}))
})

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
    const expected = projects.map(p=>p.chapters.length?p:{...p,chapters:[{id:p.id,title:'',text:''}]})
    assert.deepEqual(parseProjects('backup.JSON', '\uFEFF' + source), expected)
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

test('backup import preserves dated chapter order and accepts older drafts without it', () => {
  const ordered={...historicalChapter,chapterOrder:manuscript.chapters.map(c=>c.id).reverse()}
  for (const draft of [ordered,historicalChapter])
    assert.deepEqual(parseImport('backup.json',exportBackup([],[],[draft]),today).dayDrafts,[draft])
  for (const chapterOrder of [null, ['bad'], [firstChapter.id,firstChapter.id]])
    assert.throws(()=>parseDayDrafts('bad.json',JSON.stringify({entries:[],dayDrafts:[{...ordered,chapterOrder}]})))
})

test('dated drafts keep signed growth, hand entry and visible size across backup and import', () => {
  const draft = {...historicalChapter, entered: 0, growth: -4, projectSize: 238, movedEntered: -3, movedGrowth: -3}
  const backup = exportBackup([], [], [draft])
  assert.deepEqual(parseDayDrafts('backup.json', backup), [draft])
  assert.deepEqual(parseImport('backup.json', backup, today).dayDrafts, [draft])
  for (const change of [{entered: undefined}, {growth: undefined}, {entered: -1}, {growth: -10_000_001},
    {entered: true}, {growth: null}, {projectSize: -1}, {projectSize: 10_000_001}, {projectSize: 0.5},
    {nonWriting: -1}, {nonWriting: 0.5}, {nonWriting: 10_000_001},
    {remainingImport: -1}, {remainingImport: 0.5}, {remainingImport: 10_000_001},
    {movedEntered: -10_000_001}, {movedGrowth: 10_000_001}]) {
    const invalid = JSON.stringify({entries: [], dayDrafts: [{...draft, ...change}]})
    assert.throws(() => parseDayDrafts('backup.json', invalid), /daily draft/)
  }
})

test('backups retain the first-draft provenance and split date of each chapter', () => {
  const [one,two]=manuscript.chapters
  assert.ok(one && two)
  const split={from:one.id,date:today,at:12,before:3,words:2,midWord:true}
  const project={...manuscript,chapters:[{...one,startedHere:true},{...two,split}]}
  assert.deepEqual(parseProjects('backup.json',exportBackup([],[project])),[project])
  for (const bad of [{startedHere:1},{split:null},{split:{...split,date:'2026-02-30'}},
    {split:{...split,from:'bad'}},{split:{...split,at:-1}}]) {
    const source=JSON.stringify({entries:[],projects:[{...project,chapters:[one,{...two,...bad}]}]})
    assert.throws(()=>parseProjects('backup.json',source),/Invalid/)
  }
})

test('split sources must exist in the same manuscript, even when chapters are reordered', () => {
  const [left, right] = manuscript.chapters
  assert.ok(left && right)
  const split = { from: left.id, date: today, at: 12, before: 3, words: 2 }
  const project = { ...manuscript, chapters: [{ ...right, split }, left] }
  assert.deepEqual(parseProjects('backup.json', exportBackup([], [project])), [project])
  project.chapters.pop()
  assert.throws(() => parseProjects('backup.json', exportBackup([], [project])), /split/i)
})

test('a backup keeps dated split provenance independently of the live chapters', () => {
  const [one, two] = manuscript.chapters
  assert.ok(one && two)
  const split = { from: one.id, date: today, at: 12, before: 3, words: 2, midWord: true }
  const left = { ...historicalChapter, date: today, chapterId: one.id, splitIds: [two.id] }
  const right = { ...historicalChapter, date: today, chapterId: two.id, split }
  const project = { ...manuscript, chapters: [{ ...one, firstPaste: { date: today, words: 500 } }] }
  const backup = exportBackup([], [project], [left, right])
  assert.deepEqual(parseDayDrafts('backup.json', backup), [left, right])
  assert.deepEqual(parseProjects('backup.json', backup), [project])
  const bad = { ...right, split: { ...split, words: -1 } }
  assert.throws(() => parseDayDrafts('backup.json', exportBackup([], [], [left, bad])), /Invalid/)
})

test('whole backups and snapshots preserve daily drafts independently of the current manuscript', () => {
  const dayDrafts = [
    historicalChapter,
    { ...historicalChapter, date: '2024-03-01', title: '', text: '', updatedAt: 0, chapterWords: 0, projectWords: 75 },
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

test('a daily manuscript total without a chapter can carry only positive credit and no prose', () => {
  const total = { ...historicalChapter, chapterId: '', title: '', text: '', projectWords: 1000 }
  assert.deepEqual(parseDayDrafts('old.json', exportBackup([], [], [total])), [total])
  for (const fields of [{ projectWords: 0 }, { projectWords: undefined }, { chapterWords: 0 },
    { typed: [] }, { text: 'a' }, { title: 'Chapter' }, { entered: 0, growth: 0 }, { projectSize: 0 },
    { nonWriting: 0 }, { joinedCuts: 0 }, { joinedRewrites: 0 }, { splitIds: [] }, { kind: 'structure' as const },
    { movedEntered: 0 }, { movedGrowth: 0 }, { remainingImport: 0 }]) {
    assert.throws(() => parseDayDrafts('bad.json', exportBackup([], [], [{ ...total, ...fields }])), /invalid/i)
  }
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
    { updatedAt: -1 }, { updatedAt: 0.1 }, { chapterWords: 1.5 }, { chapterWords: -1 },
    { projectWords: 10_000_001 }, { projectWords: null },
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
    ...manuscript, credit: { date: today, words: 0, entered: 501, growth: -75, imported: 300 },
    chapters: [{ ...firstChapter, credit: { date: today, words: 501, entered: 501, growth: 900, movedEntered: -3, movedGrowth: -3 } }],
  }]
  assert.deepEqual(parseImport('backup.json', exportBackup([], projects), today).projects, projects)
})

test('backups preserve badge exclusions alongside the original goal counters', () => {
  const entries: Entry[] = [
    { ...blankEntry(today), entered: 32, projectWords: 30, nonWriting: 5, projectNonWriting: 4,
      badgePeak: 27, timeline: [[1000, 30]], badgeTimeline: [[1000, 27]] },
    { ...blankEntry('2025-01-01'), badgeTimeline: [] },
    blankEntry('2024-01-01'),
  ]
  const credit = { date: today, words: 30, entered: 32, nonWriting: 5, pastNonWriting: 8 }
  const projects = [{ ...manuscript, credit, chapters: [{ ...firstChapter, credit }] }]
  const data = parseImport('backup.json', exportBackup(entries, projects), today)
  assert.deepEqual(data.entries, entries)
  assert.deepEqual(data.projects, projects)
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
    { credit: { date: today, words: 1, imported: -1 } },
    { credit: { date: today, words: 1, remainingImport: -1 } },
    { credit: { date: today, words: 1, remainingImport: 10_000_001 } },
    { credit: { date: today, words: 1, nonWriting: 0.5 } },
    { credit: { date: today, words: 1, pastNonWriting: 10_000_001 } },
    { credit: { date: today, words: 1, movedEntered: -10_000_001 } },
    { credit: { date: today, words: 1, movedGrowth: 10_000_001 } },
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

test('a backup preserves passage origins and separates structural growth from writing', () => {
  const credit = {date:today, words:1, entered:2, growth:2, editGrowth:1}
  const projects = [{...manuscript, credit, chapters:[{...firstChapter, text:'rain fell', origins:'te', credit}]}]
  const entries = [{...blankEntry(today), entered:2, projectGrowth:2, projectEdits:1, journalEdits:-1}]
  const drafts = [{...historicalChapter, growth:2, entered:2, editGrowth:1}]
  const backup = exportBackup(entries, projects, drafts)
  assert.deepEqual(parseProjects('bundle.json', backup), projects)
  assert.deepEqual(parseFile('bundle.json', backup), entries)
  assert.deepEqual(parseDayDrafts('bundle.json', backup), drafts)
  for (const origins of ['t?', 0, null, 'pp\n']) {
    const raw = {entries:[], projects:[{...manuscript, chapters:[{...firstChapter, origins}]}]}
    assert.throws(() => parseProjects('bad.json', JSON.stringify(raw)), /origin/i)
  }
})

test('backups distinguish imports, dictation and typed prose and retain the dated import balance', () => {
  const text = '🌲 oak rain falls'
  const entry = {...blankEntry(today), text, entered:2, typed:[7,17], importRanges:[0,7]}
  const credit = {date:today, words:2, entered:2, growth:3, remainingImport:1}
  const chapter = {...firstChapter, text, typed:[12,17], writing:[7,17], importRanges:[0,7], credit}
  const project = {...manuscript, chapters:[chapter], credit:{...credit, imported:1}}
  const draft = {...historicalChapter, date:today, text, typed:chapter.typed, entered:2, growth:3, remainingImport:1}
  const source = exportBackup([entry], [project], [draft])
  assert.deepEqual(parseImport('backup.json', source, today),
    {version:2, entries:[entry], projects:[project], dayDrafts:[draft], revisions:[], projectRevisions:[]})
  for (const ranges of [[0,18], [1], [0,3,3,4], [-1,2]]) {
    assert.throws(() => parseFile('bad.json', exportBackup([{...entry, importRanges:ranges}])), /ranges/)
    for (const key of ['writing','importRanges']) {
      const bad = {...project, chapters:[{...chapter, [key]:ranges}]}
      assert.throws(() => parseProjects('bad.json', exportBackup([], [bad])), /ranges/)
    }
  }
})

test('badge dates, typed ranges and session gains survive backup validation',()=>{
  const entry:Entry={...blankEntry(today),text:'🌲 rain',revision:1,typed:[3,7],sessionTimeline:[[1,1]],badgeActiveMs:12}
  const earned={rowan:today,'still-as-a-fox':'2024-02-29'}
  const result=parseImport('backup.json',exportBackup([entry],[],[],earned),today)
  assert.deepEqual(result.entries,[entry])
  assert.deepEqual(result.earned,earned)
  for(const typed of [[-1,2],[0,8],[1],[0,0],[0,3,3,4],[0,5,2,4]]){
    assert.throws(()=>parseImport('backup.json',exportBackup([{...entry,typed}]),today),/Invalid typed/)
  }
  for(const bad of [{'23':today},{rowan:'2026-02-29'},{'X':today}]){
    assert.throws(()=>parseImport('backup.json',JSON.stringify({entries:[entry],earned:bad}),today),/Invalid earned/)
  }
})

test('recovery keeps unsaved prose and its target without copying credit or badge records', () => {
  const project: Project = {...manuscript, target: {words: 500, mode: 'atMost'}, written: 1,
    chapters: [{...firstChapter, text: 'Unsaved prose', typed: [0,7], written: 1}]}
  const source = exportRecovery([{project, date: today}])
  const preview = previewImport('draft.json', source, today)
  assert.deepEqual(preview.recovery, [today])
  const [book] = preview.projects
  assert.ok(book)
  assert.notEqual(book.id, manuscript.id)
  assert.deepEqual(book.target, project.target)
  assert.equal(book.chapters[0]?.text, 'Unsaved prose')
  assert.equal(book.chapters[0]?.written, undefined)
  assert.equal(book.written, undefined)
  assert.equal(preview.earned, undefined)
  const withAwards = JSON.stringify({entries: [], projects: [book], recovery: true, earned: {rowan: today}})
  assert.throws(() => parseImport('draft.json', withAwards, today), /no writing history/)
})
