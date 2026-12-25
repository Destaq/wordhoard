import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import './dom.mjs'
import { createEditor } from '../src/editor.ts'
import { readerRange } from '../src/highlight.ts'
import { markdown } from '../src/markdown.ts'
import { searchText } from '../src/search-text.ts'
import type { Actions } from '../src/find.ts'

// Just the CSS highlights, which Happy DOM doesn't have.
class Marks extends Set<AbstractRange> { priority = 0 }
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
}
const highlights = new Map<string, Marks>()
Object.assign(globalThis, {Highlight:Marks, StaticRange:Fixed, CSS:{highlights}})
document.body.innerHTML = '<main id="main"></main><dialog id="modal"></dialog><div id="dock"></div>'
const {openFind, openPastFind, closeFind} = await import('../src/find.ts')
const {$, modal} = await import('../src/ui.ts')
Object.assign(modal, {matches:(selector: string) => selector === ':modal' && modal.open})

// Every line is 20 pixels high.
const lineHeight = 20
let measured = 0
function place(node: Node) {
  const el = node instanceof Element ? node : node.parentElement
  const line = el?.closest('.ln, .prose > *'), at = line ? [...line.parentElement?.children ?? []].indexOf(line) : 0
  return new window.DOMRect(0, at * lineHeight - window.scrollY, 10, lineHeight)
}
Element.prototype.getBoundingClientRect = function() { return place(this) }
// Happy DOM scrolls above the top.
window.scrollBy = () => {}
window.Range.prototype.getBoundingClientRect = function() { measured++; return place(this.startContainer) }

const wait = (ms = 40) => new Promise(resolve => setTimeout(resolve, ms))
// What the marks cover, without the formatting marks that can lie inside.
const words = (name = 'found') => [...highlights.get(name) ?? []].map(mark => {
  const box = document.createElement('div'), range = document.createRange()
  range.setStart(mark.startContainer, mark.startOffset)
  range.setEnd(mark.endContainer, mark.endOffset)
  box.append(range.cloneContents())
  for (const mark of box.querySelectorAll('.mk')) mark.remove()
  return box.textContent
})
const lineOf = (range: AbstractRange) => {
  const line = range.startContainer.parentElement?.closest('.ln')
  return line ? [...line.parentElement?.children ?? []].indexOf(line) : -1
}
const field = (id: string) => $<HTMLInputElement>('#find-' + id)
function query(text: string) {
  field('query').value = text
  field('query').dispatchEvent(new InputEvent('input'))
}
const press = (key: string) => document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', {key, bubbles:true, cancelable:true}))

function setup(t: TestContext, text: string) {
  const editor = createEditor()
  $('#main').replaceChildren(editor)
  editor.value = text
  window.scrollTo(0, 0)
  t.after(() => { closeFind(); modal.close(); editor.dispose() })
  const actions: Actions = {replace:async (next, caret) => editor.applyReplacement(next, caret), replaceBook() {}, chapterName:() => ''}
  return {editor, open(word: string) {
    openFind(editor, undefined, true, actions)
    query(word)
  }}
}

test('every match of the count is marked, and the marks follow each change', async t => {
  const {editor, open} = setup(t, 'The bus left us.\n\n> Trust us.\n\nUrsula sang.')
  open('us')
  await wait()
  assert.equal($('#find-count').textContent, '1 of 4')
  assert.deepEqual(words(), ['us', 'us', 'us', 'us'])
  assert.deepEqual(words('match'), ['us'])
  assert.ok((highlights.get('match')?.priority ?? 0) > (highlights.get('found')?.priority ?? 9))
  query('u')
  await wait()
  assert.deepEqual(words(), ['u', 'u', 'u', 'u', 'U', 'u'])
  field('case').click()
  await wait()
  assert.deepEqual(words(), ['u', 'u', 'u', 'u', 'u'])
  query('us')
  field('word').click()
  await wait()
  assert.deepEqual(words(), ['us', 'us'])
  field('word').click()
  query('nowhere')
  assert.deepEqual(words(), [], 'at once')
  query('us')
  await wait()
  assert.equal(words().length, 4)

  editor.insertText('Gus, ')
  await wait(260)
  assert.equal(words().length, 5)
  editor.undo()
  await wait(260)
  assert.equal(words().length, 4)
  field('with').value = 'them'
  $('#replace-one').click()
  await wait()
  assert.equal(words().length, 3)
  $('#replace-all').click()
  await wait()
  assert.deepEqual(words(), [])
  editor.undo()
  await wait(260)
  assert.equal(words().length, 3)

  // The same text drawn again, as when a note in another chapter changes.
  editor.setChapters(['Text.[^1]\n\n[^1]: A note.'], new Map())
  editor.firstElementChild?.replaceWith(editor.children[0]?.cloneNode(true) ?? '')
  await wait()
  assert.ok([...highlights.get('found') ?? []].every(range => editor.contains(range.startContainer)))
  assert.equal(words().length, 3)

  modal.showModal()
  await wait()
  assert.deepEqual([words(), words('match')], [[], []], 'a dialog is open')
  modal.close()
  await wait()
  assert.equal(words().length, 3)
})

