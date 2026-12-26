import assert from 'node:assert/strict'
import test, {type TestContext} from 'node:test'
import './dom.mjs'
import {balancedRange, createEditor, type Editor} from '../src/editor.ts'
import {blankEntry, recordEdit, recordImport, vocabularyWords} from '../src/journal.ts'
import {isRecord} from '../src/types.ts'

function editor(t: TestContext, text: string) {
  const ed = createEditor()
  ed.value = text
  document.body.append(ed)
  ed.focus()
  t.after(() => { ed.dispose(); ed.remove() })
  return ed
}

function type(ed: Editor, data: string) {
  const event = new InputEvent('beforeinput', {inputType:'insertText', data, cancelable:true})
  ed.dispatchEvent(event)
  assert.ok(event.defaultPrevented)
}

for (const mark of ['**', '*', '~~', '***']) {
  const source = 'A ' + mark + 'bold\nword' + mark
  test('text after a multiline ' + mark + ' closing marker stays outside its span', t => {
    const ed = editor(t, source)
    ed.setSelectionRange(source.length)
    // The browser can insert the next space into the previous element
    // unless beforeinput handles the end of the span.
    type(ed, ' ')
    assert.equal(ed.value, source + ' ')
    assert.equal(ed.selectionStart, source.length + 1)
    ed.insertText('here')
    assert.equal(ed.value, source + ' here')
    assert.equal(ed.lastElementChild?.firstElementChild?.textContent, 'word')
  })

  test('replacing either displayed line of multiline ' + mark + ' repairs its neighbour', t => {
    const text = source + ' here', ed = editor(t, text), day = blankEntry('2026-12-21')
    day.text = text.replace('word', 'bird')
    recordImport(day)
    const start = text.indexOf('word')
    recordEdit(day, text, 1, 0, 'insertText', 'word', {start, end:start + 4})
    const original = day.live
    ed.addEventListener('input', ev => recordEdit(day, ed.value, 2, 1, ev.inputType, ev.data, ed.selectionBeforeInput))
    const selection = document.getSelection(), first = ed.firstElementChild
    assert.ok(selection && first)
    selection.selectAllChildren(first)
    type(ed, 'Q')
    assert.equal(ed.value, 'Q\n' + mark + 'word' + mark + ' here')
    assert.equal(ed.selectionStart, 1)
    assert.deepEqual(vocabularyWords(day), ['Q', 'word'])
    assert.ok(original)
    for (const [id, offsets] of Object.entries(original)) assert.deepEqual(day.live?.[id], offsets)
    ed.undo()
    assert.equal(ed.value, text)
    assert.deepEqual(day.live, original)
    const last = ed.lastElementChild
    assert.ok(last)
    selection.selectAllChildren(last)
    type(ed, 'Q')
    assert.equal(ed.value, 'A ' + mark + 'bold' + mark + '\nQ')
    assert.equal(ed.selectionStart, ed.value.length)
    assert.deepEqual(vocabularyWords(day), ['Q'])
  })
}

test('each line of a typed replacement inherits the complete span', t => {
  const ed = editor(t, 'A **bold\nword** here')
  const start = ed.value.indexOf('word')
  ed.setSelectionRange(start, start + 4)
  type(ed, 'quick\nfox')
  assert.equal(ed.value, 'A **bold**\n**quick**\n**fox** here')
  assert.equal(ed.selectionStart, ed.value.indexOf('fox') + 3)
})

test('selecting the line break too balances both sides of a cut before indentation', t => {
  const text = 'A **bold\n  word** here', ed = editor(t, text)
  for (const [start, end, kept, cut] of [
    [0, text.indexOf('\n') + 1, '  **word** here', 'A **bold**\n'],
    [text.indexOf('\n'), text.length, 'A **bold**', '\n  **word** here'],
  ] as const) {
    ed.setSelectionRange(start, end)
    const clipboardData = new DataTransfer()
    ed.dispatchEvent(new ClipboardEvent('cut', {clipboardData, cancelable:true}))
    assert.equal(ed.value, kept)
    const clip: unknown = JSON.parse(clipboardData.getData('application/x-wordhoard'))
    assert.ok(isRecord(clip))
    assert.equal(clip.markdown, cut)
    ed.undo()
    assert.equal(ed.value, text)
  }
})

test('a copied multiline fragment wraps its nested runs in a single pair of markers', () => {
  const text = 'A **bold\nmid *two* more\nword** here'
  assert.equal(balancedRange(text, text.indexOf('mid'), text.length), '**mid *two* more\nword** here')
  assert.equal(balancedRange(text, 0, text.indexOf('more') + 3), 'A **bold\nmid *two* mor**')
})

// WebKit counts the lines above a selection that has lost its line again for
// each line of the chapter. With 14,000 lines, Return took a third of a second.
test('no line goes while the selection is in it', t => {
  const ed = editor(t, 'One.\n\nTwo.\n\nThree.'), sel = document.getSelection()
  assert.ok(sel)
  let gone = 0, selected = false
  const remove = Element.prototype.remove
  t.after(() => { Element.prototype.remove = remove })
  Element.prototype.remove = function(this: Element) {
    if (this.parentNode === ed) {
      gone++
      selected ||= this.contains(sel.anchorNode) || this.contains(sel.focusNode)
    }
    remove.call(this)
  }
  const press = (inputType: string) => ed.dispatchEvent(new InputEvent('beforeinput', {inputType, bubbles:true, cancelable:true}))
  const steps: [() => unknown, string, number][] = [
    [() => press('insertParagraph'), 'One.\n\nTw\no.\n\nThree.', 9],
    [() => press('deleteContentBackward'), 'One.\n\nTwo.\n\nThree.', 8],
    [() => { ed.undo() }, 'One.\n\nTw\no.\n\nThree.', 9],
    [() => { ed.redo() }, 'One.\n\nTwo.\n\nThree.', 8],
  ]
  ed.setSelectionRange(8)
  for (const [step, text, caret] of steps) {
    const before = gone
    step()
    assert.equal(ed.value, text)
    assert.ok(gone > before && !selected)
    // The caret is back in the text, and the editor still has the keyboard.
    assert.ok(ed.contains(sel.focusNode))
    assert.ok(document.activeElement === ed)
    assert.deepEqual([ed.selectionStart, ed.selectionEnd], [caret, caret])
  }
})

// Clearing it would end a word being composed, or close the menu of a selection.
test('the selection never leaves a line that stays', t => {
  const ed = editor(t, 'One.\n\nTwo.\n\nThree.'), sel = document.getSelection()
  assert.ok(sel)
  let cleared = 0
  const clear = sel.removeAllRanges
  t.after(() => { sel.removeAllRanges = clear })
  sel.removeAllRanges = function() {
    cleared++
    clear.call(this)
  }
  ed.setSelectionRange(6, 9)
  // A chapter of the book was renamed or moved, on this device or another.
  ed.setChapters(['Another chapter.'], new Map())
  assert.deepEqual([ed.selectionStart, ed.selectionEnd, cleared], [6, 9, 0])
  ed.setSelectionRange(0, ed.value.length)
  ed.insertText('All new.\n\nAnd more.')
  assert.equal(ed.value, 'All new.\n\nAnd more.')
  assert.equal(cleared, 1)
})
