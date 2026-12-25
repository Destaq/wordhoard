import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test, {type TestContext} from 'node:test'
import './dom.mjs'
import { badgeStats } from '../src/badges.ts'
import { beginCut } from '../src/clipboard.ts'
import { createEditor, installClipboard, type Editor } from '../src/editor.ts'
import { badgeCount, blankEntry, closeDay, countWords, dailyCount, done, recordEdit, recordImport, forgetCopies, recordManuscriptEdit, splitChapter, trackProjects, words } from '../src/journal.ts'
import { markdown, readingPage } from '../src/markdown.ts'
import { findMatches, replacementEdit } from '../src/find-text.ts'
import { vocabularyWords } from '../src/origins.ts'
import { searchText } from '../src/search-text.ts'
import type { Chapter, Project } from '../src/types.ts'

const internal = 'application/x-wordhoard'
Object.defineProperty(globalThis, 'HTMLTextAreaElement', {value:window.HTMLTextAreaElement})
document.body.innerHTML = '<dialog id="modal"></dialog>'
installClipboard()

function writing(t: TestContext) {
  forgetCopies()
  const day = blankEntry('2026-12-21'), ed = createEditor(undefined, [], undefined, undefined, () => day)
  ed.addEventListener('input', ev => recordEdit(day, ed.value, 1, 0, ev.inputType, ev.data, ed.selectionBeforeInput))
  document.body.append(ed)
  ed.focus()
  t.after(() => { ed.dispose(); ed.remove() })
  const distinct = () => badgeStats([day], [], day.date).badges.find(b => b.key === 'wordsmith')?.value
  return {ed, day, distinct}
}

function transfer(ed: Editor, action: 'cut' | 'copy' | 'paste', clipboardData = new DataTransfer()) {
  ed.dispatchEvent(new ClipboardEvent(action, {clipboardData, cancelable:true, bubbles:true}))
  return clipboardData
}

function dragSelection(t: TestContext, ed: Editor, from: number, to: number, destination: number) {
  ed.setSelectionRange(destination)
  const caret = document.getSelection()
  assert.ok(caret?.focusNode)
  const hit = {offsetNode:caret.focusNode, offset:caret.focusOffset}
  Object.defineProperty(document, 'caretPositionFromPoint', {configurable:true, value:() => hit})
  t.after(() => { Reflect.deleteProperty(document, 'caretPositionFromPoint') })
  ed.setSelectionRange(from, to)
  const dataTransfer = new DataTransfer()
  for (const kind of ['dragstart','drop','dragend'])
    ed.dispatchEvent(Object.assign(new window.Event(kind, {bubbles:true, cancelable:true}), {dataTransfer, clientX:11, clientY:17}))
}

for (const tail of ['', '\n\n[aside]: /run.']) {
  test('a drag keeps a sentence that resembles a reference visible' + (tail ? ' beside its matching definition' : ''), t => {
    const {ed, day} = writing(t)
    const original = 'She whispered [aside]: /run.\n\nHe whispered again.' + tail
    ed.insertText(original)
    dragSelection(t, ed, original.indexOf('['), original.indexOf('\n'), original.lastIndexOf('whispered'))
    const expected = ['She','whispered','He','aside','run','whispered','again']
    assert.deepEqual(words(day.text), expected)
    assert.deepEqual(vocabularyWords(day), expected)
    assert.equal(dailyCount(day), 7)
    ed.undo()
    assert.equal(ed.value, original)
  })
}

test('cut removes exactly the selection even when that exposes a definition', t => {
  const {ed, day} = writing(t)
  ed.insertText('She whispered [aside]: /run.\n\nHe spoke.')
  ed.setSelectionRange(0, ed.value.indexOf('['))
  const first = transfer(ed, 'cut')
  assert.equal(day.text, '[aside]: /run.\n\nHe spoke.')
  ed.setSelectionRange(ed.value.indexOf('spoke'))
  transfer(ed, 'paste', first)
  assert.equal(day.text, '[aside]: /run.\n\nHe She whispered spoke.')
  ed.undo()
  ed.undo()
  ed.setSelectionRange(ed.value.indexOf('['), ed.value.indexOf('\n'))
  const second = transfer(ed, 'cut')
  assert.equal(second.getData('text/plain'), '[aside]: /run.')
  ed.setSelectionRange(0)
  transfer(ed, 'paste', second)
  assert.equal(day.text, '[aside]\\: /run.She whispered \n\nHe spoke.')
  assert.deepEqual(vocabularyWords(day), ['aside','run','She','whispered','He','spoke'])
})

test('a drop maps its destination through both rebalanced lines of emphasis', t => {
  const {ed, day} = writing(t)
  const original = '*One two three\nfour five*'
  ed.insertText(original)
  dragSelection(t, ed, 1, 5, original.indexOf('three'))
  assert.deepEqual(words(day.text), ['two','One','three','four','five'])
  assert.deepEqual(vocabularyWords(day), words(day.text))
  ed.undo()
  assert.equal(ed.value, original)
})

test('one clipboard fragment can contain both a literal example and a real declaration', t => {
  const {ed, day} = writing(t)
  const source = 'She said [aside]: /run.\n\n[map]: /west\n\nHe checked [map].'
  ed.insertText(source)
  dragSelection(t, ed, source.indexOf('['), source.indexOf('\n\nHe'), source.indexOf('checked'))
  assert.deepEqual(words(day.text), ['She','said','He','aside','run','checked','map'])
  assert.deepEqual(vocabularyWords(day), words(day.text))
  assert.match(day.text, /\[map\]: \/west/)
})

test('a drag into a link destination lands at the chosen source position', t => {
  const {ed, day} = writing(t)
  const source = 'red [sky](https://example.org) here'
  ed.insertText(source)
  dragSelection(t, ed, 0, 4, source.indexOf('example'))
  assert.equal(day.text, '[sky](https://red example.org) here')
  assert.deepEqual(vocabularyWords(day), words(day.text))
})

test('rebalancing multiline emphasis preserves a drop inside a URL', t => {
  const {ed, day} = writing(t)
  const source = '*One [site](https://example.org) three\nfour five*'
  ed.insertText(source)
  dragSelection(t, ed, 1, 5, source.indexOf('example'))
  assert.equal(day.text, '*[site](https://*One* example.org) three*\n*four five*')
  ed.undo()
  assert.equal(day.text, source)
})

test('a drag inserts only the selected characters, without extra spaces', t => {
  const {ed, day} = writing(t)
  ed.insertText('red green blue')
  dragSelection(t, ed, 0, 3, ed.value.indexOf('blue'))
  assert.equal(day.text, ' green redblue')
  assert.deepEqual(vocabularyWords(day), words(day.text))
})

test('an intermediate cut can expose a reference label when the completed drag preserves it', t => {
  const {ed, day} = writing(t)
  const source = '[r]: /west\n\nHe saw [rain][r] falling.'
  ed.insertText(source)
  dragSelection(t, ed, 0, source.indexOf('\n'), source.indexOf('saw'))
  assert.deepEqual(words(day.text), ['He','saw','rain','falling'])
  assert.deepEqual(vocabularyWords(day), words(day.text))
  assert.ok(day.text.endsWith('[r]: /west'))
})

test('pasting a destination after a bracket completes the link', t => {
  const {ed, day} = writing(t)
  ed.insertText('The [road]')
  const clip = new DataTransfer()
  clip.setData('text/plain', '(west)')
  transfer(ed, 'paste', clip)
  assert.equal(day.text, 'The [road](west)')
  assert.deepEqual(vocabularyWords(day), ['The','road'])
})

test('pasting over selected URL characters consumes the move exactly once', t => {
  const {ed, day} = writing(t)
  const link = '[site](https://example.org)'
  ed.insertText('red ' + link)
  ed.setSelectionRange(0, 4)
  const clip = transfer(ed, 'cut')
  ed.setSelectionRange(9, 11)
  transfer(ed, 'paste', clip)
  assert.equal(ed.value, '[site](htred s://example.org)')
  assert.deepEqual(vocabularyWords(day), words(day.text))
  ed.setSelectionRange(ed.value.length)
  transfer(ed, 'paste', clip)
  assert.equal(day.text, '[site](htred s://example.org)red ')
  assert.equal(day.origins?.at(-1)?.[2], 'pasted')
})

