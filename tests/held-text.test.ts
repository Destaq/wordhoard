import assert from 'node:assert/strict'
import test from 'node:test'
import './dom.mjs'
import {heldText} from '../src/held-text.ts'

function setup() {
  document.querySelector('#held-text')?.remove()
  const kept: string[] = [], held = heldText(text => kept.push(text))
  held.hold()
  const field = document.querySelector<HTMLTextAreaElement>('#held-text')
  assert.ok(field)
  return {held, field, kept, type(text: string, inputType = 'insertText') {
    field.value += text
    field.dispatchEvent(new InputEvent('input', {inputType, data:text, bubbles:true}))
  }}
}

test('held text takes focus in the tap and never corrects what it is given', () => {
  const {field} = setup()
  assert.ok(document.activeElement === field)
  for (const [name, value] of [['autocorrect', 'off'], ['autocapitalize', 'none'], ['spellcheck', 'false']] as const)
    assert.equal(field.getAttribute(name), value)
})

test('typed and swiped words are kept as they arrive and handed over once', async () => {
  const {held, field, kept, type} = setup()
  type('a')
  type(' swiped word ')
  field.value = field.value.replace('swiped', 'swept')
  field.dispatchEvent(new InputEvent('input', {inputType:'insertReplacementText', bubbles:true}))
  assert.deepEqual(kept, ['a', 'a swiped word ', 'a swept word '])
  assert.equal(held.empty, false)
  assert.equal(await held.take(), 'a swept word ')
  held.placed()
  assert.equal(kept.at(-1), '')
  assert.equal(field.value, '')
  assert.equal(await held.take(), '')
})

test('a word being composed is finished before it is handed over', async () => {
  const {held, field, kept, type} = setup()
  field.dispatchEvent(new window.Event('compositionstart'))
  type('नम')
  let given: string | undefined
  const taking = held.take().then(text => { given = text })
  await new Promise(resolve => setTimeout(resolve, 5))
  assert.equal(given, undefined)
  assert.equal(kept.at(-1), 'नम')
  type('स्ते')
  field.dispatchEvent(new window.Event('compositionend'))
  await taking
  assert.equal(given, 'नमस्ते')
})

test('losing focus ends a composition that never finished', async () => {
  const {held, field, type} = setup()
  field.dispatchEvent(new window.Event('compositionstart'))
  type('ab')
  field.dispatchEvent(new window.Event('blur'))
  assert.equal(await held.take(), 'ab')
})

test('two chapter changes in a row keep each part with its own chapter', async () => {
  const {held, kept, type} = setup()
  type('For two.')
  held.hold()
  held.cut()
  assert.equal(held.waiting, false)
  type('For three.')
  assert.equal(held.waiting, true)
  assert.equal(await held.take(), 'For two.')
  held.placed()
  // The second part is still only in the draft.
  assert.equal(kept.at(-1), 'For three.')
  type(' More.')
  assert.equal(await held.take(), 'For three. More.')
  held.placed()
  assert.equal(kept.at(-1), '')
})

test('a word composed across a tap stays with the chapter it was started in', async () => {
  const {held, field, type} = setup()
  field.dispatchEvent(new window.Event('compositionstart'))
  type('abc')
  held.cut()
  type('d')
  field.dispatchEvent(new window.Event('compositionend'))
  type('e')
  assert.deepEqual([await held.take(), await held.take()], ['abcd', 'e'])
})

test('deleting back over words already handed over loses nothing else', async () => {
  const {held, field, type} = setup()
  type('One')
  held.cut()
  type('Two')
  assert.equal(await held.take(), 'One')
  field.value = 'On'
  field.dispatchEvent(new InputEvent('input', {inputType:'deleteContentBackward', bubbles:true}))
  type('x')
  assert.equal(await held.take(), 'x')
})

test('a paste is refused, since it would count as typing', () => {
  const {field} = setup()
  const paste = new InputEvent('beforeinput', {inputType:'insertFromPaste', data:'Old words', bubbles:true, cancelable:true})
  field.dispatchEvent(paste)
  assert.equal(paste.defaultPrevented, true)
})
