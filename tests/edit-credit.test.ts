import assert from 'node:assert/strict'
import test from 'node:test'
import './dom.mjs'
import { createEditor } from '../src/editor.ts'
import { badgeCount, blankEntry, dailyCount, done, importProject, recordEdit, recordImport, recordManuscriptEdit, replaceChapters,
  restoreChapters, restoreEntry, splitChapter, vocabularyWords } from '../src/journal.ts'
import { manuscriptChanges } from '../src/find-text.ts'
import { copiedOrigins } from '../src/origins.ts'
import type { Chapter, Entry, Project, TextRanges } from '../src/types.ts'

function setup() {
  const entry = blankEntry('2026-12-21')
  entry.goal = 2
  const chapter: Chapter = {id:'a', title:'', text:'Yesterday'}
  const project: Project = {id:'p', title:'Book', kind:'book', archived:false, revision:1, updatedAt:1, chapters:[chapter]}
  recordManuscriptEdit(entry, project, chapter, '', 1, 'deleteByCut')
  return {entry, project, chapter}
}

const replaceMary = {matches:[{start:0, end:4}], replacement:'Mary Jane'}

for (const surface of ['journal','chapter']) test(surface + ' replace, undo, redo and cutting a replacement preserve only surviving credit', t => {
  const {entry, project, chapter} = setup()
  const doc = surface === 'journal' ? entry : chapter
  const ed = createEditor(undefined, [], undefined, undefined, () => doc)
  document.body.append(ed)
  t.after(() => { ed.dispose(); ed.remove() })
  ed.addEventListener('input', ev => {
    if (surface === 'journal') recordEdit(entry, ed.value, 3, 2, ev.inputType, ev.data, ed.selectionBeforeInput)
    else recordManuscriptEdit(entry, project, chapter, ed.value, 3, ev.inputType, ev.data, 2, ed.selectionBeforeInput)
  })
  ed.focus()
  ed.insertText('Mary left')
  const progress = structuredClone(entry.sessionTimeline)
  // Deleting yesterday's prose no longer offsets either typed word. The goal
  // was earned at this point and keeps that time through all later edits.
  assert.equal(dailyCount(entry), 2)
  for (const [apply, expected] of [[() => ed.applyReplacement('Mary Jane left', 9, replaceMary), 1],
    [ed.undo, 2], [ed.redo, 1]] as const) {
    apply()
    assert.deepEqual([dailyCount(entry), entry.peakWords, done(entry), entry.completedAt], [expected, 2, true, 3])
    assert.deepEqual(entry.sessionTimeline, progress)
    assert.equal(entry.timeline.at(-1)?.[1],expected)
    assert.equal(dailyCount(structuredClone(entry)), expected)
    if (surface === 'chapter') assert.deepEqual([chapter.written, project.written, entry.projectWords], Array(3).fill(expected))
  }
  // A manual cut can also remove the extra word. Undoing that cut must
  // bring the exclusion back with it, even after the Find bar is gone.
  ed.setSelectionRange(5, 10)
  ed.insertText('')
  assert.equal(String(ed.value), 'Mary left')
  ed.undo()
  assert.equal(ed.value, 'Mary Jane left')
  assert.deepEqual([dailyCount(entry), entry.peakWords, done(entry)], [1, 2, true])
  // Navigation audit #2. Immediately putting ‘Jane ’ back must preserve
  // the replacement's origin, even though it is shorter than 100 words.
  const clipboardData = new DataTransfer()
  ed.setSelectionRange(5, 10)
  for (const action of ['cut','paste']) {
    ed.dispatchEvent(new ClipboardEvent(action, {clipboardData, cancelable:true, bubbles:true}))
    assert.equal(ed.value, action === 'cut' ? 'Mary left' : 'Mary Jane left')
    assert.equal(dailyCount(entry), 1)
    assert.deepEqual(vocabularyWords(doc), ['left'])
  }
  assert.equal(entry.completedAt, 3)
  ed.setSelectionRange(ed.value.length)
  ed.insertText(' again')
  assert.equal(dailyCount(entry), 2)
  assert.ok(done(entry))
})

