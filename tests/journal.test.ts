import { copiedOrigins } from '../src/origins.ts'
import type { Chapter, Project, TextRanges } from '../src/types.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  badgeCount, blankEntry, chapterCredit, countWords, dailyCount, daysInMonth, done, hasEntry, importProject, joinChapters, journalGrowth, manuscriptGrowth,
  migrateCredit, PASTE_WORDS, placeholder, recordEdit, recordManuscriptEdit, recordImport, restoreChapters, restoreEntry, shift, splitChapter, vocabularyWords,
} from '../src/journal.ts'

const words = (n: number) => 'word '.repeat(n).trim()
function setup() {
  const chapter: Chapter = { id: 'c', title: '', text: '' }
  const project: Project = { id: 'p', title: '', kind: 'story', archived: false, revision: 0, updatedAt: 0, chapters: [chapter] }
  const entry = blankEntry('2026-12-21')
  return { entry, project, chapter }
}
const edit = ({ entry, project, chapter }: ReturnType<typeof setup>, text: string, type = 'insertText', inserted?: string) =>
  recordManuscriptEdit(entry, project, chapter, text, 1, type, inserted)

test('calendar arithmetic preserves the four-digit years accepted in backups', () => {
  assert.equal(shift('0096-02-28', 1), '0096-02-29')
  assert.equal(daysInMonth('0096-02'), 29)
  assert.equal(daysInMonth('9999-12'), 31)
})

test('saving a title long before the first word does not create a writing break', () => {
  const entry = { ...blankEntry('2026-12-21'), title: 'Notes', updatedAt: 1000, revision: 1 }
  recordEdit(entry, 'One', 200000)
  assert.equal(entry.breaks, 0)
  entry.updatedAt = 200001
  recordEdit(entry, 'One two', 400000)
  assert.equal(entry.breaks, 1)
})

test('typed manuscript words count toward the day and toward what was written', () => {
  const s = setup()
  edit(s, words(40))
  assert.equal(s.entry.projectWords, 40)
  assert.equal(s.project.written, 40)
  assert.equal(s.chapter.written, 40)
})

test('a large paste or drop earns nothing, and deleting it later costs nothing', () => {
  const s = setup()
  edit(s, words(30))
  edit(s, words(30 + PASTE_WORDS + 400), 'insertFromPaste')
  assert.equal(s.entry.projectWords, 30)
  assert.equal(s.project.written, 30)
  edit(s, words(30), 'deleteContentBackward')
  assert.equal(s.entry.projectWords, 30)
  edit(s, words(50))
  assert.equal(s.entry.projectWords, 50)
  assert.equal(s.project.written, 50)
  assert.ok(s.project.credit)
  assert.equal(s.project.credit.pasted, undefined)
})

test('a small paste still counts as writing', () => {
  const s = setup()
  edit(s, words(PASTE_WORDS - 1), 'insertFromPaste')
  assert.equal(s.entry.projectWords, PASTE_WORDS - 1)
})

test('inline numbers count toward paste and drop credit and the bulk threshold', () => {
  for (const type of ['insertFromPaste', 'insertFromDrop']) {
    for (const data of ['3.', '3. Then', '3) ' + words(PASTE_WORDS - 1)]) {
      const {entry, project, chapter} = setup()
      const prefix = 'Read chapter ', text = prefix + data
      const expected = data === '3.' ? 3 : data === '3. Then' ? 4 : 2
      recordEdit(entry, prefix, 1)
      recordManuscriptEdit(entry, project, chapter, prefix, 2)
      recordEdit(entry, text, 3, 0, type, data)
      recordManuscriptEdit(entry, project, chapter, text, 4, type, data)
      assert.equal(chapter.written, expected)
      assert.equal(dailyCount(entry), expected * 2)
    }
  }
})

test('a pasted list cannot earn extra credit when the destination makes its numbers literal', () => {
  const {entry, project, chapter} = setup()
  const list = '3. *Rain*\n\n4. Snow'
  const prefix = 'We packed.\n'
  recordEdit(entry, prefix, 1)
  recordManuscriptEdit(entry, project, chapter, prefix, 2)
  const before = dailyCount(entry)
  recordEdit(entry, prefix + list, 3, 0, 'insertFromPaste', list)
  recordManuscriptEdit(entry, project, chapter, prefix + list, 4, 'insertFromPaste', list)
  assert.equal(dailyCount(entry) - before, 4)
  assert.equal(chapter.written, 4)
})

test('deleting imported text never goes below zero written words', () => {
  const s = setup()
  s.chapter.text = words(500)
  edit(s, words(200), 'deleteContentBackward')
  assert.equal(s.entry.projectWords, 0)
  assert.equal(s.project.written, 0)
})

test('typing very before good, one keystroke at a time, adds one word', () => {
  for (const existing of [false, true]) {
    const s = setup()
    if (existing) s.chapter.text = 'A good book'
    else edit(s, 'A good book')
    let inserted = ''
    for (const key of 'very ') {
      inserted += key
      edit(s, 'A ' + inserted + 'good book')
    }
    const n = existing ? 1 : 4
    assert.deepEqual([dailyCount(s.entry), s.project.credit?.words, s.chapter.credit?.words], [n, n, n])
    assert.deepEqual([s.project.written, s.chapter.written], [n, n])
  }
})

test('deleting yesterday’s words never offsets new writing in any document', () => {
  const s = setup()
  edit(s, words(500))
  const yesterday = s.entry
  s.entry = blankEntry('2026-12-22')
  edit(s, words(200), 'deleteContentBackward')
  assert.equal(manuscriptGrowth(s.entry), 0)
  assert.equal(dailyCount(s.entry), 0)
  // Reopening after a save preserves the frozen day, even though today's total is zero.
  const {entry, project, chapter} = structuredClone(s)
  const next: Chapter = {id:'b', title:'', text:''}
  project.chapters.push(next)
  recordManuscriptEdit(entry, project, next, words(230), 2)
  recordEdit(entry, words(45), 3)
  assert.equal(dailyCount(entry), 275)
  const other = setup()
  other.project.id = 'other'
  recordManuscriptEdit(entry, other.project, other.chapter, words(30), 4)
  assert.equal(dailyCount(entry), 305)
  assert.equal(dailyCount(yesterday), 500)
  assert.deepEqual([chapter.credit?.words, next.credit?.words, project.credit?.words], [0, 230, 230])
  assert.deepEqual([chapter.written, project.written, other.project.written], [200, 430, 30])
  const tomorrow = blankEntry('2026-12-23')
  recordManuscriptEdit(tomorrow, project, chapter, words(201), 5)
  assert.deepEqual([dailyCount(tomorrow), project.written, chapter.written], [1, 431, 201])
})

