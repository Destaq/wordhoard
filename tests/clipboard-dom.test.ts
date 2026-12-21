import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test, {type TestContext} from 'node:test'
import './dom.mjs'
import { createEditor, installClipboard, type Editor } from '../src/editor.ts'
import { blankEntry, dailyCount, recordEdit } from '../src/journal.ts'

const internal = 'application/x-wordhoard'
Object.defineProperty(globalThis, 'HTMLTextAreaElement', {value:window.HTMLTextAreaElement})
document.body.innerHTML = '<dialog id="modal"></dialog>'
installClipboard()

function writing(t: TestContext) {
  const ed = createEditor(), day = blankEntry('2026-12-21')
  ed.addEventListener('input', ev => recordEdit(day, ed.value, 1, 0, ev.inputType, ev.data, ed.selectionBeforeInput))
  document.body.append(ed)
  ed.focus()
  t.after(() => { ed.dispose(); ed.remove() })
  return {ed, day}
}

function transfer(ed: Editor, action: 'cut' | 'copy' | 'paste', clipboardData = new DataTransfer()) {
  ed.dispatchEvent(new ClipboardEvent(action, {clipboardData, cancelable:true, bubbles:true}))
  return clipboardData
}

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
  assert.equal(ed.value, source)
  assert.equal(dailyCount(day), 4)
  assert.equal(day.entered, 4)
  assert.deepEqual([...clip.types].sort(), types)
  const other = writing(t)
  transfer(other.ed, 'paste', clip)
  assert.equal(other.ed.value, source.slice(0, source.indexOf('hangs')))
  assert.equal(dailyCount(other.day), 0)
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
    day.entered = 0
    ed.setSelectionRange(0, source.length)
    const clip = transfer(ed, 'cut')
    assert.equal(ed.value, '')
    transfer(ed, 'paste', clip)
    assert.equal(ed.value, source)
    assert.equal(day.entered, 0)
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
    day.entered = 0
    const at = source.indexOf('one')
    ed.setSelectionRange(at, at + 3)
    const clip = transfer(ed, 'cut')
    const removed = ed.value
    transfer(ed, 'paste', clip)
    assert.equal(ed.value, source)
    assert.equal(day.entered, 0)
    ed.undo()
    assert.equal(ed.value, removed)
    ed.redo()
    assert.equal(ed.value, source)
  }
})

test('formatted selections in Reading view stay uncredited, while external HTML earns credit', t => {
  const {ed, day} = writing(t)
  const view = document.createElement('article')
  view.className = 'prose'
  view.innerHTML = '<p>A <em>bright</em> sky </p>'
  document.body.append(view)
  const para = view.querySelector('p')
  assert.ok(para)
  const range = document.createRange()
  range.selectNodeContents(para)
  const selection = document.getSelection()
  assert.ok(selection)
  selection.removeAllRanges()
  selection.addRange(range)
  const clipboardData = new DataTransfer()
  view.dispatchEvent(new ClipboardEvent('copy', {clipboardData, bubbles:true, cancelable:true}))
  view.remove()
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
      assert.equal(document.activeElement, field)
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