test('book replacements and version restores preserve origins across saves and reordered chapters', () => {
  const {entry, project, chapter} = setup()
  recordManuscriptEdit(entry, project, chapter, 'Mary left', 2)
  project.chapters.push({id:'b', title:'', text:'End'})
  const original = structuredClone(project.chapters), timeline = structuredClone(entry.sessionTimeline)
  replaceChapters(entry, project, new Map([['a','Mary Jane left']]), 3, new Map([['a',replaceMary]]))
  const replacement = structuredClone(project.chapters)
  for (const version of [replacement, original, replacement, original]) {
    project.chapters.reverse()
    restoreChapters(entry, project, structuredClone(version), 4)
    const count = version === original ? 2 : 1
    assert.deepEqual([dailyCount(entry), entry.peakWords, done(entry)], [count, 2, true])
    assert.deepEqual([project.written, project.chapters[0]?.written, entry.projectWords], [count, count, count])
    assert.deepEqual(entry.sessionTimeline, timeline)
    assert.equal(entry.timeline.at(-1)?.[1],count)
  }
})

test('restoring either side of a replacement uses its own origins without local version labels', () => {
  const entry = blankEntry('2026-12-21')
  recordEdit(entry, 'Mira', 1)
  const first = structuredClone(entry)
  recordEdit(entry, 'Ms Mira', 2, 1, 'insertReplacementText', null, {start:0, end:4, internal:true})
  const replaced = structuredClone(entry)
  for (const version of [first, replaced, first, replaced]) {
    restoreEntry(entry, version.text, 3, version.origins)
    assert.equal(dailyCount(entry), version === first ? 1 : 0)
    assert.deepEqual(vocabularyWords(entry), version === first ? ['Mira'] : [])
  }
  const {project, chapter} = setup()
  chapter.text = 'Ms Mira'
  delete chapter.credit
  project.chapters.push({id:'b', title:'', text:'Other'})
  importProject(entry, project)
  const original = structuredClone(project.chapters)
  replaceChapters(entry, project, new Map([['a','Mira']]))
  project.chapters.reverse()
  restoreChapters(entry, project, original)
  assert.deepEqual([dailyCount(entry), project.written, project.chapters[0]?.written], [0, 0, 0])
})

test('restoring legacy text or splitting a word cannot add new credit', () => {
  for (const surface of ['journal','chapter','split']) {
    const {entry, project, chapter} = setup()
    if (surface === 'journal') {
      recordEdit(entry, 'Mary left', 2)
      restoreEntry(entry, 'Mary Jane left')
    } else {
      recordManuscriptEdit(entry, project, chapter, 'Mary left', 2)
      if (surface === 'chapter') restoreChapters(entry, project, [{id:chapter.id, title:'', text:'Mary Jane left'}])
      else splitChapter(chapter, {id:'b', title:'', text:''}, 2, project, entry)
    }
    assert.deepEqual([dailyCount(entry), entry.peakWords, done(entry)], [surface === 'split' ? 2 : 0, 2, true], surface)
  }
})

test('manually deleting replacement growth leaves no cost on the next typed word', () => {
  const {entry} = setup()
  recordEdit(entry, 'Mary left', 2)
  recordEdit(entry, 'Mary Jane left', 3, 2, 'insertReplacementText', null, {start:0,end:4,internal:true})
  recordEdit(entry, 'Mary left', 4, 3, 'deleteByCut', null, {start:5,end:10})
  assert.equal(dailyCount(entry), 1)
  recordEdit(entry, 'Mary left town', 5)
  assert.equal(dailyCount(entry), 2)
})

