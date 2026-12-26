import assert from 'node:assert/strict'
import test from 'node:test'
import {installHost} from './ios-host.ts'
import {editor, openApp, tick} from './app-dom.ts'

test('with the keyboard away, a double tap and a long press select a word', async t => {
  installHost()
  const timer = setTimeout
  await openApp(t, [], [])
  const ed = editor(), selected = () => ed.value.slice(ed.selectionStart, ed.selectionEnd)
  ed.focus()
  ed.insertText('Rain on the *old* pier.\n\nNobody came.')
  await tick()
  const lines = [...ed.children], find = (line: Element | undefined, word: string) => {
    const walker = document.createTreeWalker(line!, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.textContent?.indexOf(word) ?? -1
      if (at >= 0) return {node, at}
    }
    throw Error('No ' + word)
  }
  const twice = (on: Element | null | undefined, word = '') => {
    // iOS puts the caret behind the word first.
    if (word) {
      const {node, at} = find(lines[0], word)
      document.getSelection()?.collapse(node, at + word.length)
      document.dispatchEvent(new Event('selectionchange'))
    }
    on?.dispatchEvent(new window.MouseEvent('dblclick', {bubbles:true}))
  }
  twice(lines[0], 'the')
  assert.equal(selected(), 'the')
  twice(lines[0], 'old')
  assert.equal(selected(), 'old')
  twice(lines[0], 'pier.')
  assert.equal(selected(), '')
  // Under the last line there is no word.
  twice(lines[0], 'Rain')
  ed.setSelectionRange(4)
  twice(ed)
  assert.equal(selected(), '')

  // openApp holds back every timer. Let through the one that waits for iOS.
  const later: (() => void)[] = []
  Object.defineProperty(globalThis, 'setTimeout', {configurable:true, value:(run: () => void, ms: number) => {
    if (ms === 250 || ms === 600) return later.push(run)
    return ms && ms !== 60 ? 0 : timer(run, 0)
  }})
  Object.defineProperty(globalThis, 'clearTimeout', {configurable:true, value:(id: unknown) => { if (typeof id === 'number' && id > 0) later[id - 1] = () => {} }})
  let far = 0
  Object.defineProperty(window.Range.prototype, 'getClientRects', {configurable:true, value:() => [{top:200 + far, bottom:230 + far}]})
  const press = async (on: Element | undefined, word: string, to = 0, measure: MouseEventInit = {}) => {
    ed.blur()
    const {node, at} = find(lines[2], word), range = document.createRange()
    range.setStart(node, at + 2)
    document.caretRangeFromPoint = () => range
    on?.dispatchEvent(new window.MouseEvent('pointerdown', {bubbles:true, screenY:300, clientY:300}))
    // iOS scrolls to the caret while the finger is still down. From its old
    // place far away, that would take the held word off the screen. A selection
    // would be stretched to wherever the finger is, so there is none yet.
    ed.setSelectionRange(0, 3)
    ed.focus()
    assert.equal(selected(), '')
    assert.equal(ed.selectionStart, far ? ed.value.indexOf(word) + 2 : 3)
    // It has its own idea of what is under the finger once the page has moved.
    document.getSelection()?.collapse(find(lines[2], 'came').node, 9)
    document.dispatchEvent(new Event('selectionchange'))
    // And the page has moved up, not the finger.
    on?.dispatchEvent(new window.MouseEvent('pointerup', {bubbles:true, screenY:300, clientY:430, screenX:to, ...measure}))
    await tick()
  }
  await press(lines[2], 'Nobody')
  assert.equal(selected(), 'Nobody')
  for (far of [-5000, 5000]) {
    await press(lines[2], 'Nobody', 0, {screenY:434, clientY:300})
    assert.equal(selected(), 'Nobody')
  }
  // Both can move with the page, which scrolls that far a little later.
  await press(lines[2], 'Nobody', 0, {screenY:365, clientY:365})
  assert.equal(selected(), '')
  Object.defineProperty(window, 'scrollY', {configurable:true, value:65})
  later.splice(0).forEach(run => run())
  assert.equal(selected(), 'Nobody')
  Object.defineProperty(window, 'scrollY', {configurable:true, value:0})
  await press(lines[2], 'Nobody')
  // iOS places its own caret at the end of the text, later than that.
  const elsewhere = () => { document.getSelection()?.collapse(find(lines[2], 'came').node, 9); document.dispatchEvent(new Event('selectionchange')) }
  elsewhere()
  assert.equal(selected(), '')
  later.splice(0).forEach(run => run())
  assert.equal(selected(), 'Nobody')
  // But not once the writer has touched the text again.
  await press(lines[2], 'Nobody')
  document.dispatchEvent(new window.MouseEvent('pointerdown', {bubbles:true}))
  elsewhere()
  later.splice(0).forEach(run => run())
  assert.equal(selected(), '')
  await press(ed, 'came')
  assert.equal(selected(), '')
  assert.equal(ed.selectionStart, ed.value.indexOf('came') + 2)
  // Dragged on, it selects by itself.
  await press(lines[2], 'Nobody', 40)
  assert.equal(selected(), '')
  assert.equal(ed.selectionStart, ed.value.indexOf('came') + 2)
  // A tap has lifted by now. iOS moves the caret itself.
  ed.blur()
  ed.focus()
  assert.equal(ed.selectionStart, ed.value.indexOf('came') + 2)
  // A finger on something else, such as a button, says nothing about the caret.
  ed.blur()
  ed.setSelectionRange(3)
  document.body.dispatchEvent(new window.MouseEvent('pointerdown', {bubbles:true}))
  ed.focus()
  assert.equal(ed.selectionStart, 3)
  // iOS doesn't always tell that a finger has gone. Later it says nothing.
  ed.blur()
  ed.setSelectionRange(3)
  lines[2]?.dispatchEvent(new window.MouseEvent('pointerdown', {bubbles:true}))
  far = 5000
  const now = performance.now()
  Object.defineProperty(performance, 'now', {configurable:true, value:() => now + 3000})
  ed.focus()
  assert.equal(ed.selectionStart, 3)
})