test('only the marks of the line being typed in follow its words', async t => {
  const {editor, open} = setup(t, 'The bus left us.\n\nNot us.')
  open('us')
  await wait()
  // Happy DOM doesn't move a range when its text changes; the browser test covers that.
  const live = () => [...highlights.get('found') ?? []].filter(range => range instanceof window.Range).map(lineOf)
  assert.deepEqual(live(), [])
  editor.focus()
  editor.setSelectionRange(0)
  editor.dispatchEvent(new InputEvent('beforeinput', {bubbles:true, cancelable:true, inputType:'insertText', data:'x'}))
  assert.deepEqual(live(), [0, 0])
  assert.deepEqual(words(), ['us', 'us', 'us'])
  // Too many to follow in one paragraph: they wait for the next search.
  editor.value = 'us '.repeat(300) + '\n\nus'
  query('us')
  await wait()
  assert.equal(words().length, 301)
  editor.setSelectionRange(0)
  editor.dispatchEvent(new InputEvent('beforeinput', {bubbles:true, cancelable:true, inputType:'insertText', data:'x'}))
  assert.ok(words().length < 2)
})

test('nothing marks the page once Find is closed', async t => {
  const {editor, open} = setup(t, 'A red fox.\n\nA red hen.')
  const ways: Record<string, () => void> = {
    Escape:() => press('Escape'),
    'Escape from the text':() => { editor.focus(); press('Escape') },
    'close button':() => $('#find-close').click(),
    'bar removed':() => $('#document-find').remove(),
    'before the marks are drawn':() => { query('e'); closeFind() },
    'after typing':() => { editor.insertText('Red '); closeFind() },
    'behind a dialog':() => { modal.showModal(); closeFind(); modal.close() },
  }
  for (const [way, close] of Object.entries(ways)) {
    open('red')
    await wait()
    const found = highlights.get('found')
    assert.ok((found?.size ?? 0) >= 2, way)
    close()
    await Promise.resolve()
    // WebKit only draws a line again for a range that is taken out.
    assert.equal(found?.size, 0, way)
    assert.deepEqual([...highlights.keys()], [], way)
    await wait(260)
    window.dispatchEvent(new window.Event('scroll') as unknown as Event)
    await wait()
    assert.deepEqual([found?.size, highlights.size], [0, 0], way)
  }
})

test('marks cover words across bold and italics, notes, escapes and entities', async t => {
  for (const [text, word, expected] of [
    ['famo**us** and discu*sse*d u**s**', 'us', ['us', 'us', 'us']],
    ['**bo*ld***er *bold*', 'bold', ['bold', 'bold']],
    ['one==two==three', 'etwot', ['etwot']],
    ['[the mill](https://example.org/mill) mill', 'mill', ['mill', 'mill']],
    ['snake\\_case snake_case', 'snake_case', ['snake_case', 'snake_case']],
    ['# red\n\n> red\n\n- red\n- ~~r~~ed\n\n1. red', 'red', ['red', 'red', 'red', 'red', 'red']],
    ['this &amp; that', 's & t', ['s & t']],
    ['aaaa', 'aa', ['aa', 'aa']],
  ] as const) {
    const {open} = setup(t, text)
    open(word)
    await wait()
    assert.deepEqual(words(), expected, text)
    closeFind()
  }
})

test('the ranges of matches are the same places a selection in the source has', t => {
  const {editor} = setup(t, Array.from({length:40}, (_, i) => i % 3 ? 'She *said* **no**, ' + i : '').join('\n'))
  const text = editor.value
  editor.focus()
  for (let start = 0; start < text.length; start += 3) for (const length of [1, 4, 30]) {
    const end = Math.min(text.length, start + length), range = editor.rangeAt(start, end)
    editor.setSelectionRange(start, end)
    const at = document.getSelection()
    assert.ok(range.startContainer === at?.anchorNode && range.startOffset === at.anchorOffset, start + ' ' + end)
    assert.ok(range.endContainer === at.focusNode && range.endOffset === at.focusOffset, start + ' ' + end)
  }
})

