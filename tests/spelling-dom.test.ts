import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import './dom.mjs'
import { chapterCopy, createEditor, sourceRange } from '../src/editor.ts'
import { clearMatch, paintMatch } from '../src/highlight.ts'
import { blankEntry, dailyCount, recordEdit } from '../src/journal.ts'

// Just the CSS highlights, which Happy DOM doesn't have.
class Marks extends Set<AbstractRange> { priority = 0 }
// Happy DOM doesn't have this one either.
class Fixed {
  startContainer: Node
  startOffset: number
  endContainer: Node
  endOffset: number
  constructor(range: StaticRangeInit) {
    this.startContainer = range.startContainer
    this.startOffset = range.startOffset
    this.endContainer = range.endContainer
    this.endOffset = range.endOffset
  }
  toString() {
    const range = document.createRange()
    range.setStart(this.startContainer, this.startOffset)
    range.setEnd(this.endContainer, this.endOffset)
    return String(range)
  }
}
const highlights = new Map<string, Marks>()
Object.assign(globalThis, {
  Highlight: class extends Marks { constructor(...ranges: AbstractRange[]) { super(ranges) } },
  StaticRange: Fixed, CSS: {highlights}, innerHeight: 800,
  requestAnimationFrame: (run: () => void) => setTimeout(run, 0),
  cancelAnimationFrame: (id: number) => clearTimeout(id),
  CustomEvent: window.CustomEvent,
  ResizeObserver: class { observe() {} disconnect() {} },
})
// Happy DOM has no layout, so every line lies at the top of the window.
let height = 20
Element.prototype.getBoundingClientRect = () => new window.DOMRect(0, 0, 100, height)
const {pieces, setupSpelling, visibleWords} = await import('../src/spelling.ts')

const words = () => [...highlights.get('spelling') ?? []].map(String).sort()
const wait = (ms = 160) => new Promise(resolve => setTimeout(resolve, ms))

// Stands in for the Mac app, with a dictionary that lacks these words.
function setup(t: TestContext, text: string, host?: (message: Record<string, unknown>) => Promise<unknown>) {
  const bad = new Set(['wierd', 'hosue', 'wrogn'])
  const asked: string[] = [], menus: unknown[] = []
  const main = document.createElement('main'), editor = createEditor()
  document.body.replaceChildren(main)
  main.append(editor)
  editor.value = text
  let unsupported = false
  const spelling = setupSpelling(main, host ?? (async message => {
    if (message.action !== 'spelling') return menus.push(message)
    return (message.texts as string[]).map(text => {
      asked.push(text)
      return [...text.matchAll(/\p{L}+/gu)].flatMap(m => bad.has(m[0]) ? [m.index, m[0].length] : [])
    })
  }), (range, word) => {
    const at = sourceRange(range)
    if (at) editor.correct(at.start, at.end, word)
  }, () => { unsupported = true })
  t.after(() => { spelling.show(false); editor.dispose() })
  const type = (data: string) => {
    // The browser puts plain letters into the text node itself.
    for (const char of data) {
      const caret = document.getSelection(), node = caret?.focusNode, offset = caret?.focusOffset ?? 0
      editor.dispatchEvent(new InputEvent('beforeinput', {inputType:'insertText', data:char, bubbles:true, cancelable:true}))
      if (!(node instanceof Text)) throw Error('No text to type in')
      node.data = node.data.slice(0, offset) + char + node.data.slice(offset)
      caret?.collapse(node, offset + 1)
      editor.dispatchEvent(new InputEvent('input', {inputType:'insertText', data:char, bubbles:true}))
      document.dispatchEvent(new window.Event('selectionchange') as unknown as Event)
    }
  }
  return {bad, asked, menus, main, editor, spelling, type, unsupported: () => unsupported}
}

