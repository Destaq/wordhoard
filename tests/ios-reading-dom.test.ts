import assert from 'node:assert/strict'
import test from 'node:test'
import {installHost, native} from './ios-host.ts'
import {iso, blankEntry, shift} from '../src/journal.ts'
import {click, editor, get, openApp, tick} from './app-dom.ts'

test('the iPhone reads from Writing options and goes back with Edit', async t => {
  installHost()
  await openApp(t, [{...blankEntry(iso()), text:'Rain on the **pier**.', revision:1}], [])
  const ed = editor()
  assert.ok(!document.querySelector('#main [data-action=reading]'))
  assert.ok(get('#tools').contains(get('#edit')))
  ed.focus()
  ed.setSelectionRange(4)
  await click('#writer-more')
  await click('#modal [data-action=reading]')
  await tick(6)
  assert.ok(document.body.classList.contains('reading') && ed.readOnly)
  // Nothing on the page asks for the keyboard.
  assert.notEqual(document.activeElement, ed)
  assert.equal(document.querySelector('.ln.on'), null)
  await click('#writer-more')
  assert.equal(document.querySelector('#modal [data-action=reading]'), null)
  await click('#modal [data-action=close]')
  await click('#edit')
  await tick(6)
  assert.ok(!document.body.classList.contains('reading') && !ed.readOnly)
  assert.notEqual(document.activeElement, ed)
  assert.equal(ed.selectionStart, 4)
  assert.equal(ed.value, 'Rain on the **pier**.')

  // A tap on the words being read focuses them without a keyboard. The next
  // tap has to focus them again to bring it up.
  const read = async () => { await click('#writer-more'); await click('#modal [data-action=reading]'); await tick(6) }
  await read()
  ed.focus()
  await click('#edit')
  await tick(6)
  assert.notEqual(document.activeElement, ed)

  // A new day starts on its own page, ready for words.
  await read()
  const today = iso(), now = Date.now()
  t.mock.timers.enable({apis:['Date'], now:new Date(now + 864e5)})
  document.dispatchEvent(new window.Event('visibilitychange'))
  await tick(8)
  assert.equal(editor().dataset.date, shift(today, 1))
  assert.ok(!document.body.classList.contains('reading') && !editor().readOnly)
  // So does a reminder to write.
  await read()
  assert.ok(editor().readOnly)
  native({kind:'today'})
  await tick(8)
  assert.ok(!document.body.classList.contains('reading') && !editor().readOnly)
  await read()
  t.mock.timers.setTime(now + 2 * 864e5)
  native({kind:'today'})
  await tick(8)
  assert.equal(editor().dataset.date, shift(today, 2))
  assert.ok(!editor().readOnly)
})
