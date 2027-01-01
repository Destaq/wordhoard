import assert from 'node:assert/strict'
import test from 'node:test'
import './dom.mjs'
import {blankEntry, iso, shift} from '../src/journal.ts'
import {appleKeyboard} from '../src/shortcuts.ts'
import type {Project} from '../src/types.ts'
import {click, editor, get, openApp, tick} from './app-dom.ts'

const mod = appleKeyboard() ? {metaKey:true} : {ctrlKey:true}
const reading = () => document.body.classList.contains('reading')
async function key(key: string, more: KeyboardEventInit = {}, on: EventTarget = document.activeElement ?? document.body) {
  on.dispatchEvent(new KeyboardEvent('keydown', {bubbles:true, cancelable:true, key, ...more}))
  await tick(6)
}
const toggle = () => key('e', {...mod, shiftKey:true})

test('nothing takes a reader to the caret, which isn’t shown', async t => {
  const today = iso(), text = Array.from({length:30}, (_, i) => 'Line ' + i + '.').join('\n')
  const book: Project = {id:crypto.randomUUID(), kind:'book', title:'The Crossing', archived:false, revision:1, updatedAt:1,
    chapters:['One', 'Two', 'Three'].map(title => ({id:crypto.randomUUID(), title, text, written:0}))}
  const moves: number[] = []
  let y = 0, shiftLines = 0
  // Every line is 100 pixels high, and the editor starts at the top of the page.
  Object.assign(window.Range.prototype, {getClientRects(this: Range) {
    const line = (this.startContainer.parentElement?.closest('.ln') ?? this.startContainer) as Element
    const top = [...line.parentElement?.children ?? []].indexOf(line) * 100 + shiftLines - y
    return [{top, bottom:top + 20, left:0, right:0}]
  }})
  const put = (name: string, value: object) => Object.defineProperty(globalThis, name, {configurable:true, ...value})
  const by = (_: number, d: number) => { if (d) moves.push(d); y += d }, to = (_: number, at: number) => { y = at }
  put('scrollBy', {value:by}); put('scrollTo', {value:to});
  Object.assign(window, {scrollBy:by, scrollTo:to})
  await openApp(t, [{...blankEntry(today), text, revision:1}, {...blankEntry(shift(today, -1)), text:'Fog.', revision:1}], [book],
    run => { queueMicrotask(run); return 0 })
  put('scrollY', {get:() => y})
  const end = text.length

  await t.test('a day opens at its top, and its caret waits at the end', async () => {
    editor().focus()
    editor().setSelectionRange(end)
    await toggle()
    await click('#mast [data-go=library]')
    await tick(6)
    y = 700
    moves.length = 0
    await click('#mast [data-go=write]')
    await tick(6)
    assert.ok(reading())
    assert.deepEqual([y, moves, editor().selectionStart], [0, [], end])
  })

  await t.test('focus mode keeps the line being read', async () => {
    y = 300
    await key('F11')
    assert.ok(document.body.classList.contains('focusing'))
    assert.equal(y, 300)
    await key('Escape')
    assert.ok(!document.body.classList.contains('focusing'))
    assert.equal(y, 300)
  })

  await t.test('a chapter opens where it starts', async () => {
    await toggle()
    await click('#mast [data-go=library]')
    await tick(6)
    get('.book-row [data-action=open]').click()
    await tick(6)
    const pick = async (i: number) => {
      await click('#main [data-action=chapters]')
      await click(`#modal .pick[data-chapter="${book.chapters[i]!.id}"]`)
      await tick(6)
      assert.equal(editor().dataset.chapter, book.chapters[i]!.id)
    }
    await pick(1)
    editor().setSelectionRange(end)
    await pick(0)
    await toggle()
    await pick(1)
    const top = Math.round(innerHeight * .31)
    assert.equal(Math.round(-y), top)
    // The writer's own place in it is not lost.
    assert.equal(editor().selectionStart, end)
    // The chapter on the page, chosen again in the outline.
    y = 900
    await key('o', mod)
    await click(`.outline-chapters [data-chapter="${book.chapters[1]!.id}"]`)
    await tick(6)
    assert.equal(Math.round(-y), top)
    assert.equal(editor().selectionStart, end)
    await key('Escape')
  })

  await t.test('Select All takes the chapter that was clicked, and never the menus', async () => {
    const other = get('.chapter-copy')
    document.getSelection()?.collapse(other.querySelector('.ln')!.firstChild, 0)
    const all = () => { const s = document.getSelection(); return [s?.anchorNode, s?.focusNode] }
    await key('a', mod, get('#main'))
    assert.deepEqual(all(), [other, other])
    document.getSelection()?.removeAllRanges()
    await key('a', mod, document.body)
    assert.deepEqual(all(), [editor(), editor()])
  })

  await t.test('a look at the page and back doesn’t move it', async () => {
    await toggle()
    editor().focus()
    Object.assign(document, {caretRangeFromPoint: () => {
      const range = document.createRange()
      range.setStart(editor().querySelector('.ln')!.firstChild!, 0)
      return range
    }})
    t.after(() => { Reflect.deleteProperty(document, 'caretRangeFromPoint') })
    y = 900
    // The line wraps again without its marks, and not by the same amount.
    const wrap = (ed: HTMLElement, down: number) => { const old = ed.blur; ed.blur = () => { old.call(ed); shiftLines += down; ed.blur = old } }
    wrap(editor(), -40)
    await toggle()
    assert.equal(y, 860)
    await toggle()
    assert.equal(y, 900)
    // Someone who has scrolled stays where they are.
    wrap(editor(), 40)
    await toggle()
    assert.equal(y, 940)
    y = 1200
    await toggle()
    assert.equal(y, 1200)
  })
})