test('bulk paste and drop add no hand-entered words on either surface, small pastes and dictation count', () => {
  for (const type of ['insertFromPaste', 'insertFromDrop']) {
    const s = setup()
    edit(s, words(500), type)
    recordEdit(s.entry, words(500), 1, 0, type)
    assert.deepEqual([dailyCount(s.entry), s.project.written, s.chapter.written, s.entry.peakWords], [0, 0, 0, 0])
    assert.equal(done(s.entry), false)
    assert.equal(s.entry.timeline[0]?.[1], 0)
    edit(s, words(600), type)
    recordEdit(s.entry, words(600), 2, 1, type)
    assert.equal(dailyCount(s.entry), 0)
    edit(s, words(699), 'insertFromPaste')
    recordEdit(s.entry, words(699), 3, 2, 'insertFromPaste')
    assert.equal(dailyCount(s.entry), 198)
    edit(s, words(1199), 'insertFromDictation')
    assert.equal(dailyCount(s.entry), 698)
    assert.equal(s.project.written, 599)
  }
})

test('a paste of 100 words replacing a selection adds no credit even when growth is smaller', () => {
  const s = setup()
  s.chapter.text = words(20)
  recordManuscriptEdit(s.entry, s.project, s.chapter, words(100), 1, 'insertFromPaste', words(100), 0,
    {start:0, end:s.chapter.text.length})
  assert.equal(dailyCount(s.entry), 0)
  recordManuscriptEdit(s.entry, s.project, s.chapter, words(180), 2, 'insertFromPaste', words(99), 1,
    {start:0, end:words(19).length})
  assert.equal(dailyCount(s.entry), 99)
  // Some browsers omit InputEvent.data. The adjacent word can hide one
  // word of the incoming paste, even when nothing was selected.
  const entry = {...blankEntry(s.entry.date), text:'tail', entered:0}
  recordEdit(entry, words(100) + 'tail', 2, 1, 'insertFromPaste', null, {start:0, end:0})
  assert.equal(dailyCount(entry), 0)
})

test('typing and dictation over a selection count the words added after removing it', () => {
  for (const type of ['insertText', 'insertFromDictation']) {
    const {entry, project, chapter} = setup()
    const original = words(100), selection = {start:0, end:4}
    recordEdit(entry, original, 1, 0, 'insertFromPaste', original)
    recordManuscriptEdit(entry, project, chapter, original, 2, 'insertFromPaste', original)
    recordEdit(entry, 'new' + original.slice(4), 3, 2, type, 'new', selection)
    recordManuscriptEdit(entry, project, chapter, 'new words' + original.slice(4), 4, type, 'new words', 3, selection)
    assert.deepEqual([journalGrowth(entry), dailyCount(entry), project.written, chapter.written], [1, 3, 2, 2])
    // Replacing just part of a word leaves one word even before insertion.
    recordEdit(entry, 'now' + original.slice(4), 5, 4, type, 'o', {start:1, end:2})
    assert.equal(dailyCount(entry), 3)
  }
})

test('replacing whitespace preserves the original boundaries of pasted words', () => {
  for (const [end, replacement, type, expected] of [
    [5, '\n', 'insertParagraph', 0],
    [5, ' ', 'insertText', 0],
    [10, ' blue ', 'insertText', 1],
    [10, ' blue ', 'insertFromPaste', 1],
    [10, ' blue fox ', 'insertFromDictation', 2],
  ] as const) {
    const {entry, project, chapter} = setup()
    const original = words(100), selection = {start:4, end}
    const text = original.slice(0, selection.start) + replacement + original.slice(end)
    recordEdit(entry, original, 1, 0, 'insertFromPaste', original)
    recordManuscriptEdit(entry, project, chapter, original, 2, 'insertFromPaste', original)
    recordEdit(entry, text, 3, 2, type, replacement, selection)
    assert.equal(dailyCount(entry), expected, type)
    recordManuscriptEdit(entry, project, chapter, text, 4, type, replacement, 3, selection)
    assert.deepEqual([chapter.written, project.written, journalGrowth(entry), dailyCount(entry)],
      [expected, expected, expected, expected * 2], type)
  }
})

test('short internal moves and copies of bulk paste never add credit, even after many reinsertions', () => {
  for (const type of ['insertFromPaste', 'insertFromDrop']) {
    const s = setup()
    edit(s, words(750), 'insertFromPaste')
    const text = words(75) + ' '
    const origins = copiedOrigins(s.chapter, 0, text.length, text)
    const selection = {start:0, end:0, internal:true, origins}
    for (let n = 0; n < 10; n++) {
      recordManuscriptEdit(s.entry, s.project, s.chapter, words(675), 1, 'deleteByCut', null, 0,
        {start:0, end:text.length})
      recordManuscriptEdit(s.entry, s.project, s.chapter, words(750), 1, type, text, 0, selection)
    }
    recordEdit(s.entry, text, 2, 1, type, text, selection)
    assert.deepEqual([journalGrowth(s.entry), dailyCount(s.entry), s.project.written, s.chapter.written], [0, 0, 0, 0])
    assert.equal(done(s.entry), false)
    for (const n of [100, 99]) {
      recordEdit(s.entry, words(n), 3, 2, type, words(n), {start:0, end:s.entry.text.length})
      assert.equal(dailyCount(s.entry), n === 100 ? 0 : 99)
    }
  }
})

test('moving a large cut between manuscripts preserves its credit and subsequent external bulk pastes add nothing', () => {
  for (const existing of [true, false]) {
    const s = setup(), dest = setup()
    if (existing) s.chapter.text = words(200)
    else edit(s, words(200))
    const earned = dailyCount(s.entry), text = s.chapter.text
    const origins = copiedOrigins(s.chapter, 0, text.length, text)
    edit(s, '', 'deleteByCut')
    assert.equal(dailyCount(s.entry), 0)
    dest.entry = structuredClone(s.entry)
    dest.project.id = 'destination'
    recordManuscriptEdit(dest.entry, dest.project, dest.chapter, text, 2, 'insertFromPaste', text, 0,
      {start:0, end:0, internal:true, origins})
    for (let n = 1; n <= 4; n++) {
      if (n > 1) edit(dest, words(200 * n), 'insertFromPaste', words(200))
      assert.deepEqual([dailyCount(dest.entry), dest.project.written, dest.chapter.credit?.words],
        [earned, earned, earned])
    }
  }
})

test('a large copy pasted repeatedly from a chapter earns nothing', () => {
  const s = setup()
  s.chapter.text = words(200)
  for (let i = 0; i < 4; i++) {
    recordEdit(s.entry, s.entry.text + ' ' + s.chapter.text, i+1, i, 'insertFromPaste', s.chapter.text)
    assert.equal(dailyCount(s.entry), 0)
  }
})