test('text already on the page is marked without the caret, the focus or an edit', async t => {
  const {main, editor, spelling, asked, menus} = setup(t, 'A **wierd** night.\n\nThe hosue was wi*er*d.')
  main.append(chapterCopy('The next chapter is wrogn.').el)
  await wait(30)
  assert.deepEqual(asked, [], 'no work while the setting is off')
  const selection = document.getSelection(), at = [selection?.anchorNode, selection?.anchorOffset]
  spelling.show(true)
  await wait()
  assert.deepEqual(words(), ['hosue', 'wierd', 'wierd', 'wrogn'])
  assert.ok(document.activeElement !== editor)
  assert.deepEqual([selection?.anchorNode, selection?.anchorOffset], at)
  assert.equal(editor.value, 'A **wierd** night.\n\nThe hosue was wi*er*d.')
  // Changing the page brings new lines, and coming back the old ones.
  editor.value = 'Another wrogn page.'
  await wait()
  assert.deepEqual(words(), ['wrogn', 'wrogn'])
  spelling.show(false)
  assert.deepEqual(words(), [])
  assert.equal(highlights.has('spelling'), false)
  const before = asked.length
  editor.value = 'More wierd text.'
  await wait()
  assert.equal(asked.length, before)
  assert.deepEqual(menus, [])
  spelling.show(true)
  await wait()
  assert.deepEqual(words(), ['wierd', 'wrogn'])
})

test('WebKit only paints the marks at priority 0 or more, under the match of a search', async t => {
  const {editor, spelling} = setup(t, 'wierd')
  spelling.show(true)
  await wait()
  const range = document.createRange()
  range.selectNodeContents(editor)
  t.after(paintMatch(range))
  const mark = highlights.get('spelling')?.priority ?? -1
  assert.ok(mark >= 0)
  assert.ok((highlights.get('match')?.priority ?? 0) > mark)
})

test('a word is marked once it is finished, and a corrected one loses its mark at once', async t => {
  const {editor, spelling, type} = setup(t, 'A wierd night.\n\nEnd ')
  spelling.show(true)
  await wait()
  editor.focus()
  editor.setSelectionRange(editor.value.length)
  type('wrogn')
  await wait()
  assert.deepEqual(words(), ['wierd'])
  type(' ')
  await wait()
  assert.deepEqual(words(), ['wierd', 'wrogn'])
  // Typing in front of a word doesn't hide its mark.
  editor.setSelectionRange(editor.value.indexOf('wierd'))
  type('very ')
  await wait()
  assert.deepEqual(words(), ['wierd', 'wrogn'])
  editor.undo()
  await wait()
  assert.ok(words().includes('wierd'))
  const at = editor.value.indexOf('wierd')
  editor.correct(at, at + 5, 'weird')
  await wait(5)
  assert.ok(!words().includes('wierd'))
  editor.undo()
  await wait()
  assert.ok(words().includes('wierd'))
})

test('a misspelled word keeps its mark while the writer types after it', async t => {
  const text = '‘Come to the hosue,’ she said. \'hosue\' hosue!’ hosue-- hosue--and hosue’s hosues’ hosue... then'
  const flagged = /hosue(’s|s)?/g
  let answer = true
  const {editor, spelling, type} = setup(t, text, async message => answer ?
    (message.texts as string[]).map(text => [...text.matchAll(flagged)].flatMap(m => [m.index, m[0].length])) : new Promise(() => {}))
  spelling.show(true)
  await wait()
  const before = words()
  assert.equal(before.length, 8)
  answer = false
  editor.focus()
  editor.setSelectionRange(editor.value.length)
  for (const char of ' and so') {
    type(char)
    await wait(5)
    assert.deepEqual(words(), before)
  }
})