test('cutting the only typed word leaves a replaced import uncredited', () => {
  for (const surface of ['journal', 'chapter']) {
    const entry = blankEntry('2026-12-21')
    if (surface === 'journal') {
      entry.text = 'old'
      recordImport(entry)
      recordEdit(entry, 'old new', 1)
      recordEdit(entry, 'blue new', 2, 1, 'insertReplacementText', null, {start:0, end:3, internal:true})
      recordEdit(entry, 'blue', 3, 2, 'deleteByCut', null, {start:4, end:8})
    } else {
      const {project, chapter} = setup()
      chapter.text = 'old'
      delete chapter.credit
      importProject(entry, project)
      recordManuscriptEdit(entry, project, chapter, 'old new', 1)
      replaceChapters(entry, project, new Map([[chapter.id, 'blue new']]))
      recordManuscriptEdit(entry, project, chapter, 'blue', 3, 'deleteByCut', null, 1, {start:4, end:8})
      assert.deepEqual([project.written, chapter.written], [0, 0])
    }
    assert.deepEqual([dailyCount(entry), badgeCount(entry)], [0, 0], surface)
  }
})

test('splitting a word cannot undo a shorter replacement', () => {
  const {project, chapter} = setup()
  const entry = blankEntry('2026-12-22')
  recordManuscriptEdit(entry, project, chapter, 'the end', 1)
  replaceChapters(entry, project, new Map([[chapter.id, 'the']]), 2,
    new Map([[chapter.id, {matches:[{start:0, end:7}], replacement:'the'}]]))
  const tail: Chapter = {id:'b', title:'', text:''}
  splitChapter(chapter, tail, 1, project, entry)
  assert.deepEqual([dailyCount(entry), badgeCount(entry), entry.projectWords, project.written], [0, 0, 0, 0])
  assert.equal((chapter.written ?? 0) + (tail.written ?? 0), 0)
})

test('cutting both fragments of a split leaves the other typed words credited', () => {
  const {project, chapter} = setup(), entry = blankEntry('2026-12-22')
  recordManuscriptEdit(entry, project, chapter, 'cat dog', 1)
  const tail: Chapter = {id:'b', title:'', text:''}
  splitChapter(chapter, tail, 1, project, entry)
  project.chapters.push(tail)
  recordManuscriptEdit(entry, project, chapter, '', 2, 'deleteByCut')
  recordManuscriptEdit(entry, project, tail, 'dog', 3, 'deleteByCut')
  assert.deepEqual([dailyCount(entry), badgeCount(entry), project.written, tail.written], [1, 1, 1, 1])
})

test('restoring the version before a split recovers its typed vocabulary even after replacement', () => {
  const {project, chapter} = setup(), entry = blankEntry('2026-12-22')
  recordManuscriptEdit(entry, project, chapter, 'rain snow', 1)
  const original = structuredClone(project.chapters)
  const tail: Chapter = {id:'b', title:'', text:''}
  splitChapter(chapter, tail, 5, project, entry)
  project.chapters.push(tail)
  for (const word of ['sun', 'snow']) replaceChapters(entry, project, new Map([[tail.id, word]]))
  assert.deepEqual(vocabularyWords(tail), [])
  assert.equal(dailyCount(entry), 1)
  restoreChapters(entry, project, original)
  const restored = project.chapters[0]
  assert.ok(restored)
  assert.deepEqual(vocabularyWords(restored), ['rain','snow'])
  assert.deepEqual([dailyCount(entry), badgeCount(entry), project.written], [2, 2, 2])
})

test('a split after deleting old words leaves new writing fully credited', () => {
  const {project, chapter} = setup(), entry = blankEntry('2026-12-22')
  chapter.text = 'old zero'
  importProject(entry, project)
  recordManuscriptEdit(entry, project, chapter, 'zero', 1, 'deleteByCut')
  const tail: Chapter = {id:'b', title:'', text:''}
  splitChapter(chapter, tail, 2, project, entry)
  project.chapters.push(tail)
  recordManuscriptEdit(entry, project, chapter, 'ze one', 2)
  assert.deepEqual([dailyCount(entry), entry.projectWords, project.written], [1, 1, 1])
})