test('600 typed, 500 pasted, undo or delete the paste, then 150 more earns 750', () => {
  for (const surface of ['journal', 'manuscript']) {
    for (const removal of ['historyUndo', 'deleteContentBackward']) {
      const s = setup()
      const write = (size: number, type: string) => {
        if (surface === 'journal') recordEdit(s.entry, words(size), 1, 0, type)
        else edit(s, words(size), type)
      }
      write(600, 'insertText')
      write(1100, 'insertFromPaste')
      assert.equal(dailyCount(s.entry), 600)
      write(600, removal)
      assert.equal(dailyCount(s.entry), 600)
      write(750, 'insertText')
      assert.equal(dailyCount(s.entry), 750)
      assert.equal(vocabularyWords(surface === 'journal' ? s.entry : s.chapter).length, 750)
      assert.ok(done(s.entry))
      if (surface === 'manuscript') {
        assert.deepEqual([s.entry.projectWords, s.project.written, s.chapter.written], [750, 750, 750])
      }
    }
  }
})

test('undo and redo restore pasted and typed origins with the deleted text', () => {
  const s = setup()
  const before: TextRanges = {}, pasted: TextRanges = {}, typed: TextRanges = {}
  recordEdit(s.entry, words(500), 1, 0, 'insertFromPaste', null, {start:0,end:0,capture:before})
  recordEdit(s.entry, '', 2, 1, 'historyUndo', null, {start:0,end:0,restore:before,capture:pasted})
  assert.equal(journalGrowth(s.entry), 0)
  recordEdit(s.entry, words(500), 3, 2, 'historyRedo', null, {start:0,end:0,restore:pasted})
  assert.equal(dailyCount(s.entry), 0)
  edit(s, words(500))
  recordManuscriptEdit(s.entry, s.project, s.chapter, '', 4, 'deleteByCut', null, 3,
    {start:0,end:s.chapter.text.length,capture:typed})
  recordManuscriptEdit(s.entry, s.project, s.chapter, words(500), 5, 'historyUndo', null, 4,
    {start:0,end:0,restore:typed})
  assert.equal(vocabularyWords(s.chapter).length, 500)
  assert.equal(dailyCount(s.entry), 500)
  assert.equal(s.chapter.credit?.words, 500)
})

test('rewriting deleted words earns credit once and a later bulk paste cannot revive the first copy', () => {
  const s = setup()
  edit(s, words(500))
  edit(s, '', 'deleteContentBackward')
  assert.deepEqual([s.entry.peakWords, dailyCount(s.entry)], [500, 0])
  edit(s, words(500))
  assert.deepEqual([s.entry.peakWords, dailyCount(s.entry)], [500, 500])
  assert.deepEqual([s.project.written, s.chapter.written], [500, 500])
  recordEdit(s.entry, words(800), 2, 1, 'insertFromPaste')
  assert.equal(dailyCount(s.entry), 500)
})

test('only surviving writing across all documents counts after edits and history changes', () => {
  const s = setup()
  const page: TextRanges = {}, chapter: TextRanges = {}
  const undoPage: TextRanges = {}, undoChapter: TextRanges = {}
  for (const [size, type, expected] of [
    [500, 'insertFromPaste', 0], [515, 'insertText', 15], [10, 'deleteByCut', 0],
    [515, 'historyUndo', 15], [10, 'historyRedo', 0], [109, 'insertFromDrop', 99],
    [0, 'deleteContentBackward', 0], [1, 'insertText', 1], [900, 'insertFromPaste', 1]
  ] as const) {
    const history = (cut:TextRanges, undo:TextRanges) => {
      if (type === 'deleteByCut') return {start:words(size).length, end:s.entry.text.length, capture:cut}
      if (type === 'historyUndo') return {start:0, end:0, capture:undo, restore:cut}
      if (type === 'historyRedo') return {start:0, end:0, restore:undo}
    }
    recordManuscriptEdit(s.entry, s.project, s.chapter, words(size), 1, type, null, 0, history(chapter,undoChapter))
    recordEdit(s.entry, words(size), 2, 1, type, null, history(page,undoPage))
    assert.equal(dailyCount(s.entry), 2 * expected, type)
    assert.equal(journalGrowth(s.entry), expected, type)
    for (const item of [s.chapter, s.project]) {
      assert.equal(item.written, expected, type)
      assert.equal(item.credit?.words, expected, type)
    }
  }
})

test('split and restore of an unsplit manuscript leave the daily and book totals unchanged', () => {
  const s = setup()
  edit(s, words(500))
  const original = structuredClone(s.project.chapters)
  const next: Chapter = {id:'b', title:'', text:''}
  splitChapter(s.chapter, next, 200 * 5, s.project, s.entry)
  s.project.chapters.push(next)
  assert.deepEqual([s.chapter.text, next.text], [words(200) + ' ', words(300)])
  assert.deepEqual([s.chapter.written, next.written], [200, 300])
  assert.deepEqual([dailyCount(s.entry), s.project.written], [500, 500])
  restoreChapters(s.entry, s.project, original)
  assert.deepEqual([dailyCount(s.entry), s.project.written], [500, 500])
  assert.equal(s.project.removedChapters, undefined)
  const restored = s.project.chapters[0]
  assert.ok(restored)
  assert.deepEqual([restored.credit?.words, restored.written], [500, 500])
  recordManuscriptEdit(s.entry, s.project, restored, '', 2)
  assert.deepEqual([dailyCount(s.entry), s.project.written], [0, 0])
})

test('joining chapters preserves past and live writing, even if either chapter is now empty', () => {
  for (const empty of ['first', 'second', 'neither']) {
    const s = setup()
    const next: Chapter = {id:'b', title:'', text:''}
    s.project.chapters.push(next)
    const earlier = empty === 'second' ? next : s.chapter
    const other = earlier === next ? s.chapter : next
    edit({...s, chapter:earlier}, 'old ' + words(2))
    s.entry = blankEntry(shift(s.entry.date, 1))
    edit({...s, chapter:earlier}, empty === 'neither' ? 'old' : '', 'deleteContentBackward')
    edit({...s, chapter:other}, words(5))
    const activity = s.chapter.credit?.words
    joinChapters(s.chapter, next, s.entry.date)
    s.project.chapters.pop()
    assert.equal(s.chapter.text, empty === 'neither' ? 'old\n\n' + words(5) : words(5))
    assert.ok(s.chapter.credit)
    assert.deepEqual([s.chapter.credit.words, chapterCredit(s.chapter.credit)], [5, activity])
    const remaining = empty === 'neither' ? 6 : 5
    assert.deepEqual([s.chapter.written, s.project.written, dailyCount(s.entry)], [remaining, remaining, 5])
    edit(s, '', 'deleteContentBackward')
    assert.deepEqual([s.chapter.written, s.project.written, dailyCount(s.entry)], [0, 0, 0])
  }
})