test('a chapter with thousands of matches marks the ones near the screen', async t => {
  const lines = 1200
  const {open} = setup(t, Array.from({length:lines}, (_, i) => 'one tree ' + i).join('\n'))
  const shown = () => {
    const at = [...highlights.get('found') ?? []].map(lineOf)
    return [Math.min(...at), Math.max(...at), at.length]
  }
  const screen = Math.floor(window.innerHeight / lineHeight)
  measured = 0
  open('e')
  await wait()
  assert.equal($('#find-count').textContent, '1 of 3,600')
  const [top, bottom = 0, count = 0] = shown()
  assert.ok(top === 0 && bottom >= 2 * screen - 1 && bottom <= 2 * screen + 1, String(bottom))
  assert.equal(count, 3 * (bottom + 1))
  assert.ok(measured < 100, 'measured ' + measured)
  const scroll = async (line: number) => {
    window.scrollTo(0, line * lineHeight)
    window.dispatchEvent(new window.Event('scroll') as unknown as Event)
    await wait()
  }
  await scroll(600)
  let [first = 0, last = 0] = shown()
  assert.ok(first <= 600 - screen + 1 && first >= 600 - screen - 2, String(first))
  assert.ok(last >= 600 + 2 * screen - 1 && last <= 600 + 2 * screen + 1, String(last))
  // A small scroll keeps the same marks. A little further on, there are new ones.
  const before = [...highlights.get('found') ?? []]
  await scroll(605)
  assert.ok([...highlights.get('found') ?? []].every((range, i) => range === before[i]))
  await scroll(600 + screen)
  ;[first = 0, last = 0] = shown()
  assert.ok(first <= 600 && last >= 600 + 3 * screen - 1, first + ' ' + last)
  assert.ok(before.every(range => highlights.get('found')?.has(range)), 'only the new ones are drawn')
  assert.equal(new Set([...highlights.get('found') ?? []].map(lineOf)).size, last - first + 1)
  // Up again, and the marks far below go.
  await scroll(600 - 3 * screen)
  ;[first = 0, last = 0] = shown()
  assert.ok(first <= 600 - 4 * screen + 1 && last < 600 + screen, first + ' ' + last)
  await scroll(lines - screen)
  assert.equal(shown()[1], lines - 1)
  // From far away, a new search starts where the page is.
  query('tree')
  await wait()
  assert.ok((shown()[0] ?? 0) > 1000)
})

test('a past day marks its entry and the drafts that are open', async t => {
  const main = $('#main')
  main.innerHTML = '<div id="past-drafts"><article class="prose"></article><article class="prose"></article></div><article class="prose"></article>'
  window.scrollTo(0, 0)
  t.after(closeFind)
  const texts = ['A red draft.\n\nMore *re*d.', 'The red one.', '1) Red and `red`.[^1]\n2) Sacred\n\n[^1]: A red note.']
  const articles = [...main.querySelectorAll<HTMLElement>('article')]
  const drafts = articles.slice(0, 2).map((article, i) => ({article, view:searchText(texts[i] ?? '')}))
  for (const [i, article] of articles.entries()) article.innerHTML = markdown(texts[i] ?? '')
  openPastFind(texts[2] ?? '', () => {}, () => drafts)
  query('red')
  await wait()
  const count = Number($('#find-count').textContent?.split(' of ')[1])
  assert.equal(count, 6)
  assert.deepEqual(words().map(word => word?.toLowerCase()), Array(6).fill('red'))
  assert.ok([...highlights.get('found') ?? []].some(range => articles[2]?.contains(range.startContainer)))
  drafts.length = 0
  query('re')
  await wait()
  assert.deepEqual(words(), ['Re', 're', 're'])
  query(' ')
  await wait()
  assert.equal(words().length, Number($('#find-count').textContent?.split(' of ')[1]))
  assert.ok(words().every(word => word && !word.trim()))
})

test('a range of the reading view ends where the prose does', () => {
  const article = document.createElement('article')
  article.innerHTML = '<p>One <em>two</em></p>\n<p>three.</p>'
  const text = 'One two\n\nthree.'
  const at = (start: number, end: number) => readerRange(article, text, start, end)?.toString()
  assert.equal(at(0, 3), 'One')
  assert.equal(at(3, 4), ' ')
  assert.equal(at(4, 7), 'two')
  assert.equal(at(2, 5), 'e t')
  assert.equal(at(7, 8), undefined, 'the gap between two paragraphs')
  assert.equal(at(9, 15), 'three.')
  article.innerHTML = '<p><b>One</b> <em>two</em>  <b>three</b></p>\n<p>four</p>'
  const words = 'One two  three\n\nfour'
  const space = (start: number) => readerRange(article, words, start, start + 1)?.toString()
  assert.deepEqual([3, 7, 8, 14].map(space), [' ', '  ', '  ', undefined], 'between formatted words')
  // The same article with other words, as after an update.
  article.innerHTML = '<p>One two</p>'
  assert.equal(at(4, 7), 'two')
  assert.equal(at(9, 15), undefined)
})

test('WebKit without CSS highlights gets a box behind each other match', async t => {
  Reflect.deleteProperty(globalThis, 'Highlight')
  t.after(() => { Object.assign(globalThis, {Highlight:Marks}) })
  window.Range.prototype.getClientRects = function() { return [this.getBoundingClientRect()] as unknown as DOMRectList }
  const {editor, open} = setup(t, 'A red fox.\n\nA red hen.\n\nRed.')
  const boxes = () => [...document.querySelectorAll<HTMLElement>('.match-layer.found span')].map(box => box.style.top)
  open('red')
  await wait()
  assert.deepEqual(boxes(), ['40px', '80px'])
  assert.equal(document.querySelectorAll('.match-layer:not(.found) span').length, 1)
  $('#find-next').click()
  await wait()
  assert.deepEqual(boxes(), ['0px', '80px'])
  editor.insertText('Bored\n\n')
  assert.deepEqual(boxes(), [], 'nothing in the wrong place while typing')
  await wait(260)
  assert.equal(boxes().length, 3)
  closeFind()
  assert.equal(document.querySelectorAll('.match-layer').length, 0)
})