test('formatted lines keep their trailing newline on external and internal paste', t => {
  for (const fragment of ['# Dawn\n', 'A & B\n']) {
    const {ed} = writing(t)
    const source = fragment + 'The clouds broke.'
    ed.insertText(source)
    ed.setSelectionRange(0, fragment.length)
    const clip = transfer(ed, 'cut')
    const external = new DataTransfer()
    external.setData('text/plain', fragment)
    for (const payload of [external, clip]) {
      ed.setSelectionRange(0)
      transfer(ed, 'paste', payload)
      assert.equal(ed.value, source)
      ed.undo()
      assert.equal(ed.value, 'The clouds broke.')
    }
  }
})

test('pasting inside a footnote leaves the following paragraph alone', t => {
  const {ed, day} = writing(t)
  ed.insertText('A[^1]\n\n[^1]: secret note\n\nHe left early.')
  ed.setSelectionRange(day.text.indexOf('secret'))
  const clip = new DataTransfer()
  clip.setData('text/plain', 'private ')
  transfer(ed, 'paste', clip)
  assert.equal(day.text, 'A[^1]\n\n[^1]: private secret note\n\nHe left early.')
  assert.equal(dailyCount(day), 4)
})

test('a move payload with missing writing identities can only paste a copy', t => {
  const {ed, day} = writing(t)
  const clip = new DataTransfer()
  clip.setData(internal, JSON.stringify({markdown:'red', definitions:'', origins:[[0,3,'typed',day.date]], cut:beginCut()}))
  transfer(ed, 'paste', clip)
  assert.equal(day.text, 'red')
  assert.deepEqual(day.origins, [[0,3,'pasted']])
})

test('repeating a copy never completes the goal or creates extra vocabulary', t => {
  const {ed, day} = writing(t)
  const original = 'word '.repeat(150)
  ed.insertText(original)
  ed.setSelectionRange(0, original.length)
  const clip = transfer(ed, 'copy')
  ed.setSelectionRange(original.length)
  for (let i = 0; i < 4; i++) transfer(ed, 'paste', clip)
  assert.equal(day.text, original.repeat(5))
  assert.equal(dailyCount(day), 150)
  assert.equal(vocabularyWords(day).length, 150)
  assert.equal(day.origins?.at(-1)?.[2], 'pasted')
  assert.equal(day.completedAt, null)
  assert.equal(day.peakWords, 150)
  assert.equal(badgeStats([day], [], day.date).badges.find(b => b.key === 'hatchling')?.earned, false)
})

test('a cut transfers once even across an undo, redo and a copied clipboard payload', t => {
  const {ed, day} = writing(t)
  ed.insertText('rain ')
  ed.setSelectionRange(0, 5)
  const clip = transfer(ed, 'cut')
  ed.undo()
  ed.redo()
  transfer(ed, 'paste', clip)
  assert.equal(dailyCount(day), 1)
  ed.undo()
  ed.redo()
  const copy = new DataTransfer()
  copy.setData(internal, clip.getData(internal))
  transfer(ed, 'paste', copy)
  assert.equal(day.text, 'rain rain ')
  assert.equal(dailyCount(day), 1)
  ed.undo()
  ed.undo()
  transfer(ed, 'paste', clip)
  assert.equal(day.text, 'rain ')
  // Pasting again after undoing the first paste is still the same move.
  assert.equal(dailyCount(day), 1)
})

test('copying, pasting and deleting the original keeps the words earned', t => {
  const {ed, day, distinct} = writing(t)
  const long = Array.from({length:120}, (_, i) => 'word' + i).join(' ')
  ed.insertText(long + '\n\nThe end.')
  assert.equal(dailyCount(day), 122)
  ed.setSelectionRange(0, long.length)
  const clip = transfer(ed, 'copy')
  ed.setSelectionRange(ed.value.length)
  ed.insertText('\n\n')
  transfer(ed, 'paste', clip)
  assert.equal(dailyCount(day), 122)
  function erase() {
    ed.setSelectionRange(0, long.length)
    ed.dispatchEvent(new InputEvent('beforeinput', {inputType:'deleteContentBackward', bubbles:true, cancelable:true}))
  }
  erase()
  assert.equal(day.text, '\n\nThe end.\n\n' + long)
  assert.equal(dailyCount(day), 122)
  assert.equal(distinct(), 122)
  ed.undo()
  assert.equal(dailyCount(day), 122)
  erase()
  assert.equal(dailyCount(day), 122)
  // Deleting the copy as well leaves only what is still on the page.
  ed.setSelectionRange(day.text.indexOf('word0'), ed.value.length)
  ed.dispatchEvent(new InputEvent('beforeinput', {inputType:'deleteContentBackward', bubbles:true, cancelable:true}))
  assert.equal(dailyCount(day), 2)
})

test('later deletions look for a deleted copy only where the text has changed', t => {
  const {ed, day} = writing(t)
  const long = Array.from({length:40}, (_, i) => 'Line ' + i + ' of rain.').join('\n')
  ed.insertText(long + '\n\n' + 'The end came slowly. '.repeat(200))
  ed.setSelectionRange(0, long.length)
  const clip = transfer(ed, 'copy')
  ed.setSelectionRange(ed.value.length)
  transfer(ed, 'paste', clip)
  const earned = dailyCount(day)
  function erase(from: number, to: number) {
    ed.setSelectionRange(from, to)
    ed.dispatchEvent(new InputEvent('beforeinput', {inputType:'deleteContentBackward', bubbles:true, cancelable:true}))
  }
  erase(0, long.length)
  assert.equal(dailyCount(day), earned)
  erase(ed.value.length - long.length, ed.value.length)
  assert.equal(dailyCount(day), 800)
  const indexOf = String.prototype.indexOf, includes = String.prototype.includes
  let read = 0
  String.prototype.indexOf = function(text, from) {
    if (text.startsWith('Line ')) read += this.length - (from ?? 0)
    return indexOf.call(this, text, from)
  }
  String.prototype.includes = function(text, from) {
    if (text.startsWith('Line ')) read += this.length - (from ?? 0)
    return includes.call(this, text, from)
  }
  try { erase(1000, 1004) }
  finally { String.prototype.indexOf = indexOf; String.prototype.includes = includes }
  assert.ok(read > 0 && read < ed.value.length, String(read))
  // Undo brings back the copy, then the original.
  ed.undo()
  ed.undo()
  assert.equal(dailyCount(day), earned)
  ed.undo()
  assert.equal(dailyCount(day), earned)
})

test('a copied scene keeps its credit once the original is deleted from another scene', t => {
  forgetCopies()
  const day = blankEntry('2026-12-21')
  const chapters: Chapter[] = ['', ''].map(text => ({id:crypto.randomUUID(), title:'', text}))
  const book: Project = {id:crypto.randomUUID(), title:'', kind:'story', archived:false, revision:0, updatedAt:0, chapters}
  const [a, b] = chapters.map(chapter => {
    const ed = createEditor(undefined, [], undefined, undefined, () => chapter)
    ed.dataset.project = book.id
    ed.addEventListener('input', ev => recordManuscriptEdit(day, book, chapter, ed.value, 1, ev.inputType, ev.data, 0, ed.selectionBeforeInput))
    document.body.append(ed)
    t.after(() => { ed.dispose(); ed.remove() })
    return ed
  })
  assert.ok(a && b)
  trackProjects(day, [book])
  const long = Array.from({length:120}, (_, i) => 'word' + i).join(' ')
  a.focus()
  a.insertText(long)
  a.setSelectionRange(0, long.length)
  const clip = transfer(a, 'copy')
  b.focus()
  transfer(b, 'paste', clip)
  assert.equal(dailyCount(day), 120)
  assert.deepEqual(chapters.map(c => c.written), [120, 0])
  a.focus()
  a.setSelectionRange(0, long.length)
  a.dispatchEvent(new InputEvent('beforeinput', {inputType:'deleteContentBackward', bubbles:true, cancelable:true}))
  assert.equal(dailyCount(day), 120)
  assert.deepEqual(chapters.map(c => c.written), [0, 120])
  assert.equal(book.written, 120)
})

test('undoing an unpasted cut returns its credit and invalidates the move', t => {
  const {ed, day} = writing(t)
  ed.insertText('rain ')
  ed.setSelectionRange(0, 5)
  const clip = transfer(ed, 'cut')
  ed.undo()
  ed.setSelectionRange(ed.value.length)
  transfer(ed, 'paste', clip)
  assert.equal(day.text, 'rain rain ')
  assert.equal(dailyCount(day), 1)
})