test('restoring a split through the middle of a word does not cost a word', () => {
  const s = setup()
  edit(s, 'A book')
  const unsplit = structuredClone(s.project.chapters)
  const tail = {id:'b', title:'', text:''}
  splitChapter(s.chapter, tail, 4, s.project, s.entry)
  s.project.chapters.push(tail)
  const split = structuredClone(s.project.chapters)
  assert.equal(dailyCount(s.entry), 2)
  for (const version of [unsplit, split]) {
    restoreChapters(s.entry, s.project, version)
    assert.deepEqual([dailyCount(s.entry), s.project.written], [2, 2])
  }
})

test('restoring a split with changed prose never carries lifetime credit twice', () => {
  for (const scenario of ['today only', 'with history', 'first half unchanged']) {
    const past = scenario === 'today only' ? 0 : 100
    const s = setup()
    if (past) {
      edit(s, words(past))
      s.entry = blankEntry(shift(s.entry.date, 1))
    }
    edit(s, words(200))
    const original = structuredClone(s.project.chapters)
    const tail = {id:'b', title:'', text:''}
    splitChapter(s.chapter, tail, 100 * 5, s.project, s.entry)
    s.project.chapters.push(tail)
    const split = structuredClone(s.project.chapters)
    restoreChapters(s.entry, s.project, original)
    const whole = s.project.chapters[0]
    assert.ok(whole)
    // A chapter shortened to the exact first half still owns all the history.
    if (scenario === 'first half unchanged') edit({...s, chapter:whole}, s.chapter.text, 'deleteContentBackward')
    else edit({...s, chapter:whole}, whole.text + ' again')
    restoreChapters(s.entry, s.project, split)
    if (scenario !== 'first half unchanged') assert.deepEqual(s.project.chapters.map(c => c.written), [100, 100])
    restoreChapters(s.entry, s.project, original)
    const restored = s.project.chapters[0]
    assert.ok(restored)
    assert.deepEqual([restored.written, s.project.written, dailyCount(s.entry)], [200, 200, 200 - past])
    edit({...s, chapter:restored}, '', 'deleteContentBackward')
    assert.deepEqual([restored.written, s.project.written, dailyCount(s.entry)], [0, 0, 0])
  }
})

test('an untracked chapter ID cannot mint a legacy floor from a version', () => {
  const {entry, project} = setup()
  restoreChapters(entry, project, [{id:'old', title:'', text:words(200), written:150,
    credit:{date:entry.date, entered:100, growth:200, words:100}}])
  assert.deepEqual([project.chapters[0]?.written, dailyCount(entry)], [0, 0])
})

test('a restored chapter with retained counters keeps its own history even when the prose now matches', () => {
  const s = setup()
  const tail: Chapter = {id:'b', title:'', text:''}
  s.project.chapters.push(tail)
  edit(s, 'one ')
  edit({...s, chapter:tail}, 'two')
  const split = structuredClone(s.project.chapters)
  s.entry = blankEntry(shift(s.entry.date, 1))
  restoreChapters(s.entry, s.project, [s.chapter])
  const whole = s.project.chapters[0]
  assert.ok(whole)
  edit({...s, chapter:whole}, 'one two')
  restoreChapters(s.entry, s.project, split)
  assert.deepEqual(s.project.chapters.map(c => c.written), [1, 1])
  assert.equal(dailyCount(s.entry), 0)
})

test('a returning chapter recovers its lifetime credit after edits to a different chapter', () => {
  const s = setup()
  edit(s, words(150))
  const first = structuredClone(s.project.chapters)
  const next = {id:'b', title:'', text:''}
  s.project.chapters.push(next)
  edit({...s, chapter:next}, words(500))
  const both = structuredClone(s.project.chapters)
  const day = blankEntry(shift(s.entry.date, 1))
  restoreChapters(day, s.project, first)
  const chapter = s.project.chapters[0]
  assert.ok(chapter)
  const tomorrow = blankEntry(shift(day.date, 1))
  recordManuscriptEdit(tomorrow, s.project, chapter, chapter.text + '.', 2)
  restoreChapters(tomorrow, s.project, both)
  assert.deepEqual(s.project.chapters.map(c=>c.written), [150, 500])
  assert.deepEqual([s.project.written, dailyCount(tomorrow)], [650, 0])
})

test('restoring a longer version of one chapter does not absorb an unrelated removed chapter', () => {
  const s = setup()
  edit(s, words(150))
  edit(s, s.chapter.text + ' again')
  const earlier = structuredClone(s.chapter)
  edit(s, words(150), 'deleteContentBackward')
  const next = {id:'b', title:'', text:''}
  s.project.chapters.push(next)
  edit({...s, chapter:next}, 'river '.repeat(500))
  const day = blankEntry(shift(s.entry.date, 1))
  restoreChapters(day, s.project, [earlier])
  assert.equal(s.project.chapters[0]?.written, 150)
  assert.equal(s.project.removedChapters?.[0]?.written, 500)
})

test('removing the two fragments of a split word does not cost the next word', () => {
  const s = setup()
  edit(s, 'cat')
  const tail = {id:'b', title:'', text:''}
  splitChapter(s.chapter, tail, 1, s.project, s.entry)
  s.project.chapters.push(tail)
  assert.deepEqual([s.chapter.text, tail.text, dailyCount(s.entry)], ['c', 'at', 1])
  edit(s, '', 'deleteContentBackward')
  edit({...s, chapter:tail}, '', 'deleteContentBackward')
  assert.equal(manuscriptGrowth(s.entry), 0)
  edit(s, 'dog')
  assert.deepEqual([dailyCount(s.entry), s.project.written, s.chapter.written], [1, 1, 1])
})

test('restoring a chapter deleted earlier today recovers the same credit', () => {
  const s = setup()
  const other = {id:'other', title:'', text:'Existing prose'}
  s.project.chapters.push(other)
  edit(s, words(500))
  const version = structuredClone(s.project.chapters)
  restoreChapters(s.entry, s.project, [other])
  assert.equal(dailyCount(s.entry), 0)
  restoreChapters(s.entry, s.project, version)
  const restored = s.project.chapters[0]
  assert.deepEqual([s.entry.projectWords, dailyCount(s.entry), s.project.written, restored?.written], [500, 500, 500, 500])
})

test('restoring a short chapter from a previous day retains its lifetime count without increasing growth', () => {
  const s = setup()
  edit(s, words(50))
  const other = {id:'other', title:'', text:'Existing prose'}
  s.project.chapters.push(other)
  const version = structuredClone(s.project.chapters)
  const day = blankEntry('2026-12-22')
  restoreChapters(day, s.project, [other])
  assert.deepEqual(s.project.removedChapters, [
    {id:s.chapter.id, written:50, credit:{date:day.date, words:0}},
  ])
  const saved = structuredClone(s.project)
  restoreChapters(day, saved, version)
  const restored = saved.chapters[0]
  assert.deepEqual([dailyCount(day), saved.written, restored?.written, restored?.credit?.words], [0, 50, 50, 0])
  assert.equal(saved.removedChapters, undefined)
  const next = blankEntry('2026-12-23')
  const remaining = s.project.chapters[0]
  assert.ok(remaining)
  recordManuscriptEdit(next, s.project, remaining, 'Today', 1000)
  assert.equal(s.project.removedChapters?.[0]?.written, 50)
  assert.equal(s.project.written, 1)
})