test('restoring a split after a shorter version cannot recover the same word twice', () => {
  const {project, chapter, entry} = setup()
  recordManuscriptEdit(entry, project, chapter, 'red', 2)
  const short = structuredClone(project.chapters)
  recordManuscriptEdit(entry, project, chapter, 'red blue', 3)
  const tail: Chapter = {id:'b', title:'', text:''}
  splitChapter(chapter, tail, 1, project, entry)
  project.chapters.push(tail)
  const split = structuredClone(project.chapters)
  for (const version of [short, split, short, split]) {
    restoreChapters(entry, project, structuredClone(version))
    const expected = version === short ? 1 : 2
    assert.deepEqual([dailyCount(entry), entry.projectWords, project.written], [expected, expected, expected])
    assert.deepEqual([entry.peakWords, entry.completedAt, done(entry)], [2, 3, true])
  }
})

// Navigation audit #5. A replacement removes all the matched words' credit,
// including the name repeated verbatim in the inserted phrase.
test('deleting the typed word beside a replacement leaves no journal credit', () => {
  const entry = blankEntry('2026-12-21')
  entry.goal = 3
  recordEdit(entry, 'Mary left', 1)
  recordEdit(entry, 'Mary Jane left', 2, 1, 'insertReplacementText', null, {start:0,end:4,internal:true})
  recordEdit(entry, 'Mary Jane', 3, 2, 'deleteByCut', null, {start:9,end:14})
  assert.equal(dailyCount(entry), 0)
  recordEdit(entry, 'Mary Jane again', 4)
  assert.deepEqual([dailyCount(entry), badgeCount(entry), done(entry)], [1, 1, false])
  assert.deepEqual(vocabularyWords(entry), ['again'])
})

test('deleting old manuscript words and replacement words costs nothing on the next edit', () => {
  const {entry:yesterday, project, chapter} = setup()
  recordManuscriptEdit(yesterday, project, chapter, 'Mary left', 2)
  const today = blankEntry('2026-12-22')
  recordManuscriptEdit(today, project, chapter, 'Mary', 3, 'deleteByCut')
  recordManuscriptEdit(today, project, chapter, 'Mary Jane', 4, 'insertReplacementText', null, 3,
    {start:0,end:4,internal:true})
  recordManuscriptEdit(today, project, chapter, 'Mary', 5, 'deleteByCut')
  recordManuscriptEdit(today, project, chapter, 'Mary came back', 6)
  assert.equal(dailyCount(yesterday), 2)
  assert.deepEqual([dailyCount(today), today.projectWords, chapter.credit?.words, project.credit?.words], [2, 2, 2, 2])
  // Yesterday's two words are gone. The inserted “Mary” came from Find.
  assert.deepEqual([chapter.written, project.written], [2, 2])
})

test('replacing then cutting imported manuscript prose cannot spend journal credit', () => {
  const {entry, project, chapter} = setup()
  recordEdit(entry, 'Rain fell softly', 2)
  chapter.text = 'Mary went home'
  importProject(entry, project)
  replaceChapters(entry, project, new Map([[chapter.id,'Mary Jane went home']]), 3, new Map([[chapter.id,replaceMary]]))
  recordManuscriptEdit(entry, project, chapter, 'Mary Jane went', 4, 'deleteByCut')
  assert.deepEqual([dailyCount(entry), badgeCount(entry), project.written, chapter.written], [3, 3, 0, 0])
})

// Navigation audit #3 and #4. Run the same visible-text plan as Find,
// including its separate source ranges for repeated names on one line.
function splitTotals(entry:Entry, project:Project, at:number) {
  const first=project.chapters[0], tail:Chapter={id:'b', title:'', text:''}
  assert.ok(first)
  splitChapter(first,tail,at,project,entry)
  return [first.written,tail.written]
}
function rename(entry:Entry, project:Project, name:string, replacement:string) {
  const changes=manuscriptChanges(project,name,replacement)
  assert.equal(changes.length,1)
  const plan=new Map(changes.map(c=>[c.chapter.id,{matches:c.matches,replacement}]))
  replaceChapters(entry,project,new Map(changes.map(c=>[c.chapter.id,c.text])),4,plan)
}