for (const closed of [false, true]) {
  test('moving ' + (closed ? 'banked' : 'live') + ' words between books keeps one copy of the credit', t => {
    const original = blankEntry('2026-12-21')
    let day = original
    function open() {
      const chapter: Chapter = {id:crypto.randomUUID(), title:'', text:''}
      const book: Project = {id:crypto.randomUUID(), title:'', kind:'book', archived:false, revision:0, updatedAt:0, chapters:[chapter]}
      const ed = createEditor(undefined, [], undefined, undefined, () => chapter)
      ed.dataset.project = book.id
      ed.addEventListener('input', ev => recordManuscriptEdit(day, book, chapter, ed.value, 1, ev.inputType, ev.data, 0, ed.selectionBeforeInput))
      document.body.append(ed)
      t.after(() => { ed.dispose(); ed.remove() })
      return {book, chapter, ed}
    }
    const a = open(), b = open()
    a.ed.focus()
    a.ed.insertText('rain sky ')
    const address = a.chapter.ids?.[0]
    assert.ok(address)
    if (closed) {
      day = blankEntry('2026-12-22')
      closeDay(a.book, day.date)
    }
    trackProjects(day, [a.book, b.book])
    a.ed.setSelectionRange(0, 5)
    const clip = transfer(a.ed, 'cut')
    b.ed.focus()
    transfer(b.ed, 'paste', clip)
    assert.deepEqual(b.chapter.ids?.[0], address)
    b.ed.undo()
    assert.equal(b.book.written, 0)
    b.ed.redo()
    transfer(b.ed, 'paste', clip)
    assert.equal(b.ed.value, 'rain rain ')
    assert.deepEqual(b.chapter.ids, {0:address})
    assert.equal(b.chapter.origins?.[1]?.[2], 'pasted')
    a.ed.focus()
    a.ed.undo()
    assert.equal(a.ed.value, 'rain sky ')
    assert.deepEqual([a.chapter.written, b.chapter.written], [1, 1])
    assert.deepEqual([a.book.written, b.book.written], [1, 1])
    assert.equal(dailyCount(original), 2)
    assert.equal(dailyCount(day), closed ? 0 : 2)
  })
}

test('cutting across multiline emphasis preserves the surviving words and vocabulary', t => {
  const {ed, day} = writing(t)
  ed.insertText('*One two\nthree four*')
  ed.setSelectionRange(1, 5)
  transfer(ed, 'cut')
  assert.equal(ed.value, '*two*\n*three four*')
  assert.equal(dailyCount(day), 3)
  assert.deepEqual(vocabularyWords(day), ['two', 'three', 'four'])
})

for (const move of ['cut and paste', 'drag']) test(move + ' moves the typed word across an identical imported one when balancing emphasis', t => {
  const {ed, day} = writing(t)
  const source = 'A **wind\n  wind** here\n\nAfter.'
  ed.value = day.text = source
  recordImport(day)
  ed.setSelectionRange(4, 8)
  ed.insertText('wind')
  const live = day.live, end = source.indexOf('\n') + 1
  assert.ok(live)
  if (move === 'drag') dragSelection(t, ed, 0, end, source.indexOf('After'))
  else {
    ed.setSelectionRange(0, end)
    const clip = transfer(ed, 'cut')
    assert.equal(dailyCount(day), 0)
    ed.setSelectionRange(ed.value.indexOf('After'))
    transfer(ed, 'paste', clip)
  }
  assert.equal(day.text, '  **wind** here\n\nA **wind**\nAfter.')
  const typedAt = () => day.origins?.find(run => run[2] === 'typed')?.[0]
  assert.equal(typedAt(), day.text.lastIndexOf('wind'))
  assert.deepEqual(day.live, live)
  ed.undo()
  if (move !== 'drag') ed.undo()
  assert.equal(day.text, source)
  assert.equal(typedAt(), source.indexOf('wind'))
  assert.deepEqual(day.live, live)
})

test('a drag in an unfinished link’s paragraph preserves the plain count without advancing the peak', t => {
  const {ed, day} = writing(t)
  day.goal = 6
  const link = '[Source](https://example.com/path'
  for (const ch of 'red green ' + link) ed.insertText(ch)
  const check = (first: string, second: string) => {
    assert.equal(day.text, first + ' ' + second + ' ' + link)
    assert.deepEqual([dailyCount(day), day.peakWords, day.completedAt], [7, 3, null])
    assert.deepEqual(vocabularyWords(day), [first, second, 'Source', 'https', 'example', 'com', 'path'])
  }
  check('red', 'green')
  ed.setSelectionRange(4, 10)
  const dataTransfer = new DataTransfer()
  const drag = (type: string) => ed.dispatchEvent(Object.assign(new window.Event(type, {bubbles:true, cancelable:true}), {dataTransfer}))
  drag('dragstart')
  ed.setSelectionRange(0)
  drag('drop')
  drag('dragend')
  check('green', 'red')
  ed.undo()
  check('red', 'green')
  ed.redo()
  check('green', 'red')
})

test('native corrections target earlier words and inherit their original authorship', t => {
  const {ed, day} = writing(t)
  ed.value = day.text = 'teh '
  recordImport(day)
  ed.setSelectionRange(4)
  ed.insertText('teh')
  function correct(start: number, webkit: boolean) {
    const node = ed.firstChild?.firstChild
    assert.ok(node)
    const dataTransfer = new DataTransfer()
    dataTransfer.setData('text/plain', 'the')
    const event = new InputEvent('beforeinput', {cancelable:true, inputType:'insertReplacementText',
      ...(webkit ? {dataTransfer} : {data:'the'})})
    Object.defineProperty(event, 'getTargetRanges', {value:() => [
      {startContainer:node, startOffset:start, endContainer:node, endOffset:start + 3, collapsed:false},
    ]})
    ed.dispatchEvent(event)
  }
  correct(0, false)
  correct(4, true)
  assert.equal(ed.value, 'the the')
  assert.equal(dailyCount(day), 1)
  assert.deepEqual(day.origins, [[0, 4, 'imported'], [4, 7, 'typed', day.date]])
  assert.deepEqual(vocabularyWords(day), ['the'])
})

test('a drop uses standard caret hit testing without changing the selected source', t => {
  const {ed, day} = writing(t)
  ed.insertText('red green blue')
  ed.setSelectionRange(4, 10)
  const dataTransfer = new DataTransfer()
  const drag = (type: string) => ed.dispatchEvent(Object.assign(new window.Event(type, {bubbles:true, cancelable:true}),
    {dataTransfer, clientX:11, clientY:23}))
  const node = ed.firstChild?.firstChild
  assert.ok(node)
  const hit = (x: number, y: number) => {
    assert.deepEqual([x,y], [11,23])
    return {offsetNode:node, offset:0}
  }
  Object.defineProperties(document, {
    caretPositionFromPoint:{value:hit, configurable:true},
    caretRangeFromPoint:{value:undefined, configurable:true},
  })
  t.after(() => {
    Reflect.deleteProperty(document, 'caretPositionFromPoint')
    Reflect.deleteProperty(document, 'caretRangeFromPoint')
  })
  drag('dragstart')
  drag('drop')
  drag('dragend')
  assert.equal(ed.value, 'green red blue')
  assert.equal(dailyCount(day), 3)
  ed.undo()
  assert.equal(ed.value, 'red green blue')
})

test('a drop with neither caret API uses the rendered positions on the target line', t => {
  const {ed, day} = writing(t)
  ed.insertText('red green blue')
  ed.setSelectionRange(4, 10)
  const row = ed.firstElementChild
  assert.ok(row)
  const dataTransfer = new DataTransfer()
  const drag = (type: string) => row.dispatchEvent(Object.assign(new window.Event(type, {bubbles:true, cancelable:true}),
    {dataTransfer, clientX:3, clientY:12}))
  for (const api of ['caretPositionFromPoint', 'caretRangeFromPoint']) {
    Object.defineProperty(document, api, {value:undefined, configurable:true})
    t.after(() => { Reflect.deleteProperty(document, api) })
  }
  const original = window.Range.prototype.getBoundingClientRect
  window.Range.prototype.getBoundingClientRect = function() {
    return new window.DOMRect(2 + this.startOffset * 8, 4, 0, 16)
  }
  t.after(() => { window.Range.prototype.getBoundingClientRect = original })
  drag('dragstart')
  drag('drop')
  assert.equal(ed.value, 'green red blue')
  assert.equal(dailyCount(day), 3)
  ed.undo()
  assert.equal(ed.value, 'red green blue')
})