test('restoring a chapter reinstates the pasted half even after it was retyped', () => {
  const s = setup()
  const other = {id:'other', title:'', text:'Existing prose'}
  s.project.chapters.push(other)
  edit(s, words(500))
  edit(s, words(1000), 'insertFromPaste')
  const version = structuredClone(s.project.chapters)
  edit(s, words(500), 'deleteContentBackward')
  edit(s, words(1000))
  restoreChapters(s.entry, s.project, [other])
  restoreChapters(s.entry, s.project, version)
  const restored = s.project.chapters[0]
  assert.deepEqual([dailyCount(s.entry), s.project.written, restored?.written, restored?.credit?.words],
    [500, 500, 500, 500])
})

test('the last chapter left in a book does not inherit another chapter’s deletion', () => {
  const s = setup()
  s.chapter.text = words(50)
  const other = {id:'other', title:'', text:''}
  s.project.chapters.push(other)
  restoreChapters(s.entry, s.project, [other])
  const remaining = s.project.chapters[0]
  assert.ok(remaining)
  edit({...s, chapter:remaining}, words(10))
  assert.deepEqual([dailyCount(s.entry), s.project.written, remaining.written], [10, 10, 10])
})

test('a paste into an untouched chapter cannot reuse words entered in a removed chapter', () => {
  for (const split of [false, true]) {
    const s = setup()
    const other = {id:'other', title:'', text:'Beginning. End.'}
    s.project.chapters.push(other)
    edit(s, words(500))
    restoreChapters(s.entry, s.project, [other])
    const remaining = s.project.chapters[0]
    assert.ok(remaining)
    if (split) {
      const next = {id:'tail', title:'', text:''}
      splitChapter(remaining, next, 11, s.project, s.entry)
      s.project.chapters.push(next)
    }
    edit({...s, chapter:remaining}, remaining.text+' '+words(500), 'insertFromPaste')
    assert.deepEqual([dailyCount(s.entry), s.project.written, remaining.written], [0, 0, 0])
    assert.equal(remaining.credit?.words, 0)
  }
})

test('a restore replacing hundreds of words with different prose does not credit small net growth', () => {
  const s = setup()
  const original = 'before '.repeat(480)
  s.chapter.text = original
  recordEdit(s.entry, original, 1, 0, 'insertFromPaste')
  restoreEntry(s.entry, words(500))
  restoreChapters(s.entry, s.project, [{...s.chapter, text:words(500)}])
  assert.deepEqual([journalGrowth(s.entry), dailyCount(s.entry), s.project.written], [0, 0, 0])
})

test('a large restore does not grant journal or manuscript credit even across two short chapters', () => {
  const s = setup()
  restoreEntry(s.entry, words(750))
  restoreChapters(s.entry, s.project, [
    {...s.chapter, text:words(50), credit:{date:s.entry.date, words:50}},
    {id:'b', title:'', text:words(50), written:50},
  ])
  assert.deepEqual([dailyCount(s.entry), s.entry.peakWords, s.project.written], [0, 0, 0])
  assert.equal(done(s.entry), false)
  restoreEntry(s.entry, words(751))
  assert.equal(dailyCount(s.entry), 0)
})

test('restoring distant chapters never shifts credit out of an unchanged middle chapter', () => {
  const s = setup()
  const first = {id:'a', title:'', text:'first'}
  const last = {id:'z', title:'', text:words(130)}
  s.project.chapters = [first, s.chapter, last]
  edit(s, words(100))
  const earlier = structuredClone(s.project.chapters)
  recordManuscriptEdit(s.entry, s.project, first, 'changed', 2)
  recordManuscriptEdit(s.entry, s.project, last, 'changed '.repeat(130), 3)
  restoreChapters(s.entry, s.project, earlier)
  assert.deepEqual(s.project.chapters.map(c => c.credit?.words), [0, 100, 0])
  const middle = s.project.chapters[1]
  assert.ok(middle)
  recordManuscriptEdit(s.entry, s.project, middle, '', 4)
  assert.equal(dailyCount(s.entry), 0)
})

test('all manuscript imports record chapter sizes without increasing daily credit', () => {
  for (const n of [99, 100, 500]) {
    const s = setup()
    s.chapter.text = words(n - 30)
    s.project.chapters.push({id:'b', title:'', text:words(30)})
    assert.equal(importProject(s.entry, s.project), true)
    assert.equal(dailyCount(s.entry), 0)
    assert.equal(manuscriptGrowth(s.entry), 0)
    assert.deepEqual(s.project.chapters.map(c => countWords(c.text)), [n - 30, 30])
    for (const c of s.project.chapters) assert.deepEqual(c.origins, [[0, c.text.length, 'imported']])
    edit(s, words(n - 29))
    assert.equal(dailyCount(s.entry), 1)
  }
})

test('an imported copy cannot revive cuts or consume unrelated credit when edited', () => {
  const s = setup()
  edit(s, words(50))
  edit(s, words(30), 'deleteByCut')
  const copy = {...setup(), entry:s.entry}
  copy.project.id = 'copy'
  copy.chapter.text = words(500)
  importProject(copy.entry, copy.project)
  assert.equal(dailyCount(copy.entry), 30)
  const saved = structuredClone(copy)
  edit(saved, words(10), 'deleteByCut')
  assert.equal(dailyCount(saved.entry), 30)
  edit(saved, words(13))
  assert.equal(dailyCount(saved.entry), 33)
  edit(saved, '', 'deleteByCut')
  assert.equal(dailyCount(saved.entry), 30)
  saved.entry = blankEntry(shift(s.entry.date, 1))
  edit(saved, words(2))
  assert.equal(dailyCount(saved.entry), 2)
  assert.equal(saved.project.credit?.imported, undefined)
})

test('short imports leave the goal, peak and writing timeline alone', () => {
  const {entry, project, chapter} = setup()
  recordEdit(entry, words(740), 1000)
  chapter.text = words(10)
  importProject(entry, project)
  assert.deepEqual([dailyCount(entry), entry.peakWords, done(entry), entry.timeline], [740, 740, false, [[1000, 740]]])
  const page = {...blankEntry(entry.date), goal:50, text:words(60)}
  recordImport(page)
  assert.deepEqual([dailyCount(page), page.completedAt, page.breaksAtGoal, page.peakWords], [0, null, undefined, 0])
})