test('putting the first scene back before a bulk paste keeps its exact credit at a split',()=>{
  const {entry,project,chapter}=setup()
  const typed='blue '.repeat(200)+'\n\n', pasted='rain '.repeat(200)
  recordManuscriptEdit(entry,project,chapter,typed,2)
  recordManuscriptEdit(entry,project,chapter,typed+pasted,3,'insertFromPaste',pasted)
  const origins=copiedOrigins(chapter,0,typed.length,typed)
  const selection={start:0,end:typed.length}
  recordManuscriptEdit(entry,project,chapter,pasted,4,'deleteByCut',null,3,selection)
  recordManuscriptEdit(entry,project,chapter,typed+pasted,5,'insertFromPaste',typed,4,{start:0,end:0,internal:true,origins})
  assert.deepEqual(splitTotals(entry,project,typed.length),[200,0])
})

test('shortening every name cannot transfer credit to another pasted scene',()=>{
  const {entry,project,chapter}=setup()
  const typed='Mary Jane '.repeat(100)+'\n\n', pasted='rain '.repeat(100)
  recordManuscriptEdit(entry,project,chapter,typed,2)
  recordManuscriptEdit(entry,project,chapter,typed+pasted,3,'insertFromPaste',pasted)
  rename(entry,project,'Mary Jane','Mary')
  assert.equal(chapter.text,'Mary '.repeat(100)+'\n\n'+pasted)
  assert.deepEqual(splitTotals(entry,project,chapter.text.indexOf('rain')),[0,0])
})

test('replacing both occurrences on one line keeps the intervening typed word on its side of the split',()=>{
  const {entry,project,chapter}=setup()
  const start='Mira '+'rain '.repeat(100), pasted=start+'Mira'
  recordManuscriptEdit(entry,project,chapter,pasted,2,'insertFromPaste',pasted)
  recordManuscriptEdit(entry,project,chapter,start+'fresh Mira',3,'insertText','fresh ',2,{start:start.length,end:start.length})
  rename(entry,project,'Mira','Dr Mira')
  assert.equal(chapter.text,'Dr '+start+'fresh Dr Mira')
  assert.deepEqual(splitTotals(entry,project,chapter.text.indexOf('fresh')),[0,1])
})

for(const method of ['undo','version'])test(method+' after the first replacement today restores yesterday’s word locations',()=>{
  const {entry,project,chapter}=setup()
  const pasted='rain '.repeat(100)+'\n\n', original=pasted+'Mary Jane '.repeat(100)
  recordManuscriptEdit(entry,project,chapter,pasted,2,'insertFromPaste',pasted)
  recordManuscriptEdit(entry,project,chapter,original,3)
  const version=structuredClone(project.chapters), today=blankEntry('2026-12-22')
  const [change]=manuscriptChanges(project,'Mary Jane','Mary')
  assert.ok(change)
  const capture:TextRanges={}
  recordManuscriptEdit(today,project,chapter,change.text,4,'insertReplacementText',null,0,
    {start:0,end:original.length,internal:true,matches:change.matches,replacement:'Mary',capture})
  assert.equal(chapter.text,pasted+'Mary '.repeat(100))
  if(method==='version')restoreChapters(today,project,version)
  else recordManuscriptEdit(today,project,chapter,original,5,'historyUndo',null,4,{start:0,end:0,restore:capture})
  assert.equal(project.chapters[0]?.text,original)
  assert.deepEqual(splitTotals(today,project,pasted.length),[0,200])
  assert.deepEqual([dailyCount(entry),dailyCount(today),project.written],[200,0,200])
})