test('putting 999 cut words straight back restores Bowerbird through undo and redo', t => {
  const {ed, day} = writing(t)
  const original = Array.from({length:999}, (_, i) => 'rain' + i).join(' ')
  ed.insertText(original)
  const bird = () => badgeStats([day], [], day.date).badges.find(b => b.key === 'bowerbird')
  ed.setSelectionRange(0, original.length)
  const clip = transfer(ed, 'cut')
  transfer(ed, 'paste', clip)
  const check = () => {
    assert.equal(day.text, original)
    assert.equal(dailyCount(day), 999)
    assert.equal(badgeCount(day), 999)
    assert.equal(bird()?.value, 999)
    assert.equal(bird()?.earned, false)
  }
  check()
  ed.undo()
  assert.equal(bird()?.value, 0)
  ed.undo()
  check()
  ed.redo()
  ed.redo()
  check()
  ed.insertText(' finch')
  assert.equal(bird()?.value, 1000)
  assert.equal(bird()?.earned, true)
})

for (const surface of ['journal', 'manuscript']) {
  test('putting a cut replacement back never completes a goal in the ' + surface, t => {
    const day = blankEntry('2026-12-21')
    const chapter: Chapter = {id:'chapter', title:'', text:''}
    const book: Project = {id:'book', title:'', revision:0, updatedAt:0, chapters:[chapter], archived:false, kind:'book'}
    const doc = surface === 'journal' ? day : chapter
    const ed = createEditor(undefined, [], undefined, undefined, () => doc)
    ed.addEventListener('input', ev => {
      if (doc === day) recordEdit(day, ed.value, 1, 0, ev.inputType, ev.data, ed.selectionBeforeInput)
      else recordManuscriptEdit(day, book, chapter, ed.value, 1, ev.inputType, ev.data, 0, ed.selectionBeforeInput)
    })
    document.body.append(ed)
    ed.focus()
    t.after(() => { ed.dispose(); ed.remove() })
    day.goal = 2
    ed.value = doc.text = 'Mary '
    doc.origins = [[0, 5, 'pasted']]
    ed.setSelectionRange(5)
    ed.insertText('left')
    ed.applyReplacement('Mary Jane left', 9, {matches:[{start:0, end:4}], replacement:'Mary Jane'})
    ed.setSelectionRange(5, 10)
    const clip = transfer(ed, 'cut')
    transfer(ed, 'paste', clip)
    assert.equal(doc.text, 'Mary Jane left')
    assert.equal(dailyCount(day), 1)
    assert.equal(done(day), false)
    assert.equal(day.completedAt, null)
    if (doc === chapter) assert.deepEqual([book.written, chapter.written], [1, 1])
  })
}

test('a same-editor drag moves words with their origins in one undo step', t => {
  const {ed, day, distinct} = writing(t)
  ed.value = day.text = 'rain '
  recordImport(day)
  ed.setSelectionRange(ed.value.length)
  ed.insertText('sky ')
  const before = day.origins
  const address = day.ids?.[1]
  assert.ok(address)
  ed.setSelectionRange(5, 9)
  const dataTransfer = new DataTransfer()
  const drag = (type: string) => ed.dispatchEvent(Object.assign(new window.Event(type, {bubbles:true, cancelable:true}), {dataTransfer}))
  assert.ok(drag('dragstart'))
  ed.setSelectionRange(0)
  drag('drop')
  drag('dragend')
  const after = [[0, 4, 'typed', day.date], [4, 9, 'imported']]
  assert.equal(day.text, 'sky rain ')
  assert.deepEqual(day.origins, after)
  assert.deepEqual(day.ids, {0:address})
  assert.equal(distinct(), 1)
  ed.undo()
  assert.equal(day.text, 'rain sky ')
  assert.deepEqual(day.origins, before)
  assert.deepEqual(day.ids, {1:address})
  ed.redo()
  assert.equal(day.text, 'sky rain ')
  assert.deepEqual(day.origins, after)
  assert.deepEqual(day.ids, {0:address})
  assert.equal(dailyCount(day), 1)
})

test('cutting 500 words into a dormant chapter keeps activity in the original chapter', t => {
  const day = blankEntry('2026-12-21')
  const old: Chapter = {id:crypto.randomUUID(), title:'First', text:'Rain '}
  const fresh: Chapter = {id:crypto.randomUUID(), title:'Second', text:''}
  const book: Project = {id:crypto.randomUUID(), title:'Rain', revision:1, updatedAt:1, chapters:[old, fresh], archived:false, kind:'book'}
  const history = [{date:'2026-11-01', projectId:book.id, projectTitle:book.title, chapterId:old.id, title:old.title,
    text:old.text, chapterWords:1, projectWords:1, updatedAt:1}]
  function open(chapter: Chapter) {
    const ed = createEditor(undefined, [], undefined, undefined, () => chapter)
    ed.dataset.project = book.id
    ed.dataset.chapter = chapter.id
    ed.value = chapter.text
    ed.addEventListener('input', ev => recordManuscriptEdit(day, book, chapter, ed.value, 1, ev.inputType, ev.data, 0, ed.selectionBeforeInput))
    document.body.append(ed)
    ed.focus()
    ed.setSelectionRange(ed.value.length)
    t.after(() => { ed.dispose(); ed.remove() })
    return ed
  }
  const from = open(fresh)
  from.insertText('sky '.repeat(500))
  from.setSelectionRange(0, from.value.length)
  const cut = transfer(from, 'cut')
  const to = open(old)
  transfer(to, 'paste', cut)
  assert.equal(dailyCount(day), 500)
  assert.deepEqual([old.credit?.activity, fresh.credit?.activity], [0, 500])
  assert.equal(badgeStats([day], [book], day.date, history).badges.find(b => b.key === 'salmon')?.value, 0)
})

test('a drag in a split chapter preserves which chapter earned the activity', t => {
  const day = blankEntry('2026-12-21')
  const first: Chapter = {id:crypto.randomUUID(), title:'', text:''}
  const next: Chapter = {id:crypto.randomUUID(), title:'', text:''}
  const book: Project = {id:crypto.randomUUID(), title:'', revision:0, updatedAt:0, chapters:[first], archived:false, kind:'book'}
  recordManuscriptEdit(day, book, first, 'Blue\n\nred yellow ', 1)
  splitChapter(first, next, 6, book, day)
  book.chapters.push(next)
  const ed = createEditor(undefined, [], undefined, undefined, () => next)
  ed.dataset.project = book.id
  ed.value = next.text
  ed.addEventListener('input', ev => recordManuscriptEdit(day, book, next, ed.value, 2, ev.inputType, ev.data, 0, ed.selectionBeforeInput))
  document.body.append(ed)
  ed.focus()
  t.after(() => { ed.dispose(); ed.remove() })
  ed.setSelectionRange(0, 4)
  const dataTransfer = new DataTransfer()
  ed.dispatchEvent(Object.assign(new window.Event('dragstart', {bubbles:true, cancelable:true}), {dataTransfer}))
  ed.setSelectionRange(ed.value.length)
  ed.dispatchEvent(Object.assign(new window.Event('drop', {cancelable:true}), {dataTransfer}))
  ed.dispatchEvent(new window.Event('dragend'))
  function check(text: string) {
    assert.equal(next.text, text)
    assert.deepEqual([first.written, next.written], [1, 2])
    assert.deepEqual([first.credit?.activity, next.credit?.activity], [3, 0])
    assert.ok(Array.isArray(next.origins))
    assert.deepEqual(Object.values(next.sources ?? {}), next.origins.map(() => first.id))
  }
  check('yellow red ')
  ed.undo()
  check('red yellow ')
  ed.redo()
  check('yellow red ')
  ed.setSelectionRange(0, 6)
  const clip = transfer(ed, 'cut')
  assert.deepEqual(JSON.parse(clip.getData(internal)).sources, {0:first.id})
  const journal = writing(t)
  transfer(journal.ed, 'paste', clip)
  assert.deepEqual(journal.day.origins, [[0, 6, 'typed', day.date]])
  assert.equal(Object.hasOwn(journal.day, 'sources'), false)
})