test('after restoring uncredited prose, fresh writing freezes breaks and active time at the goal', () => {
  for (const action of ['restore project', 'restore page']) {
    const {entry, project, chapter} = setup()
    chapter.text = words(10)
    recordManuscriptEdit(entry, project, chapter, '', 500, 'deleteByCut')
    recordEdit(entry, words(700), 1000)
    recordEdit(entry, words(740), 2000, 1000)
    assert.equal(dailyCount(entry),740)
    if (action === 'restore project') {
      restoreChapters(entry, project, [{id:chapter.id, title:'', text:words(10)}], 3000)
    } else {
      const at = entry.text.length, text = words(760)
      restoreEntry(entry, text, 3000, [[0,at,'typed',entry.date], [at,text.length,'pasted']])
    }
    assert.deepEqual(entry.timeline.at(-1), [2000, 740])
    assert.deepEqual([dailyCount(entry), entry.peakWords, done(entry), entry.completedAt], [740, 740, false, null])
    recordEdit(entry, entry.text + ' ' + words(10), 603000)
    assert.deepEqual([entry.completedAt, entry.timeTo750Ms, entry.breaksAtGoal, entry.breaks], [603000, 1000, 1, 1])
    recordEdit(entry, entry.text + ' again', 1203000)
    assert.deepEqual([entry.completedAt, entry.timeTo750Ms, entry.breaksAtGoal, entry.breaks], [603000, 1000, 1, 2])
  }
})

test('small imports and restores cannot turn an existing writing session into a goal', () => {
  for (const action of ['import', 'restore project', 'restore page']) {
    const {entry, project, chapter} = setup()
    recordEdit(entry, words(700), 1000)
    recordEdit(entry, words(740), 2000, 1000)
    if (action === 'import') {
      chapter.text = words(10)
      importProject(entry, project)
    } else if (action === 'restore project') {
      restoreChapters(entry, project, [{...chapter, text:words(10)}], 3000)
    } else {
      const at = entry.text.length, text = words(750)
      restoreEntry(entry, text, 3000, [[0,at,'typed',entry.date], [at,text.length,'pasted']])
    }
    assert.deepEqual(entry.timeline.at(-1), [2000, 740])
    assert.equal(dailyCount(entry),740)
    recordEdit(entry, entry.text + ' again', 603000)
    assert.deepEqual([entry.completedAt, entry.timeTo750Ms, entry.breaksAtGoal, entry.breaks], [null, null, undefined, 1])
  }
  const {entry} = setup()
  entry.goal = 50
  entry.text = words(60)
  recordImport(entry)
  assert.deepEqual([entry.completedAt, entry.breaksAtGoal, entry.peakWords], [null, undefined, 0])
})

test('legacy totals remain frozen while edits earn new credit', () => {
  const s = setup()
  s.chapter.text = words(3)
  s.entry.projectWords = 2
  s.project.written = s.chapter.written = 3
  s.project.credit = {date:s.entry.date, words:2, clipboard:'0123456789abcdef:22'}
  s.chapter.credit = {date:s.entry.date, words:2, marks:'122'}
  edit(s, words(4))
  assert.equal(dailyCount(s.entry), 3)
  assert.deepEqual(s.project.credit, {date:s.entry.date, words:3, base:2})
  assert.deepEqual([s.entry.floor, s.project.frozen, s.chapter.frozen], [2, 3, 3])
  assert.equal(s.chapter.credit?.words, s.project.credit.words)
  assert.deepEqual([s.project.written, s.chapter.written], [4, 4])
})

test('legacy single-chapter books can start with just a project total', () => {
  const s = setup()
  s.chapter.text = words(10)
  s.entry.projectWords = 5
  s.project.credit = {date:s.entry.date, words:5}
  edit(s, words(11))
  assert.deepEqual([dailyCount(s.entry), s.project.written, s.chapter.written], [6, 6, 6])
  assert.deepEqual([s.project.credit.words, s.chapter.credit?.words], [6, 6])
})

test('legacy paste allowances and removals neither earn nor consume new writing', () => {
  for (const pasted of [true, false]) {
    const s = setup()
    s.entry.startedAt = 1
    s.project.credit = {date:s.entry.date, words:0, ...(pasted ? {pasted:500} : {removed:500})}
    if (pasted) {
      s.chapter.text = words(500)
      edit(s, '', 'deleteContentBackward')
    }
    edit(s, words(750))
    assert.deepEqual([vocabularyWords(s.chapter).length, manuscriptGrowth(s.entry), dailyCount(s.entry)], [750, 750, 750])
    assert.deepEqual([s.project.written, s.chapter.written, done(s.entry)], [750, 750, true])
  }
})

test('upgrade keeps the day’s existing credit as a floor and seeds all manuscripts exactly once', () => {
  const {entry, project} = setup()
  const date = entry.date
  entry.text = words(40)
  entry.projectWords = 60
  entry.startedAt = 1
  const books = [
    {...project, id:'a', credit:{date, words:60, pasted:500}},
    {...project, id:'b', credit:{date, words:0, removed:700}},
    {...project, id:'c', credit:{date:shift(date, -1), words:0, removed:500}},
  ]
  migrateCredit(entry, books)
  assert.deepEqual([entry.floor, entry.projectWords, manuscriptGrowth(entry), dailyCount(entry)], [100, 60, 60, 100])
  assert.deepEqual(entry.origins, [[0, entry.text.length, 'legacy']])
  recordEdit(entry, '', 2, 1, 'deleteContentBackward')
  assert.equal(dailyCount(entry), 100)
  const loaded = structuredClone(entry)
  migrateCredit(loaded, books)
  assert.deepEqual(loaded, entry)
  recordEdit(loaded, words(300), 3)
  assert.deepEqual([loaded.floor, dailyCount(loaded)], [100, 400])
  const tomorrow = blankEntry(shift(date, 1))
  migrateCredit(tomorrow, books)
  assert.deepEqual([tomorrow.floor, dailyCount(tomorrow), tomorrow.origins], [undefined, 0, []])
})

test('a legacy deficit affects only the migrated day’s floor', () => {
  const {entry, project} = setup()
  entry.projectDeficit = 250
  entry.journalBulk = 200
  entry.text = words(210)
  project.credit = {date:entry.date, words:0, removed:250}
  migrateCredit(entry, [project])
  assert.deepEqual([entry.projectDeficit, manuscriptGrowth(entry), dailyCount(entry)], [undefined, 0, 0])
  recordEdit(entry, entry.text + ' new', 1)
  assert.equal(dailyCount(entry), 1)
})

test('a saved blank day is visible history and can receive imported journal text', () => {
  const day = blankEntry('2026-12-22')
  assert.equal(hasEntry(day), false)
  day.revision = 1
  assert.equal(hasEntry(day), true)
  assert.equal(placeholder(day), true)
  for (const fields of [{text:' '}, {title:'Title'}, {projectDeficit:1}, {journalBulk:100}, {entered:1}, {projectGrowth:-1}, {projectEntered:1}, {legacyCredit:1}, {startedAt:0}, {peakWords:1}])
    assert.equal(placeholder({...day, ...fields}), false)
})