test('only the marks in a line being composed in have to be followed, which makes WebKit slower', async t => {
  const {editor, spelling} = setup(t, 'A wierd night\n\nThe hosue')
  const live = () => [...highlights.get('spelling') ?? []].filter(mark => !(mark instanceof Fixed)).map(String)
  spelling.show(true)
  await wait()
  assert.deepEqual(words(), ['hosue', 'wierd'])
  assert.deepEqual(live(), [])
  editor.focus()
  editor.setSelectionRange(2)
  editor.dispatchEvent(new window.Event('compositionstart', {bubbles:true}) as unknown as Event)
  assert.deepEqual(live(), ['wierd'])
  await wait()
  assert.deepEqual(words(), ['hosue', 'wierd'])
  editor.dispatchEvent(new window.Event('compositionend', {bubbles:true}) as unknown as Event)
  await wait()
  assert.deepEqual(words(), ['hosue', 'wierd'])
  assert.deepEqual(live(), [])
})

test('a word before a double hyphen is finished', async t => {
  const {editor, spelling, type} = setup(t, 'End ')
  spelling.show(true)
  editor.focus()
  editor.setSelectionRange(editor.value.length)
  type('hosue-')
  await wait()
  assert.deepEqual(words(), [])
  type('-a')
  await wait()
  assert.deepEqual(words(), ['hosue'])
})

test('a dialog takes the marks and the match of a search off the page, and they come back after it', async t => {
  const {asked, editor, spelling} = setup(t, 'wierd')
  const dialog = document.createElement('dialog')
  Object.assign(dialog, {matches: () => dialog.open}) // Happy DOM doesn’t know :modal.
  document.body.append(dialog)
  spelling.show(true)
  await wait()
  const range = document.createRange()
  range.selectNodeContents(editor)
  t.after(paintMatch(range))
  const [mark] = highlights.get('spelling') ?? [], [match] = highlights.get('match') ?? []
  assert.ok(mark && match)
  dialog.showModal()
  await wait(0)
  assert.equal(highlights.size, 0)
  // Nothing may be drawn behind the dialog, whatever happens meanwhile.
  window.dispatchEvent(new window.Event('focus') as unknown as Event)
  editor.value = 'wierd hosue'
  await wait()
  assert.equal(highlights.size, 0)
  assert.deepEqual(asked, ['wierd'])
  editor.value = 'wierd'
  dialog.close()
  await wait()
  // WebKit only paints ranges it hasn't seen behind the dialog.
  assert.deepEqual(words(), ['wierd'])
  assert.ok(!highlights.get('spelling')?.has(mark))
  assert.equal(highlights.get('match')?.size, 1)
  assert.ok(!highlights.get('match')?.has(match))
  dialog.showModal()
  await wait(0)
  spelling.show(false)
  dialog.close()
  await wait()
  assert.equal(highlights.has('spelling'), false)
})

test('the page has one match, which leaves the screen when it is cleared', async t => {
  const {editor} = setup(t, 'One fox.\n\nTwo foxes.')
  t.after(clearMatch)
  const paint = (line: number) => {
    const range = document.createRange()
    range.selectNodeContents(editor.children[line]!)
    return {clear:paintMatch(range), match:highlights.get('match')}
  }
  const first = paint(0)
  assert.deepEqual([...first.match ?? []].map(String), ['One fox.'])
  const second = paint(2)
  // WebKit draws the line again for a range taken out of a highlight, but
  // not for a highlight taken off the page.
  assert.equal(first.match?.size, 0)
  first.clear()
  assert.deepEqual([...highlights.get('match') ?? []].map(String), ['Two foxes.'])
  second.clear()
  assert.equal(second.match?.size, 0)
  assert.equal(highlights.has('match'), false)
  const third = paint(0)
  clearMatch()
  assert.equal(third.match?.size, 0)
  assert.equal(highlights.has('match'), false)
  // Nothing puts it back later.
  const dialog = document.createElement('dialog')
  Object.assign(dialog, {matches: () => dialog.open})
  document.body.append(dialog)
  dialog.showModal()
  await wait(0)
  dialog.close()
  await wait(0)
  assert.equal(highlights.has('match'), false)
})

test('the layout for printing is not checked', async t => {
  const {asked, spelling} = setup(t, 'wierd')
  height = 0
  t.after(() => { height = 20 })
  spelling.show(true)
  await wait()
  assert.deepEqual([asked, words()], [[], []])
})

