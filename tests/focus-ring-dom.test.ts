import assert from 'node:assert/strict'
import test from 'node:test'
import './dom.mjs'
import {setupFocusRings} from '../src/focus-ring.ts'

test('focus rings follow keyboard navigation, not clicks or typing', () => {
  document.body.innerHTML = '<button>Save</button><input type="search"><div id="editor" contenteditable="true"></div>'
  setupFocusRings()
  const on = () => 'keys' in document.documentElement.dataset
  const find = (selector: string) => {
    const el = document.querySelector(selector)
    assert.ok(el)
    return el
  }
  const press = (selector: string, key: string, more = {}) =>
    find(selector).dispatchEvent(new window.KeyboardEvent('keydown', {key, bubbles: true, ...more}))
  const send = (selector: string, type: string) => find(selector).dispatchEvent(new window.Event(type, {bubbles: true}))

  assert.equal(on(), false)
  press('button', 'a')
  press('button', 'Tab', {metaKey: true})
  press('input', 'ArrowLeft')
  press('#editor', 'ArrowDown')
  assert.equal(on(), false)

  press('#editor', 'Tab')
  assert.equal(on(), true)
  send('input', 'beforeinput')
  assert.equal(on(), true, 'typing in a search box keeps keyboard navigation')
  send('#editor', 'beforeinput')
  assert.equal(on(), false)

  press('button', 'ArrowDown')
  assert.equal(on(), true)
  send('button', 'pointerdown')
  assert.equal(on(), false)

  // On a Mac, Option-Tab reaches the buttons and menus that Tab passes over.
  press('button', 'ArrowDown', {altKey: true})
  assert.equal(on(), false)
  press('button', 'Tab', {altKey: true})
  assert.equal(on(), true)
})
