import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import './dom.mjs'
import { bookPage, type Place } from '../src/book-page.ts'
import { createEditor, installClipboard } from '../src/editor.ts'
import type { Chapter, Project } from '../src/types.ts'

Object.defineProperty(globalThis, 'HTMLTextAreaElement', {value: window.HTMLTextAreaElement, configurable: true})
Object.defineProperty(globalThis, 'getComputedStyle', {value: window.getComputedStyle.bind(window), configurable: true})

function setup(t: TestContext, texts: string[], kind: 'book' | 'story' = 'book') {
  const places: Place[] = []
  const page = bookPage(place => places.push(place))
  const chapters: Chapter[] = texts.map((text, i) => ({id: crypto.randomUUID(), title: i ? 'Part ' + i : '', text}))
  const project: Project = {id: crypto.randomUUID(), title: 'Book', kind, archived: false, revision: 1, updatedAt: 1, chapters}
  document.body.append(page.root)
  const editors: ReturnType<typeof createEditor>[] = []
  function show(i: number) {
    const chapter = project.chapters[i]
    assert.ok(chapter)
    const ed = createEditor()
    ed.id = 'editor'
    ed.value = chapter.text
    editors.push(ed)
    page.show(project, chapter, ed, [])
    return ed
  }
  t.after(() => { page.dispose(); page.root.remove(); for (const ed of editors) ed.dispose() })
  return {page, project, places, show}
}
const copies = (root: HTMLElement) => [...root.querySelectorAll('.chapter-copy')].map(el => el.textContent)
const wait = () => new Promise(resolve => setTimeout(resolve, 30))

test('a book is one page in order with a single editor', async t => {
  const {page, show} = setup(t, ['One.', 'Two.', 'Three.', 'Four.', 'Five.'])
  show(2)
  await wait()
  assert.equal(page.root.querySelectorAll('#editor').length, 1)
  assert.deepEqual(copies(page.root), ['One.', 'Two.', 'Four.', 'Five.'])
  assert.deepEqual([...page.root.querySelectorAll('h2')].map(el => el.textContent),
    ['Chapter 1', 'Part 1', 'Part 2', 'Part 3', 'Part 4'])
})

test('moving on leaves the latest words behind, and reopening a chapter never doubles its editor', async t => {
  const {page, project, show} = setup(t, ['One.', 'Two.'])
  show(0)
  const first = project.chapters[0]
  assert.ok(first)
  first.text = 'One, rewritten.'
  show(1)
  await wait()
  assert.deepEqual(copies(page.root), ['One, rewritten.'])
  const again = show(1)
  assert.deepEqual([...page.root.querySelectorAll('#editor')], [again])
  assert.equal(again.closest('section')?.children.length, 2)
})

test('adding, reordering and deleting chapters keeps the page in step', async t => {
  const {page, project, show} = setup(t, ['One.', 'Two.', 'Three.'])
  show(0)
  await wait()
  project.chapters.reverse()
  show(0)
  await wait()
  assert.deepEqual(copies(page.root), ['Two.', 'One.'])
  project.chapters.splice(1, 1)
  show(0)
  await wait()
  assert.equal(page.root.querySelectorAll('section').length, 2)
  assert.deepEqual(copies(page.root), ['One.'])
  assert.equal(page.root.lastElementChild?.getAttribute('data-action'), 'append-chapter')
})

test('the line being written doesn’t drift while chapters fill in above it', t => {
  const {page, show} = setup(t, ['One.', 'Two.']), ed = show(1)
  const original = window.scrollBy
  t.after(() => { window.scrollBy = original })
  let top = 300, asked = 0
  ed.getBoundingClientRect = () => new window.DOMRect(0, top, 100, 30)
  // The window scrolls by whole pixels.
  Object.assign(window, {scrollBy:(_: number, y: number) => { asked = y; top -= Math.trunc(y) }})
  const grow = (y: number) => page.steady(() => { top += y })
  for (let i = 0; i < 40; i++) grow(10.4)
  assert.ok(Math.abs(top - 300) < 1, String(top))
  // Nothing is owed once a change has put the line back by itself.
  grow(300 - top)
  grow(10.25)
  assert.equal(asked, 10.25)
})

test('a one-scene story shows no scene heading', t => {
  const {page, project, show} = setup(t, ['One.'], 'story')
  show(0)
  assert.ok(page.root.classList.contains('single'))
  project.chapters.push({id: crypto.randomUUID(), title: '', text: ''})
  show(0)
  assert.ok(!page.root.classList.contains('single'))
  assert.equal(page.root.querySelectorAll('h2')[1]?.textContent, 'Scene 2')
})

test('arrows cross to the next chapter only from the edge, and never while selecting', t => {
  const {page, places, project, show} = setup(t, ['One.', 'Two.', 'Three.'])
  const ed = show(1)
  const press = (key: string, init: KeyboardEventInit = {}) => {
    const ev = new KeyboardEvent('keydown', {key, cancelable: true, ...init})
    page.cross(ev)
    return ev.defaultPrevented
  }
  ed.setSelectionRange(2)
  assert.equal(press('ArrowLeft'), false)
  assert.equal(press('ArrowRight'), false)
  ed.setSelectionRange(0)
  assert.equal(press('ArrowLeft', {shiftKey: true}), false)
  assert.equal(press('ArrowLeft'), true)
  ed.setSelectionRange(4)
  assert.equal(press('ArrowRight'), true)
  assert.deepEqual(places, [{chapter: project.chapters[0]?.id, pos: 4, near: true}, {chapter: project.chapters[2]?.id, pos: 0, near: true}])
})