test('a correction from the menu is one undo step and keeps the words of the day', async t => {
  const {editor, spelling, menus} = setup(t, 'The wierd house. A wierd night.')
  const entry = blankEntry('2026-12-24')
  recordEdit(entry, editor.value, 1)
  editor.addEventListener('input', ev => {
    recordEdit(entry, editor.value, 2, 1, ev instanceof InputEvent ? ev.inputType : '', null, editor.selectionBeforeInput)
  })
  assert.equal(dailyCount(entry), 6)
  spelling.show(true)
  await wait()
  // Where the first word lies.
  const ranges = Object.getPrototypeOf(document.createRange()) as Range, rects = ranges.getClientRects
  ranges.getClientRects = function() {
    return (this.startOffset === 4 ? [{left:10, right:50, top:10, bottom:30}] : []) as unknown as DOMRectList
  }
  t.after(() => { ranges.getClientRects = rects })
  const rightClick = (on: Element, x = 20) => {
    on.dispatchEvent(new window.MouseEvent('contextmenu', {clientX:x, clientY:20, bubbles:true}) as unknown as Event)
    return menus.at(-1)
  }
  const none = {action:'misspelling', text:'', at:0, length:0}
  // The word lies behind something else, and the writer can't see it.
  assert.deepEqual(rightClick(document.body), none)
  window.dispatchEvent(new CustomEvent('wordhoard-native', {detail:{kind:'correct', word:'weird'}}))
  assert.equal(editor.value, 'The wierd house. A wierd night.')
  const line = editor.querySelector('.ln')
  assert.ok(line)
  assert.deepEqual(rightClick(line), {action:'misspelling', text:'The wierd house. A wierd night.', at:4, length:5})
  window.dispatchEvent(new CustomEvent('wordhoard-native', {detail:{kind:'correct', word:'weird'}}))
  assert.equal(editor.value, 'The weird house. A wierd night.')
  assert.equal(dailyCount(entry), 6)
  await wait()
  assert.deepEqual(words(), ['wierd'])
  editor.undo()
  assert.equal(editor.value, 'The wierd house. A wierd night.')
  assert.equal(dailyCount(entry), 6)
  assert.deepEqual(rightClick(editor.querySelector('.ln') ?? editor, 500), none)
})

test('a learned word loses its marks everywhere', async t => {
  const {main, spelling, bad} = setup(t, 'wierd hosue\n\nwierd')
  main.append(chapterCopy('Still wierd.').el)
  spelling.show(true)
  await wait()
  assert.equal(words().length, 4)
  bad.delete('wierd')
  window.dispatchEvent(new CustomEvent('wordhoard-native', {detail:{kind:'learned', word:'wierd'}}))
  await wait()
  assert.deepEqual(words(), ['hosue'])
})

test('markers, addresses, code and note numbers are left out', () => {
  const read = (source: string) => [...chapterCopy(source).el.children].map(line => visibleWords(line).text.trim()).filter(Boolean)
  assert.deepEqual(read('# The *qu*ay'), ['The quay'])
  assert.deepEqual(read('Rope from [the chandler](https://example.org/ropeshpo).'), ['Rope from the chandler .'])
  assert.deepEqual(read('Water.[^1] Then `qwzx` code.\n\n[^1]: A note.')[0], 'Water.  Then   code.')
  assert.deepEqual(read('- [ ] Ask'), ['Ask'])
  const long = 'One sentence here. '.repeat(600)
  assert.equal(pieces(long).join(''), long)
  assert.ok(pieces(long).every(piece => piece.length <= 4000))
  assert.equal(pieces('x'.repeat(9000)).join('').length, 9000)
})

test('an app that can’t check the spelling leaves it to the browser', async t => {
  const {spelling, unsupported} = setup(t, 'wierd', async () => { throw Error('Invalid Wordhoard request.') })
  spelling.show(true)
  await wait()
  assert.ok(unsupported())
  assert.equal(highlights.has('spelling'), false)
})