test('a formatted paste keeps only valid chapter activity from this manuscript', t => {
  const day = blankEntry('2026-12-21'), source = crypto.randomUUID()
  const chapter: Chapter = {id:crypto.randomUUID(), title:'', text:''}
  const book: Project = {id:crypto.randomUUID(), title:'', revision:0, updatedAt:0, chapters:[chapter], archived:false, kind:'book'}
  const ed = createEditor(undefined, [], undefined, undefined, () => chapter)
  ed.dataset.project = book.id
  ed.addEventListener('input', ev => recordManuscriptEdit(day, book, chapter, ed.value, 1, ev.inputType, ev.data, 0, ed.selectionBeforeInput))
  document.body.append(ed)
  ed.focus()
  t.after(() => { ed.dispose(); ed.remove() })
  const clip = new DataTransfer()
  for (const [projectId, sources] of [
    [crypto.randomUUID(), {0:source}], [book.id, {0:'bad id'}], [book.id, {1:source}], [book.id, {0:source}],
  ] as const) {
    ed.setSelectionRange(0, ed.value.length)
    const origins = [[0, 6, 'typed', day.date]]
    const ids = {0:[crypto.randomUUID(),0]}
    clip.setData(internal, JSON.stringify({markdown:'*rain*', definitions:'', origins, ids, projectId, sources, cut:beginCut()}))
    transfer(ed, 'paste', clip)
    assert.equal(chapter.text, '*rain*')
    assert.deepEqual(chapter.origins, origins)
    assert.deepEqual(chapter.sources, projectId === book.id && '0' in sources && sources[0] === source ? {0:source} : undefined)
  }
})

test('moving an identical word forward swaps origins even if the text is unchanged', t => {
  const {ed, day} = writing(t)
  ed.value = day.text = 'rain '
  recordImport(day)
  ed.setSelectionRange(ed.value.length)
  ed.insertText('rain ')
  ed.setSelectionRange(0, 5)
  const dataTransfer = new DataTransfer()
  ed.dispatchEvent(Object.assign(new window.Event('dragstart', {bubbles:true, cancelable:true}), {dataTransfer}))
  ed.setSelectionRange(10)
  ed.dispatchEvent(Object.assign(new window.Event('drop', {cancelable:true}), {dataTransfer}))
  ed.dispatchEvent(new window.Event('dragend'))
  assert.equal(day.text, 'rain rain ')
  assert.deepEqual(day.origins, [[0, 5, 'typed', day.date], [5, 10, 'imported']])
  ed.undo()
  assert.deepEqual(day.origins, [[0, 5, 'imported'], [5, 10, 'typed', day.date]])
})

test('moving or copying imported prose cannot preserve credit for a later cut', t => {
  for (const action of ['cut', 'copy'] as const) {
    const {ed, day} = writing(t)
    const imported = '🌲 rain '.repeat(200), written = 'snow '.repeat(200)
    ed.value = day.text = imported
    recordImport(day)
    ed.setSelectionRange(imported.length)
    ed.insertText(written)
    ed.setSelectionRange(0, imported.length)
    const clip = transfer(ed, action)
    ed.setSelectionRange(ed.value.length)
    transfer(ed, 'paste', clip)
    const start = action === 'cut' ? 0 : imported.length
    ed.setSelectionRange(start, start + written.length)
    const cut = transfer(ed, 'cut')
    assert.deepEqual([dailyCount(day), badgeCount(day)], [0, 0])
    const payload = JSON.parse(cut.getData(internal))
    assert.ok(payload.cut)
    assert.equal(payload.markdown, written)
    assert.deepEqual(payload.origins, [[0, written.length, 'typed', day.date]])
    ed.undo()
    assert.equal(dailyCount(day), 200)
    ed.redo()
    assert.equal(dailyCount(day), 0)
  }
})

test('an internal drop of copied Markdown earns no writing credit', t => {
  const {ed, day} = writing(t)
  const imported = '🌲 rain', markdown = imported + ' sky'
  ed.value = day.text = 'prefix ' + imported
  recordImport(day)
  ed.setSelectionRange(ed.value.length)
  ed.insertText(' sky')
  ed.setSelectionRange('prefix '.length, ed.value.length)
  const clip = transfer(ed, 'copy')
  assert.equal(JSON.parse(clip.getData(internal)).markdown, markdown)
  assert.equal(clip.getData('text/plain'), markdown)
  assert.doesNotMatch(clip.getData('text/html'), /origins|prefix/)
  ed.setSelectionRange(0)
  ed.dispatchEvent(Object.assign(new window.Event('drop', {cancelable:true}), {dataTransfer:clip}))
  assert.equal(day.text, markdown + 'prefix ' + markdown)
  assert.equal(dailyCount(day), 1)
})

test('a copied list item keeps its marker and references without credit', t => {
  const {ed, day} = writing(t)
  const item = '31. [Snow][city] now', definitions = '[city]: https://example.org'
  ed.value = day.text = item + '\n\n' + definitions
  recordImport(day)
  ed.setSelectionRange(0, item.length)
  const clip = transfer(ed, 'copy')
  assert.deepEqual(JSON.parse(clip.getData(internal)), {
    markdown:item, definitions, list:true,
  })
  const other = writing(t), prefix = 'Before.\n\n'
  other.ed.insertText('Before.')
  transfer(other.ed, 'paste', clip)
  assert.equal(other.day.text, prefix + item + '\n\n' + definitions)
  assert.ok(other.day.origins?.some(([a,b,kind]) => kind === 'pasted' &&
    a <= prefix.length && b >= prefix.length + item.length))
  other.ed.setSelectionRange(0, prefix.length)
  transfer(other.ed, 'cut')
  assert.equal(dailyCount(other.day), 0)
})

test('pasting a cut back into a formatted import keeps it uncredited through undo and redo', t => {
  const {ed, day} = writing(t)
  ed.value = day.text = 'A *rain cloud*'
  recordImport(day)
  ed.setSelectionRange(ed.value.length)
  ed.insertText(' above')
  ed.setSelectionRange(3, 7)
  const clip = transfer(ed, 'cut')
  transfer(ed, 'paste', clip)
  assert.equal(ed.value, 'A *rain cloud* above')
  ed.undo()
  ed.redo()
  ed.setSelectionRange(ed.value.indexOf(' above'), ed.value.length)
  transfer(ed, 'cut')
  assert.equal(dailyCount(day), 0)
})

test('undo and redo restore typed words and keep pasted words out of vocabulary', t => {
  const {ed, day, distinct} = writing(t)
  ed.insertText('rain snow')
  ed.setSelectionRange(0, ed.value.length)
  transfer(ed, 'cut')
  ed.undo()
  assert.equal(dailyCount(day), 2)
  assert.equal(distinct(), 2)
  assert.deepEqual(day.origins, [[0, day.text.length, 'typed', day.date]])
  const clip = new DataTransfer()
  clip.setData('text/plain', 'hail ')
  ed.setSelectionRange(0)
  transfer(ed, 'paste', clip)
  ed.insertText('wind ')
  const ranges = day.origins
  const entered = dailyCount(day)
  assert.equal(distinct(), 3)
  for (let i = 0; i < 2; i++) {
    ed.undo()
    assert.equal(distinct(), 2)
    ed.redo()
    assert.equal(distinct(), 3)
    assert.deepEqual(day.origins, ranges)
    assert.equal(dailyCount(day), entered)
  }
})

test('Replace all, undo and redo preserve imported and typed words between matches', t => {
  const {ed, day, distinct} = writing(t)
  ed.value = day.text = 'Prague'
  recordImport(day)
  ed.setSelectionRange(0)
  ed.insertText('Mira sees ')
  ed.setSelectionRange(ed.value.length)
  ed.insertText(' with Mira.')
  const original = {text:day.text, origins:day.origins}
  const last = day.text.lastIndexOf('Mira')
  ed.applyReplacement('Dr Vera sees Prague with Dr Vera.', 7, {
    matches:[{start:0, end:4}, {start:last, end:last + 4}], replacement:'Dr Vera',
  })
  for (let i = 0; i < 2; i++) {
    assert.equal(distinct(), 2)
    assert.equal(dailyCount(day), 2)
    const at = ed.value.indexOf('Prague')
    ed.setSelectionRange(at, at + 6)
    assert.deepEqual(JSON.parse(transfer(ed, 'copy').getData(internal)), {
      markdown:'Prague', definitions:'',
    })
    ed.undo()
    assert.deepEqual({text:day.text, origins:day.origins}, original)
    assert.equal(distinct(), 3)
    ed.redo()
  }
})