test('undo picks up where a chapter was left', t => {
  const {show} = setup(t, ['One.', 'Two.'])
  const ed = show(0)
  ed.setSelectionRange(4)
  ed.insertText(' More.')
  const kept = ed.history()
  const back = createEditor()
  t.after(() => back.dispose())
  back.value = 'One. More.'
  back.resume(kept)
  document.body.append(back)
  back.undo()
  assert.equal(back.value, 'One.')
  back.redo()
  assert.equal(back.value, 'One. More.')
  back.remove()
  // Text changed elsewhere can't use the old steps.
  const other = createEditor()
  t.after(() => other.dispose())
  other.value = 'Replaced.'
  other.resume(kept)
  other.undo()
  assert.equal(other.value, 'Replaced.')
})

test('copies from other chapters keep formatting, links and notes', async t => {
  installClipboard()
  const {page, show} = setup(t, ['Live.', '*One* [map][a].[^1]\n\n[a]: https://example.org/map\n[^1]: Old.', 'And **two**.'])
  show(0)
  await wait()
  const [first, second] = page.root.querySelectorAll('.chapter-copy')
  assert.ok(first && second)
  const copy = (from: Element, to: Element) => {
    const range = document.createRange()
    range.setStart(from, 0)
    range.setEnd(to, 1)
    document.getSelection()?.removeAllRanges()
    document.getSelection()?.addRange(range)
    const clipboardData = new DataTransfer()
    from.dispatchEvent(new ClipboardEvent('copy', {clipboardData, bubbles: true, cancelable: true}))
    return clipboardData
  }
  const one = copy(first, first)
  assert.match(one.getData('text/html'), /href="https:\/\/example\.org\/map"/)
  assert.doesNotMatch(one.getData('text/plain'), /\[a\]|\*/)
  assert.match(JSON.parse(one.getData('application/x-wordhoard')).definitions, /\[\^1\]: Old\./)
  const both = copy(first, second)
  assert.match(both.getData('text/html'), /<em>One<\/em>[\s\S]*<strong>two<\/strong>/)
  assert.doesNotMatch(both.getData('text/plain'), /Part 2|\*/)
})

test('a click in the space around chapters lands in the nearest writing', async t => {
  const {page, places, project, show} = setup(t, ['One.', 'Two.\r\nMore.', 'Three.'])
  const editor = show(0)
  await wait()
  // Each chapter fills 100px: a 20px title, 40px of text, then space.
  const box = (el: Element, top: number, height: number) => {
    el.getBoundingClientRect = () => ({top, bottom: top + height, height, left: 0, right: 100, width: 100, x: 0, y: top, toJSON() {}})
  }
  for (const [i, el] of [...page.root.querySelectorAll('section')].entries()) {
    box(el, i * 100, 60)
    box(el.lastElementChild!, i * 100 + 20, 40)
  }
  const line = parseFloat(getComputedStyle(page.root.querySelector('.chapter-copy')!).lineHeight) || 30
  editor.setSelectionRange(0)
  page.space(80)
  assert.equal(editor.selectionStart, 4)
  assert.deepEqual(places, [])
  page.space(180)
  page.space(110)
  page.space(900)
  page.space(-10)
  assert.deepEqual(places, [
    {chapter: project.chapters[1]!.id, pos: 10, y: 160 - line / 2},
    {chapter: project.chapters[1]!.id, pos: 0, y: 120 + line / 2},
    {chapter: project.chapters[2]!.id, pos: 6, y: 260 - line / 2},
  ])
})

test('the caret is still followed when the whole window loses focus', t => {
  const {show} = setup(t, ['One two.'])
  const editor = show(0)
  editor.focus()
  editor.setSelectionRange(0)
  // Another app or the emoji panel is in front. The page keeps its caret.
  editor.dispatchEvent(new window.Event('blur'))
  const text = document.createTreeWalker(editor, window.NodeFilter.SHOW_TEXT).nextNode()
  assert.ok(text)
  document.getSelection()?.setBaseAndExtent(text, 3, text, 3)
  assert.equal(editor.selectionStart, 3)
})

test('chapters are not filled in under a finger, or while the page still glides', async t => {
  const {page, show} = setup(t, ['One.', 'Two.', 'Three.', 'Four.', 'Five.', 'Six.', 'Seven.'])
  const touch = (type: string, touches: number) =>
    window.dispatchEvent(Object.assign(new window.Event(type), {touches:{length:touches}}))
  const filled = () => copies(page.root).filter(text => text?.trim()).length
  touch('touchstart', 1)
  show(0)
  const before = filled()
  assert.ok(before < 6)
  await wait()
  assert.equal(filled(), before)
  touch('touchend', 0)
  await wait()
  assert.equal(filled(), before)
  await new Promise(resolve => setTimeout(resolve, 400))
  assert.equal(filled(), 6)
})

test('the mark for scene breaks belongs to the page, and a script has none', t => {
  const {page, project, show} = setup(t, ['One.\n\n***\n\nTwo.', '---'])
  show(0)
  assert.equal(page.root.classList.contains('marked'), false)
  project.sceneBreak = '"\\'
  const ed = show(0)
  assert.equal(page.root.classList.contains('marked'), true)
  assert.equal(page.root.style.getPropertyValue('--scene'), '"\\"\\\\"')
  assert.equal(ed.value, 'One.\n\n***\n\nTwo.')
  assert.deepEqual([...page.root.querySelectorAll('.break')].map(el => el.textContent), ['***', '---'])
  project.sceneBreak = 'blank'
  show(0)
  assert.equal(page.root.style.getPropertyValue('--scene'), '""')
  project.kind = 'script'
  show(0)
  assert.equal(page.root.classList.contains('marked'), false)
})