test('typing Markdown after a 100-word paste credits only the new prose', () => {
  for (const source of [' [Source](https://example.org/path)', '\n1. New', '\n- [x] Draft', '\n> - [x] Draft']) {
    const state = setup(), { entry, project, chapter } = state
    edit(state, words(100), 'insertFromPaste')
    for (const character of source) edit(state, chapter.text + character)
    assert.equal(countWords(chapter.text), 101, source)
    assert.equal(dailyCount(entry), 1, source)
    assert.equal(project.written, 1, source)
    assert.equal(chapter.written, 1, source)
    assert.deepEqual(project.credit, {date:entry.date, words:1}, source)
    assert.equal(vocabularyWords(chapter).length, 1, source)
  }
})

test('Markdown typed before existing prose cannot earn credit for pasted words', () => {
  for (const source of ['[Source](https://example.org/path)', '1. New', '- [x] Draft', 'Rain[^1].',
    'st**ar**', '***one******two***', 'word[x](https://example.org)']) {
    const state = setup(), {entry, project, chapter} = state
    let prefix = words(99) + '\n\n'
    edit(state, prefix + ' after', 'insertFromPaste')
    for (const character of source) {
      prefix += character
      edit(state, prefix + ' after')
      assert.equal(entry.projectWords, countWords(chapter.text) - 100, prefix)
      assert.equal(project.credit?.words, entry.projectWords, prefix)
    }
    assert.equal(countWords(chapter.text), 101)
    assert.equal(entry.projectWords, 1)
  }
})

test('paste thresholds use the complete text, even when it ends in a number', () => {
  const state = setup()
  edit(state, words(99) + '\n\n2024', 'insertFromPaste')
  assert.equal(state.entry.projectWords, 0)
  assert.equal(countWords(state.chapter.text), 100)
  edit(state, state.chapter.text + '5')
  edit(state, state.chapter.text + ' notes')
  assert.equal(state.entry.projectWords, 1)
})

test('incomplete Markdown never crosses a goal before the next prose word', () => {
  for (const source of [' [Source](https://example.org/path)', '\n1. New', '\n- [x] Draft', ' Rain[^1].']) {
    const state = setup(), { entry, chapter } = state
    entry.goal = 2
    edit(state, words(100), 'insertFromPaste')
    let now = 1
    for (const character of source) {
      edit(state, chapter.text + character)
      recordEdit(entry, entry.text, ++now)
      assert.equal(done(entry), false, chapter.text.slice(words(100).length))
    }
    assert.equal(entry.peakWords, 1)
    assert.equal(entry.completedAt, null)
    recordManuscriptEdit(entry, state.project, chapter, chapter.text + ' Later', ++now)
    assert.equal(entry.completedAt, now)
  }
})

test('checking a quoted task changes no manuscript credit', () => {
  const state = setup()
  state.chapter.text = '> - [ ] Draft'
  edit(state, '> - [x] Draft', 'insertReplacementText')
  assert.equal(dailyCount(state.entry), 0)
  assert.equal(state.project.written, 0)
})

test('typing reference links, titles and code counts only the resulting prose', () => {
  for (const [source, visible] of [
    ['See [another source][src]\n\n[src]: https://example.org/path', 3],
    ['[Source][label] here\n\n[label]: https://example.org/path', 2],
    ['[src]: https://example.org/path', 0],
    ['[Source](https://example.org/a_(b) "Read this")', 1],
    ['[Source](<https://example.org/path>)', 1],
    ['[one](u)[two](v)', 1],
    ['Alpha<br>beta <em>gamma</em>', 3],
    ['Rain[^1].\n\n[^1]: Rain.', 1],
    ['```\n[Source](https://example.org/path)\n```', 5],
  ] as const) {
    const state = setup(), { entry, project, chapter } = state
    edit(state, words(100), 'insertFromPaste')
    for (const character of '\n\n' + source) {
      edit(state, chapter.text + character, character === '\n' ? 'insertParagraph' : 'insertText')
      assert.equal(entry.projectWords, countWords(chapter.text) - 100, chapter.text.slice(words(100).length))
      assert.equal(project.credit?.words, entry.projectWords, chapter.text.slice(words(100).length))
    }
    assert.equal(countWords(chapter.text), 100 + visible, source)
    assert.equal(dailyCount(entry), visible, source)
    assert.equal(vocabularyWords(chapter).length, visible, source)
  }
})

test('multi-word references count literal labels on leaving their paragraph and never credit the paste', () => {
  const definition = '[city map]: https://example.org/map'
  for (const [source, visible] of [
    [definition, 0],
    ['See [the map][city map].\n\n' + definition, 3],
    ['[the map][city map].\n\n' + definition, 2],
    ['[The map] appeared twice.', 4],
    ['```\n' + definition + '\n```', 6],
  ] as const) {
    const s = setup()
    s.entry.goal = visible + 1
    edit(s, words(100), 'insertFromPaste')
    for (const character of '\n\n' + source) edit(s, s.chapter.text + character)
    assert.equal(countWords(s.chapter.text), 100 + visible, source)
    const peak=source.includes('][city map]')?visible+2:visible
    assert.deepEqual([badgeCount(s.entry), dailyCount(s.entry), s.entry.peakWords, s.project.written, s.chapter.written],
      [visible,visible,peak,visible,visible], source)
    assert.equal(done(s.entry), peak >= s.entry.goal)
  }
})

test('typing formatting before a large paste never earns its words as syntax resolves', () => {
  for (const [source, visible] of [
    ['[^1]: City.\n\n', 0],
    ['[city map]: https://example.org/map\n\n', 0],
    ["**Simon**'s ", 1],
  ] as const) {
    const s = setup(), pasted = 'word '.repeat(800)
    edit(s, pasted, 'insertFromPaste')
    let typed = ''
    for (const character of source) {
      typed += character
      edit(s, typed + pasted)
      const typedWords=vocabularyWords(s.chapter)
      assert.ok(typedWords.every(word=>!word.includes('word')), typed)
      assert.equal(dailyCount(s.entry),typedWords.length,typed)
    }
    assert.equal(countWords(s.chapter.text), 800 + visible, source)
    assert.deepEqual([badgeCount(s.entry), dailyCount(s.entry), s.project.written, s.chapter.written],
      Array(4).fill(visible), source)
    assert.equal(done(s.entry), false)
  }
})

test('resuming an unfinished footnote before pasted prose does not credit that prose', () => {
  const s = setup(), pasted = 'word '.repeat(800)
  edit(s, pasted, 'insertFromPaste')
  let prefix = ''
  for (const character of '[^1]: Cit') {
    prefix += character
    edit(s, prefix + pasted)
  }
  for (const ending of ['\n', 'y.\n']) {
    const reopened = structuredClone(s)
    let typed = prefix
    for (const character of ending) {
      typed += character
      edit(reopened, typed + pasted)
    }
    assert.equal(countWords(reopened.chapter.text), 800)
    assert.deepEqual([dailyCount(reopened.entry), reopened.entry.peakWords, reopened.chapter.written], [0, 0, 0])
  }
})