test('Replace all across styles and note markers preserves the untouched word between matches', t => {
  for (const source of ['*Mary* Jane fresh **Mary** Jane', 'Mary[^a] Jane fresh Mary[^a] Jane\n\n[^a]: note']) {
    const {ed, day} = writing(t)
    ed.insertText(source)
    const view = searchText(source), matches = findMatches(view, 'Mary Jane')
    for (const replacement of ['Dr', 'Mary']) {
      const {text, caret} = replacementEdit(source, view.text, matches, replacement)
      ed.applyReplacement(text, caret, {matches, replacement})
      assert.equal(dailyCount(day), 1)
      assert.deepEqual(vocabularyWords(day), ['fresh'])
      ed.undo()
      assert.equal(ed.value, source)
      assert.equal(dailyCount(day), 5)
    }
  }
})

test('shortening a word in Find cannot add its prefix to typed vocabulary', t => {
  const {ed, distinct} = writing(t)
  ed.insertText('Snowfall')
  ed.applyReplacement('Snow', 4, {matches:[{start:0, end:8}], replacement:'Snow'})
  assert.equal(distinct(), 0)
  ed.undo()
  assert.equal(distinct(), 1)
})

test('undoing a paste of identical text restores the replaced words’ authorship', t => {
  const {ed, day, distinct} = writing(t)
  ed.insertText('rain snow')
  ed.setSelectionRange(0, 4)
  const clip = new DataTransfer()
  clip.setData('text/plain', 'rain')
  transfer(ed, 'paste', clip)
  assert.equal(distinct(), 1)
  ed.undo()
  assert.equal(day.text, 'rain snow')
  assert.equal(distinct(), 2)
  ed.redo()
  assert.equal(distinct(), 1)
})

test('expanding a shortcut reference preserves the authorship of its label', t => {
  for (const [at, insert, bold, label, expected] of [
    [5, '!', false, 'rain! snow', 1],
    [6, 'wind ', true, 'rain **wind** snow', 2],
  ] as const) {
    const {ed, day, distinct} = writing(t)
    ed.value = day.text = '[rain snow]\n\n[rain snow]: https://example.org'
    recordImport(day)
    ed.setSelectionRange(at)
    if (bold) ed.dispatchEvent(new InputEvent('beforeinput', {inputType:'formatBold', cancelable:true}))
    ed.dispatchEvent(new InputEvent('beforeinput', {inputType:'insertText', data:insert, cancelable:true}))
    assert.ok(day.text.startsWith('[' + label + '][rain snow]'))
    assert.equal(distinct(), expected - 1)
    ed.setSelectionRange(ed.value.length)
    ed.insertText('\n\nsky sky sky')
    assert.equal(distinct(), expected)
  }
})

test('automatic dictation spacing keeps the typed words inside a shortcut reference', t => {
  const {ed, day, distinct} = writing(t)
  ed.insertText('[rain snow]\n\n[rain snow]: https://example.org')
  ed.insertSpeech('wind', 1, 1)
  assert.ok(day.text.startsWith('[wind rain snow][rain snow]'))
  assert.equal(dailyCount(day), 3)
  assert.equal(distinct(), 2)
})

test('a formatted cut restores the space before the next word without earning the words again', t => {
  const {ed, day} = writing(t)
  const source = 'A *bright* sky hangs'
  ed.insertText(source)
  ed.setSelectionRange(0, source.indexOf('hangs'))
  const clip = transfer(ed, 'cut')
  assert.equal(ed.value, 'hangs')
  assert.equal(clip.getData('text/plain'), 'A bright sky ')
  assert.match(clip.getData('text/html'), /<em>bright<\/em>/)
  const types = [internal, 'text/html', 'text/plain']
  const received = new DataTransfer()
  for (const type of types) received.setData(type, clip.getData(type))
  transfer(ed, 'paste', received)
  assert.equal(day.text, source)
  assert.equal(dailyCount(day), 4)
  assert.equal(badgeCount(day), 4)
  assert.deepEqual([...clip.types].sort(), types)
  ed.setSelectionRange(ed.value.length)
  ed.insertText(' ')
  transfer(ed, 'paste', clip)
  assert.equal(ed.value, source + ' ' + source.slice(0, source.indexOf('hangs')))
  assert.equal(dailyCount(day), 4)
})

test('an internal move keeps blank lines, tabs and definitions in place', t => {
  const {ed, day} = writing(t)
  for (const source of [
    '\n\nThe  **city**[^map].  \n\n[^map]: Prague. See [city].\n[city]: https://example.org\n\n\tA line.\n\n',
    '  Before  *old*   __words__ \t \n\n',
    ' \t\n\n ',
  ]) {
    ed.value = source
    day.text = source
    recordImport(day)
    ed.setSelectionRange(0, source.length)
    const clip = transfer(ed, 'cut')
    assert.equal(ed.value, '')
    transfer(ed, 'paste', clip)
    assert.equal(ed.value, source)
    assert.deepEqual(day.origins, [[0, source.length, 'imported']])
    assert.equal(dailyCount(day), 0)
    const other = writing(t)
    transfer(other.ed, 'paste', clip)
    assert.equal(other.ed.value, source)
    assert.equal(dailyCount(other.day), 0)
    ed.focus()
  }
})

test('putting back a partial cut reuses the original nesting of its delimiters', t => {
  const {ed, day} = writing(t)
  for (const source of ['A *one two* here', 'A **one\ntwo** here', 'A [*one*](https://example.org) here']) {
    ed.value = source
    day.text = source
    recordImport(day)
    const at = source.indexOf('one')
    ed.setSelectionRange(at, at + 3)
    const clip = transfer(ed, 'cut')
    const removed = ed.value
    transfer(ed, 'paste', clip)
    assert.equal(ed.value, source)
    assert.deepEqual(day.origins, [[0, source.length, 'imported']])
    ed.undo()
    assert.equal(ed.value, removed)
    ed.redo()
    assert.equal(ed.value, source)
  }
})

function copyFromView(html: string, selector?: string, drag = false, offset?: number) {
  const view = document.createElement('article')
  view.className = 'prose'
  view.innerHTML = html
  document.body.append(view)
  const content = selector ? view.querySelector(selector) : view
  assert.ok(content)
  const range = document.createRange()
  range.selectNodeContents(content)
  if (offset !== undefined && content.firstChild) range.setStart(content.firstChild, offset)
  const selection = document.getSelection()
  assert.ok(selection)
  selection.removeAllRanges()
  selection.addRange(range)
  const clipboardData = new DataTransfer()
  view.dispatchEvent(drag ? Object.assign(new window.Event('dragstart', {bubbles:true, cancelable:true}), {dataTransfer:clipboardData})
    : new ClipboardEvent('copy', {clipboardData, bubbles:true, cancelable:true}))
  view.remove()
  return clipboardData
}

test('Reading view copies preserve a literal list number and a definition-like phrase', t => {
  for (const [prefix, fragment, destination, expected] of [
    ['I skimmed chapter ', '3. Then we left.', 'Read chapter ', 'Read chapter 3\\. Then we left.'],
    ['She whispered ', '[aside]: /run.', 'He said ', 'He said [aside]\\: /run.'],
  ] as const) {
    const {ed, day} = writing(t)
    ed.insertText(destination)
    const data = copyFromView(markdown(prefix + fragment), 'p', false, prefix.length)
    assert.equal(data.getData('text/plain'), fragment)
    ed.focus()
    ed.setSelectionRange(destination.length)
    transfer(ed, 'paste', data)
    assert.equal(ed.value, expected)
    assert.deepEqual(words(ed.value), words(destination + fragment))
    assert.equal(dailyCount(day), 2)
  }
})

test('Reading view copies of identical typed and imported paragraphs both earn nothing', t => {
  const {ed, day} = writing(t)
  const paragraph = 'rain '.repeat(200).trim()
  day.text = paragraph
  recordImport(day)
  recordEdit(day, paragraph + '\n\n' + paragraph, 1)
  ed.value = day.text
  const html = markdown(day.text)
  const imported = copyFromView(html, 'p:first-child')
  const typed = copyFromView(html, 'p:last-child')
  assert.equal(imported.getData(internal), typed.getData(internal))
  assert.equal(JSON.parse(typed.getData(internal)).origins, undefined)
  ed.focus()
  ed.setSelectionRange(ed.value.length)
  ed.insertText('\n\n')
  transfer(ed, 'paste', imported)
  transfer(ed, 'paste', typed)
  ed.setSelectionRange(paragraph.length + 2, 2 * paragraph.length + 2)
  transfer(ed, 'cut')
  assert.equal(dailyCount(day), 0)
  assert.equal(badgeCount(day), 0)
})

test('dragging from the read-only manuscript reader is a copy', t => {
  const {ed, day} = writing(t)
  const first = crypto.randomUUID()
  const chapters: Chapter[] = [
    {id:first, title:'Morning', text:'Rain', origins:[[0, 4, 'imported']]},
    {id:crypto.randomUUID(), title:'Night', text:'Rain', origins:[[0, 4, 'typed', day.date]], sources:{0:first}},
  ]
  const display = chapters.map(c => '## ' + c.title + '\n\n' + c.text)
  for (const only of [undefined, 1]) {
    const html = readingPage('Weather', display, only).body
    const clip = copyFromView(html, 'p:last-child', true)
    assert.equal(JSON.parse(clip.getData(internal)).origins, undefined)
    ed.focus()
    ed.setSelectionRange(0, ed.value.length)
    transfer(ed, 'paste', clip)
    assert.equal(day.text, 'Rain')
    assert.equal(dailyCount(day), 0)
    assert.equal(Object.hasOwn(day, 'sources'), false)
  }
})

test('formatted selections in Reading view stay uncredited, while external HTML earns credit', t => {
  const {ed, day} = writing(t)
  const clipboardData = copyFromView('<p>A <em>bright</em> sky </p>', 'p')
  ed.focus()
  ed.setSelectionRange(0)
  transfer(ed, 'paste', clipboardData)
  assert.equal(ed.value, 'A *bright* sky ')
  assert.equal(dailyCount(day), 0)
  const external = new DataTransfer()
  for (const type of ['text/plain', 'text/html']) external.setData(type, clipboardData.getData(type))
  transfer(ed, 'paste', external)
  assert.equal(ed.value, 'A *bright* sky A *bright* sky ')
  assert.equal(dailyCount(day), 3)
})

test('copying inline numbers over themselves keeps the sentence and its credit', t => {
  for (const fragment of ['3. Then', '3) Then', '3. Then\n4. Later']) {
    const {ed, day} = writing(t)
    const source = 'It was ' + fragment + ' we left.'
    ed.insertText(source)
    const at = source.indexOf(fragment)
    ed.setSelectionRange(at, at + fragment.length)
    const clip = transfer(ed, 'copy')
    transfer(ed, 'paste', clip)
    assert.equal(ed.value, source)
    assert.equal(ed.querySelectorAll('.bullet').length, 0)
    assert.equal(dailyCount(day), countWords(source))
    assert.equal(badgeCount(day), countWords(source))
    assert.equal(clip.getData('text/plain'), fragment)
    assert.doesNotMatch(clip.getData('text/html'), /<ol/)
  }
})

test('an external number pasted into prose counts as a word, including after a replacement', t => {
  for (const fragment of ['3.', '3. Then', '2) *Summer*', '3. Then\nWe left.']) {
    const {ed, day} = writing(t)
    const prefix = 'Read chapter '
    ed.insertText(prefix + 'two')
    ed.setSelectionRange(prefix.length, ed.value.length)
    const clip = new DataTransfer()
    clip.setData('text/plain', fragment)
    transfer(ed, 'paste', clip)
    assert.equal(ed.value, prefix + fragment)
    assert.equal(dailyCount(day), countWords(prefix + fragment))
    assert.equal(badgeCount(day), countWords(prefix + fragment))
  }
})

test('a rich paragraph starting with a number retains its inline emphasis and credit', t => {
  const {ed, day} = writing(t)
  ed.insertText('It was ')
  const clip = new DataTransfer()
  clip.setData('text/plain', '3. Then')
  clip.setData('text/html', '<p>3. <em>Then</em></p>')
  transfer(ed, 'paste', clip)
  assert.equal(ed.value, 'It was 3. *Then*')
  assert.equal(dailyCount(day), 4)
})

test('a lone plain marker stays prose at a paragraph boundary, a rich list keeps its marker', t => {
  for (const prefix of ['', 'Before.\n\n', 'Before.\n']) {
    const {ed, day} = writing(t)
    ed.insertText(prefix)
    const before = dailyCount(day), clip = new DataTransfer()
    clip.setData('text/plain', '1. Then')
    transfer(ed, 'paste', clip)
    assert.equal(ed.querySelectorAll('.bullet').length, 0)
    assert.match(markdown(ed.value), /1\. Then/)
    assert.equal(dailyCount(day) - before, 2)
  }
  const {ed, day} = writing(t)
  ed.insertText('Before.')
  const clip = new DataTransfer()
  clip.setData('text/plain', '3. Rain')
  clip.setData('text/html', '<ol start="3"><li>Rain</li></ol>')
  transfer(ed, 'paste', clip)
  assert.equal(ed.value, 'Before.\n\n3. Rain')
  assert.equal(dailyCount(day), 2)
})

test('single markers stay literal inside quotes, existing items and later pasted paragraphs', t => {
  for (const [prefix, fragment, expected] of [
    ['> ', '3. Then', '> 3\\. Then'],
    ['- ', '3. Then', '- 3\\. Then'],
    ['1. ', '3.', '1. 3\\.'],
    ['', 'Then\n1. Later.', 'Then\n1\\. Later.'],
    ['', 'Then\n\n3. Later.', 'Then\n\n3\\. Later.'],
    ['', 'Then\n\n3. Rain\n4. Snow', 'Then\n\n3. Rain\n4. Snow'],
  ] as const) {
    const {ed, day} = writing(t)
    ed.insertText(prefix)
    const clip = new DataTransfer()
    clip.setData('text/plain', fragment)
    transfer(ed, 'paste', clip)
    assert.equal(ed.value, expected)
    assert.equal(dailyCount(day), countWords(expected))
  }
})

test('a pasted number adjoining existing digits counts as prose', t => {
  const {ed, day} = writing(t)
  ed.insertText('14')
  ed.setSelectionRange(0)
  const clip = new DataTransfer()
  clip.setData('text/plain', '3.')
  transfer(ed, 'paste', clip)
  assert.equal(ed.value, '3.14')
  assert.equal(dailyCount(day), 2)
})

test('a numbered paste after prose earns credit only for its words', t => {
  for (const text of ['Rain\nSnow', '\t3. Rain\n\t4. Snow', '\u00a03. Rain\n\u00a04. Snow', '\u00a0\n\u202f3. Rain\n\u202f4. Snow']) {
    const {ed, day} = writing(t)
    ed.insertText('We packed.')
    ed.dispatchEvent(new InputEvent('beforeinput', {inputType:'insertParagraph', cancelable:true}))
    const before = dailyCount(day)
    const clip = new DataTransfer()
    clip.setData('text/plain', text)
    clip.setData('text/html', '<ol start="3"><li><em>Rain</em></li><li>Snow</li></ol>')
    transfer(ed, 'paste', clip)
    assert.equal(dailyCount(day) - before, 2)
    assert.equal(badgeCount(day), 4)
    assert.equal(ed.value, 'We packed.\n\n3. *Rain*\n\n4. Snow')
    assert.deepEqual(Array.from(ed.querySelectorAll('.bullet'), el => el.textContent), ['3. ', '4. '])
    ed.undo()
    assert.equal(ed.value, 'We packed.\n')
  }
})

test('plain Markdown lists start a new block beside prose, while dates stay prose', t => {
  for (const [prefix, source, expected, words] of [
    ['Before.', '3. Rain\n4. Snow', 'Before.\n\n3. Rain\n4. Snow', 2],
    ['Before.\n\n', '3. Rain\n4. Snow', 'Before.\n\n3. Rain\n4. Snow', 2],
    ['Before.\n\n    ', '3. Rain\n4. Snow', 'Before.\n\n    \n3. Rain\n4. Snow', 2],
    ['Before.\n', '1945. Rain', 'Before.\n1945. Rain', 2],
  ] as const) {
    const {ed, day} = writing(t)
    ed.insertText(prefix)
    const before = dailyCount(day)
    const clip = new DataTransfer()
    clip.setData('text/plain', source)
    transfer(ed, 'paste', clip)
    assert.equal(ed.value, expected)
    assert.equal(dailyCount(day) - before, words)
  }
})

test('rich paste keeps list numbers outside the prose when they pass 999', t => {
  const {ed, day} = writing(t)
  const clip = new DataTransfer()
  clip.setData('text/html', '<ol start="999"><li>Rain</li><li><em>Snow</em></li></ol>')
  clip.setData('text/plain', '999. Rain\n1000. Snow')
  transfer(ed, 'paste', clip)
  assert.equal(dailyCount(day), 2)
  assert.equal(ed.value, '999. Rain\n\n- *Snow*')
})