test('recognising unfinished syntax in pasted prose earns no credit for it', () => {
  for (const [fragment, end] of [['[Source](https://example.org/path', ')'], ['1', '.'], ['- [x', '] ']] as const) {
    const state = setup()
    edit(state, words(100) + '\n\n' + fragment, 'insertFromPaste')
    edit(state, state.chapter.text + end)
    assert.equal(state.entry.projectWords, 0, fragment)
    assert.equal(state.project.credit?.words, 0, fragment)
  }
})

test('journal goals ignore unfinished Markdown while preserving literal text and completed numbers', () => {
  for (const source of ['[Source](https://example.org/path)', '1. New', '- [x] Draft', 'Rain[^1].']) {
    const entry = blankEntry('2026-12-21')
    entry.goal = 2
    for (const character of source) {
      recordEdit(entry, entry.text + character, 1)
      assert.equal(done(entry), false, entry.text)
    }
    assert.equal(dailyCount(entry), 1)
    recordEdit(entry, entry.text + ' Next', 2)
    assert.equal(entry.completedAt, 2)
  }
  for (const source of ['[x](https://one)[y](https://two)', '2024\n\nJanuary', 'He wrote [yes][no] on the card.',
    '\\[literal](https://example.org/path)', '`[literal](https://example.org/path)`', '100\n200\n300\n']) {
    const entry = blankEntry('2026-12-21')
    assert.equal(recordEdit(entry, source, 1), countWords(source), source)
    assert.equal(dailyCount(entry), countWords(source), source)
  }
})

test('typing comment delimiters before existing prose counts only the ordinary words inside', () => {
  for (const [size, source, added] of [[750, '<!-- revise -->', 1], [800, '<!-- fix dates -->', 2]] as const) {
    const s = setup(), original = words(size)
    s.chapter.text = original
    let typed = ''
    for (const character of source) {
      typed += character
      edit(s, typed + original)
      assert.ok(dailyCount(s.entry) <= added, typed)
      assert.equal(done(s.entry), false)
    }
    assert.equal(countWords(s.chapter.text), size + added)
    assert.deepEqual([badgeCount(s.entry), dailyCount(s.entry), s.chapter.written, s.project.written], Array(4).fill(added))
    edit(s, original, 'historyUndo')
    assert.deepEqual([dailyCount(s.entry), s.chapter.written, s.project.written, s.entry.completedAt], [0, 0, 0, null])
  }
})

test('typing an entity never credits its name, including after a large paste', () => {
  for (const source of ['Alice &amp; Bob', 'Tom &amp; Jerry', 'Tom &#38; Jerry', 'Tom &#x26; Jerry']) {
    for (const pasted of [false, true]) {
      const s = setup()
      s.entry.goal = 3
      if (pasted) edit(s, words(100) + ' ', 'insertFromPaste')
      for (const character of source) edit(s, s.chapter.text + character)
      assert.deepEqual([badgeCount(s.entry), dailyCount(s.entry), s.project.written, s.chapter.written], [2, 2, 2, 2], source)
      assert.equal(s.entry.completedAt, null)
    }
  }
})

test('a number or entity that becomes syntax leaves no extra goal or peak', () => {
  for (const source of ['Alice &amp;', 'Alice\n\n12.', 'Alice\n\n1)']) {
    const entry = blankEntry('2026-12-21')
    entry.goal = 2
    for (const character of source) recordEdit(entry, entry.text + character, 1)
    assert.deepEqual([dailyCount(entry), entry.peakWords, entry.completedAt, done(entry)], [1, 1, null, false], source)
    recordEdit(entry, entry.text + ' Bob', 2)
    assert.equal(entry.completedAt, 2)
    for (const character of '\n\n1.') recordEdit(entry, entry.text + character, 3)
    assert.deepEqual([dailyCount(entry), entry.peakWords, entry.completedAt], [2, 2, 2])
  }
})

test('a standalone final number counts through saving and reopening on both writing surfaces', () => {
  for (const [opening, ending, goal] of [
    ['His name was Sam.', '1995', 5], [words(749), '1984', 750], ['Page', '7', 2],
  ] as const) {
    for (const manuscript of [false, true]) {
      const s = setup()
      s.entry.goal = goal
      let text = opening + '\n\n'
      const write = () => manuscript ? edit(s, text) : recordEdit(s.entry, text, 1)
      write()
      for (const digit of ending) {
        text += digit
        write()
      }
      const reopened: typeof s = JSON.parse(JSON.stringify(s))
      for (const {entry, project, chapter} of [s, reopened]) {
        assert.deepEqual([badgeCount(entry), dailyCount(entry), entry.peakWords, entry.timeline.at(-1)?.[1]],
          [goal, goal, goal, goal], ending)
        assert.equal(entry.completedAt, 1)
        assert.ok(done(entry))
        if (manuscript) assert.deepEqual([entry.projectWords, project.written, chapter.written], [goal, goal, goal])
      }
    }
  }
})

test('deleting and restoring a split chapter keeps both chapters’ frozen history',()=>{
  const s=setup()
  edit(s,'one two three')
  const day=blankEntry(shift(s.entry.date,1)), tail:Chapter={id:'tail',title:'',text:''}
  splitChapter(s.chapter,tail,4,s.project,day)
  s.project.chapters.push(tail)
  const split=structuredClone(s.project.chapters)
  restoreChapters(day,s.project,[s.chapter])
  assert.equal(s.project.removedChapters?.[0]?.written,2)
  restoreChapters(day,s.project,split)
  assert.deepEqual(s.project.chapters.map(c=>c.written),[1,2])
  assert.deepEqual([s.project.written,dailyCount(day)],[3,0])
})

test('restoring across nested splits moves the frozen words through both boundaries once',()=>{
  const s=setup()
  edit(s,'one two three')
  const whole=structuredClone(s.project.chapters), day=blankEntry(shift(s.entry.date,1))
  const second:Chapter={id:'second',title:'',text:''}, third:Chapter={id:'third',title:'',text:''}
  splitChapter(s.chapter,second,4,s.project,day)
  s.project.chapters.push(second)
  splitChapter(second,third,4,s.project,day)
  s.project.chapters.push(third)
  const split=structuredClone(s.project.chapters)
  for (const chapters of [whole,split,whole,split]) {
    restoreChapters(day,s.project,chapters)
    assert.deepEqual(s.project.chapters.map(c=>c.written),chapters===whole?[3]:[1,1,1])
    assert.deepEqual([s.project.written,dailyCount(day)],[3,0])
  }
})