for (const [name, source, expected] of [
  ['mixed markers and emphasis', '003. *First*\n7. Last', '003. *First*\n\n7. Last'],
  ['literal bullets and links', '003. *Rain* • [Snow](https://example.org)\n7. Sun',
    '003. *Rain* • [Snow](https://example.org)\n\n7. Sun'],
  ['links', '1) [Map](https://example.org)', '1) [Map](https://example.org)'],
  ['numbers inside the items', '1. 1\\. Part\n03. 1945. Left', '1. 1\\. Part\n\n03. 1945. Left'],
] as const) {
  test('copying a list from Reading view keeps ' + name, t => {
    const {ed, day} = writing(t)
    const selectors = source.includes('\n') ? [undefined, 'ol'] : [undefined, 'ol', 'li']
    for (const selector of selectors) {
      const clip = copyFromView(markdown(source), selector)
      ed.focus()
      ed.setSelectionRange(0, ed.value.length)
      transfer(ed, 'paste', clip)
      assert.equal(ed.value.trim(), expected)
      assert.equal(countWords(ed.value), countWords(source))
      assert.equal(dailyCount(day), 0)
    }
  })
}

test('rich paste distinguishes literal bullets from labels at list item boundaries', t => {
  for (const bullet of ['•', '●', '◦']) {
    const {ed, day} = writing(t)
    const clip = new DataTransfer()
    const line = 'Rain ' + bullet + ' Snow'
    clip.setData('text/plain', '\t003. ' + line + '\n\t7. Sun')
    clip.setData('text/html', markdown('003. *Rain* ' + bullet + ' [Snow](https://example.org)\n7. Sun'))
    transfer(ed, 'paste', clip)
    assert.equal(ed.value, '003. *Rain* ' + bullet + ' [Snow](https://example.org)\n\n7. Sun')
    assert.equal(dailyCount(day), 3)
    ed.setSelectionRange(0, ed.value.length)
    clip.setData('text/html', '<ul><li><em>Rain</em> ' + bullet + ' Snow</li><li>Sun</li></ul>')
    clip.setData('text/plain', bullet + ' ' + line + '\n' + bullet + ' Sun')
    transfer(ed, 'paste', clip)
    assert.equal(ed.value, '- *Rain* ' + bullet + ' Snow\n\n- Sun')
    ed.setSelectionRange(0, ed.value.length)
    clip.setData('text/html', '<ul><li><em>Rain</em> Snow</li><li>Sun</li></ul>')
    clip.setData('text/plain', line + '\nSun')
    transfer(ed, 'paste', clip)
    assert.equal(ed.value, line + '\nSun')
  }
})

test('rich paste accepts only matching list labels and safe link destinations', t => {
  const {ed, day} = writing(t)
  const clip = new DataTransfer()
  clip.setData('text/html', '<ol start="3"><li><a href="https://example.org">Map</a></li>' +
    '<li value="8"><a href="javascript:alert(1)"><em>Road</em></a></li></ol>')
  clip.setData('text/plain', 'Map\n8. Road')
  transfer(ed, 'paste', clip)
  assert.equal(ed.value, '3. [Map](https://example.org)\n\n8. *Road*')
  assert.equal(dailyCount(day), 2)
  for (const [text, expected] of [
    ['Map\n7. Road', 'Map\n7. Road'], ['8. Map\nRoad', '8\\. Map\nRoad'], ['Map\n8. River', 'Map\n8. River'],
  ] as const) {
    ed.setSelectionRange(0, ed.value.length)
    clip.setData('text/plain', text)
    transfer(ed, 'paste', clip)
    assert.equal(ed.value, expected)
    assert.equal(ed.querySelectorAll('.bullet,.link').length, 0)
  }
})

test('the startup probe allows WebKit without the asynchronous clipboard API', async () => {
  const source = await readFile(new URL('../desktop/SelfTest.ts', import.meta.url), 'utf8')
  assert.doesNotMatch(source, /navigator\.clipboard/)
})

test('Copy summary and the selected manual fallback both copy uncredited text', async t => {
  const {shareProfile, summary} = await import('../src/share.ts')
  const {badgeStats} = await import('../src/badges.ts')
  const stats = badgeStats([], [], '2026-12-21')
  const expected = summary(stats, {totals:true, heatmap:true, badges:true})
  shareProfile(stats)
  const button = document.querySelector<HTMLButtonElement>('[data-format=copy]')
  const message = document.querySelector('.profile [role=status]')
  const field = document.querySelector<HTMLTextAreaElement>('.profile textarea')
  assert.ok(button && field && message)
  for (const manual of [false, true]) {
    const clipboardData = new DataTransfer()
    const copy = () => field.dispatchEvent(new ClipboardEvent('copy', {clipboardData, bubbles:true, cancelable:true}))
    document.execCommand = action => action === 'copy' && !manual && !copy()
    button.click()
    assert.equal(field.hidden, !manual)
    if (manual) {
      assert.equal(message.textContent, 'Copy the selected summary below.')
      assert.ok(document.activeElement === field)
      assert.equal(field.value.slice(field.selectionStart, field.selectionEnd), expected)
      copy()
    } else assert.equal(message.textContent, 'Summary copied.')
    assert.equal(clipboardData.getData('text/plain'), expected)
    assert.deepEqual(JSON.parse(clipboardData.getData(internal)), {markdown:expected, definitions:''})
    const {ed, day} = writing(t)
    transfer(ed, 'paste', clipboardData)
    assert.equal(ed.value, expected)
    assert.equal(dailyCount(day), 0)
  }
})

for (const [text, html] of [
  ['Ada\tRome\nSam\tOslo', '<table><tr><td><b>Ada</b></td><td>Rome</td></tr><tr><td>Sam</td><td>Oslo</td></tr></table>'],
  ['Ada Rome', '<strong>Ada</strong>Rome'],
  ['Ada\tRome', '<b style="white-space:pre-wrap">Ada\tRome</b>'],
  ['Ada  Rome', '<b>Ada Rome</b>'],
  ['Ada\nRome', '<p><b>Ada</b></p><p>Rome</p>'],
  ['First\n\nSecond', '<b style="white-space:pre-wrap">First\n\nSecond</b>'],
  ['One two\nThree four', '<em>One two Three four</em>'],
  ['First middle last', '<b>First</b> last'],
] as const) test('rich paste must preserve the boundaries in ' + JSON.stringify(text), t => {
  const {ed, day} = writing(t)
  ed.insertText('Before.\n\nAfter.')
  const previous = day.live
  ed.setSelectionRange(9)
  const clip = new DataTransfer()
  clip.setData('text/plain', text + '\n\n')
  clip.setData('text/html', html)
  transfer(ed, 'paste', clip)
  assert.equal(ed.value, 'Before.\n\n' + text + '\n\nAfter.')
  assert.equal(dailyCount(day), 2 + countWords(text))
  assert.deepEqual(vocabularyWords(day), ['Before', 'After'])
  assert.ok(previous)
  for (const [id, offsets] of Object.entries(previous)) assert.deepEqual(day.live?.[id], offsets)
  ed.undo()
  assert.equal(day.text, 'Before.\n\nAfter.')
})

test('a Google Docs paste keeps its headings and italics across paragraphs, and undoes in one step', t => {
  const {ed} = writing(t)
  ed.insertText('Before.[^1]\n\n')
  const clip = new DataTransfer(), before = ed.value
  // Its plain text has one line break between paragraphs, its HTML has two blocks.
  clip.setData('text/plain', 'Night one\nIt really rained.\nIt stopped.')
  clip.setData('text/html', '<meta charset="utf-8"><b style="font-weight:normal" id="docs-internal-guid-1"><h2><span style="font-weight:400">Night one</span></h2>' +
    '<p><span>It </span><span style="font-style:italic">really</span><span> rained.</span></p><p><span>It stopped.</span></p></b>')
  transfer(ed, 'paste', clip)
  assert.equal(ed.value, before + '## Night one\n\nIt *really* rained.\n\nIt stopped.')
  ed.undo()
  assert.equal(ed.value, before)
  // In the middle of a line the heading still gets a line of its own.
  ed.setSelectionRange(3)
  transfer(ed, 'paste', clip)
  assert.equal(ed.value, 'Bef\n\n## Night one\n\nIt *really* rained.\n\nIt stopped.ore.[^1]\n\n')
})
